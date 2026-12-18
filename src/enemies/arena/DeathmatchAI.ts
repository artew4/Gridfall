import * as THREE from 'three';
import { FRAG, planThrow } from '../../combat/Explosives';
import { PORT_PACE } from '../../combat/PortPace';
import type { LiveGrenade } from '../../combat/Grenades';
import type { RayHit } from '../../world/Collision';
import type { Combatant } from '../../combat/Team';
import type { EnemyCtx } from '../Enemy';
import { hostilesOf } from '../Enemy';
import type { TacState } from '../tactics/Squad';
import type { Thinker } from '../tactics/Scheduler';
import type { BarkKind, Voice } from '../tactics/Barks';
import { rand } from '../../core/math';
import { ARENA, PRESSURE, pressureScale, type ArenaCtx } from './ArenaCtx';
import { STAMINA, Stamina, WEIGHT, weightOf } from '../../combat/Stamina';
import type { Seen, SenseAgent } from './Sensing';
import type { ArenaContact } from './ArenaDirector';
import { ARENA_SEE, contrastAt, densityOfSightRange, fogRange } from '../../world/Visibility';
import { ARMORY, type BotArm } from '../../entities/weapons/armory';
import type { ArenaRole } from './Roles';
import { PortBreach } from './PortBreach';
import { hardCover, PortCover } from './PortCover';

/*
  The deathmatch brain (7.0): one per arena bot. Two rates, like 5.0, but both fast:
   - decide (scheduled, 0.06–0.15 s; at once when a hostile comes into view or it gets shot): pick the
     target and the state, plan goals. Sensing owns visibility, local cover probes draw on the scheduler.
   - act (every frame): aim, fire, strafe, sprint, jump, vault, swing.

  States
   ADVANCE  no contact: sprint up its lane towards the director's front.
   HUNT     a board contact, unseen: sprint to where it was plus a little of its velocity.
   ENGAGE   it sees its target: strafe while firing, keeping to its range band.
   PUSH     its target is hurt (40+ damage from it in 2.5 s, or under 40% health): drop everything and
            rush it, firing on the move, until the kill or 4 s. Runners push anything under 60%.
   BREAK    reloading, losing a trade, or two shooters on it: the nearest spot within 7 m that breaks
            the threat's line of sight, at most 1.6 s, then out the other side.

  Snap + spread: no reaction delay (it turns at rate 30 and fires as soon as the muzzle is within
  20° of the target), but a fresh target starts with a wide bloom that tightens over 0.3 s.

  11.0, the shot it chooses by range (ARENA.ads), like a player:
   - close (under ~12 m): hip fire. Full-speed strafing, jumps, a wider cone (+hipSpread), the bloom.
   - long range: it aims. It plants its feet and raises the rifle to its eye (visible: the body's
     `isAiming`), takes a moment to focus (0.24 s at 13 m, longer further out), then fires short,
     tight bursts while walking its strafe. Hysteresis (11/13 m) keeps it from flicking between the
     two; a push, a break, a jump, a reload or losing sight drops the rifle back to the hip.

  12.0, alive rather than mechanical:
   - Temperament (`persona`, drawn per bot): its own reaction time (~0.17 s, 0.09–0.32), so a squad
     never turns on the same frame; aggression (push thresholds, range band), patience (aimed focus),
     a liking for flanks and for slides. Decide intervals are jittered ±25%.
   - FLANK: a hostile a teammate is fighting right now (the shared spotting board: who saw it, from
     where) and this bot can't see is taken from the side: a point off the spotter's line, the other
     side of a second flanker (a pincer), then the hunt from there.
   - RETREAT: hurt badly by someone it can't see, or outnumbered and hurt: it stops trading, sprints
     out of sight to the nearest friend behind it, and fights again from there (or when cornered).
   - Slides (the player's model): rushing a wounded target, diving into a spot, or crossing open
     ground with a contact close.
*/

/** 37.1: how far a bot holding a high-ground post strafes from it (m: a bridge roof is 3 × 5 m). */
const WATCH_LEASH = 1.2;
/** 65.0: the states that walk to a goal (the watchdog's). */
const MOVERS = new Set<ArenaState>(['patrol', 'advance', 'hunt', 'flank', 'retreat', 'chase']);

export type ArenaState = 'emerge' | 'advance' | 'patrol' | 'hold' | 'hunt' | 'engage' | 'push' | 'break' | 'flank' | 'retreat' | 'stalk' | 'recover' | 'chase';

/** 12.0: a bot's temperament (ARENA.persona). */
export interface Persona {
  /** Reaction time (s): from a hostile coming into view, or a hit, to acting on it. */
  react: number;
  /** Push thresholds and range band (1 = the defaults; above is bolder). */
  aggro: number;
  /** Aimed focus time × this. */
  patience: number;
  /** Chance it goes round a spotted contact rather than straight at it; how readily it slides. */
  flank: number;
  slide: number;
}

/** A normal deviate (Box–Muller). */
function gauss(rng: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(1e-9, rng()))) * Math.cos(2 * Math.PI * rng());
}

/** 12.0: draw a temperament. */
export function drawPersona(rng: () => number = Math.random): Persona {
  const P = ARENA.persona;
  const between = (r: [number, number]) => r[0] + (r[1] - r[0]) * rng();
  return {
    react: Math.min(P.reactClamp[1], Math.max(P.reactClamp[0], P.react[0] + P.react[1] * gauss(rng))),
    aggro: between(P.aggro),
    patience: between(P.patience),
    flank: between(P.flank),
    slide: between(P.slide),
  };
}

/**
 * 12.0: where to go round a contact at `c` that a teammate at `from` is fighting: `dist` m from it,
 * `angle` off the line to the spotter, on `side` (+1 / -1). XZ only.
 */
export function flankPoint(c: { x: number; z: number }, from: { x: number; z: number }, side: number, out: THREE.Vector3) {
  const F = ARENA.flank;
  let ux = from.x - c.x, uz = from.z - c.z;
  const l = Math.hypot(ux, uz) || 1;
  ux /= l;
  uz /= l;
  const a = F.angle * side;
  const ca = Math.cos(a), sa = Math.sin(a);
  return out.set(c.x + (ux * ca - uz * sa) * F.dist, 0, c.z + (ux * sa + uz * ca) * F.dist);
}

/** What the brain drives (ArenaGunner / ArenaRunner). */
/**
 * 90.0, the bots' frags: one a life; a look for a throw every `think` s (±30%), the team's throws
 * `teamGap` s apart; at a target `min`..`max` m off, one it lost behind cover `hidden` s ago or one
 * standing still in its sight (a `camper` roll each look); no teammate within `clear` m of where it
 * lands; landing within `slack` m of it, else a `retry` s wait. It runs from a frag within `dodge` m
 * it sees (or within `feel` m), after its reaction (`react`, s). It cooks its own: `cook` s of fuse
 * left when it leaves the hand (the arc planned to land and roll in that time).
 */
export const NADE = { perLife: 1, think: 1.2, teamGap: 5, min: 7, max: 30, hidden: [0.8, 5] as [number, number], camper: 0.12, clear: 6, slack: 4, retry: 3, dodge: 7, feel: 3, react: [0.4, 0.9] as [number, number], cook: 2.1 };
const FLEE_TURNS = [0, 0.6, -0.6, 1.2, -1.2, 1.8, -1.8];
/** 92.0, the bots' launcher (considerRocket). */
export const ROCKET_AI = { think: 0.5, teamGap: 4, reload: 3.5, min: 10, max: 70, group: 2, groupR: 4.5, any: 0.3, hidden: 4, clear: 6, cone: 0.3, spread: 0.02, carry: 2 };
const _rk = new THREE.Vector3();
const _rd = new THREE.Vector3();
const _rh: RayHit = { dist: 0, point: new THREE.Vector3(), normal: new THREE.Vector3(), surface: 'concrete' };

export interface ArenaBody extends Combatant {
  readonly kind: 'gunner' | 'runner';
  readonly speed: number;
  /** The last route request for its goal found no path. */
  readonly noRoute?: boolean;
  /** 13.0: the armory gun it carries this life: fire rates, magazine, and the ranges it fights at. */
  readonly arm: BotArm;
  readonly look: { voice: Voice };
  yaw: number;
  crouch: number;
  /** 11.0: rifle raised to the eye for an aimed shot (the body animates it; others can see it). */
  isAiming: boolean;
  tac: TacState;
  readonly airborne: boolean;
  /** 12.0: mid-slide (the body carries it; the brain may still fire). */
  readonly sliding: boolean;
  /** 12.0: start a slide along the way it is running (false if it can't: in the air, too slow, already). */
  slide(): boolean;
  /** Steer towards a floor point at `speed` (graph routing, vault links); returns the XZ distance left. */
  steer(goal: THREE.Vector3, speed: number, ctx: EnemyCtx, dt: number, desired: THREE.Vector3): number;
  face(p: THREE.Vector3, dt: number, rate: number): void;
  /** Take off (false if already in the air). `vault`: clearing a low wall. */
  jump(vy: number, vault: boolean): boolean;
  /** Gunner: one round at `aim` with this spread. 'friend': a teammate in the line (nothing fired). `tag`: stats (11.0). */
  fireRound(ctx: EnemyCtx, aim: THREE.Vector3, spread: number, tag?: { aimed: boolean; range: number }): 'fired' | 'friend' | 'none';
  /** Runner: the blade lands on `victim`. */
  strike(ctx: EnemyCtx, victim: Combatant): void;
  /** Height of a vaultable wall just ahead along (dx, dz), else 0. */
  wallAhead(ctx: EnemyCtx, dx: number, dz: number, out?: { wall: boolean }): number;
  /** 58.0: dive through a window ahead, if there is one (true: the dive started). */
  diveThrough?(ctx: EnemyCtx, dx: number, dz: number): boolean;
  /** 92.0: the launcher slung on its back (shown while it carries rockets). */
  carryLauncher?(on: boolean): void;
  /** Room for the body `dist` m along (dx, dz). */
  open(ctx: EnemyCtx, dx: number, dz: number, dist: number): boolean;
  bark(kind: BarkKind, ctx: EnemyCtx): void;
}

/**
 * 11.0: aim at this range? Over `enter` m starts an aimed shot; once aiming it holds down to `exit`
 * (hysteresis, no flicker at the border); never beyond `maxRange` (it moves up instead). 13.0: the
 * ranges are the gun's (the rifle's are 11.0's); a gun without sights (the shotgun) never aims.
 * 50.0: `reach`, the range it fires to now (its gun's, or further returning fire: ARENA.longFire).
 */
export function wantsAim(d: number, aiming: boolean, arm: BotArm = ARMORY.ar.bot, reach = arm.maxRange) {
  const a = arm.aim;
  return !!a && d > (aiming ? a.exit : a.enter) && d <= reach;
}

/** 11.0: how long an aimed shot takes to settle at range `d` (s): longer further out, capped. */
export function focusFor(d: number, arm: BotArm = ARMORY.ar.bot) {
  const a = ARENA.ads;
  return Math.min(a.focus[1], a.focus[0] + Math.max(0, d - (arm.aim?.enter ?? a.enter)) * a.focusPerM);
}

const _aim = new THREE.Vector3();
const _v = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _xz = new THREE.Vector2();
const _f = new THREE.Vector2();
const _wallOut = { wall: false };
const _miss = new THREE.Vector3();

export class DeathmatchBrain implements Thinker, SenseAgent {
  nextThink = 0;
  urgent = true;
  state: ArenaState = 'emerge';
  stateT = 0;
  target: Combatant | null = null;
  readonly alert = new Map<number, number>();
  readonly seen = new Map<number, Seen>();
  goal: THREE.Vector3 | null = null;
  /** Where it aims (the target's chest, led by its velocity over the bolt's flight). */
  readonly aimPoint = new THREE.Vector3();
  bloom = ARENA.bloom;
  ammo: number;
  /** > 0: reloading, seconds left. */
  reloadT = 0;
  private burstLeft: number;
  private shotT = 0;
  private readonly cover = new PortCover();
  private readonly breach = new PortBreach();
  private strafeDir = 1;
  private flipT = 0;
  private probeT = 0;
  private jumpCd = 0;
  private breakCd = -Infinity;
  /** 20.0, under long-range fire (ARENA.underFire): when it last was, and from whom. */
  private snipedT = -Infinity;
  private snipedBy: Combatant | null = null;
  /** 20.0: in a break taken because of it; its own cooldown (not the 4 s break cooldown). */
  private evading = false;
  private evadeCd = -Infinity;
  private pushUntil = 0;
  private laneIdx = -1;
  private patrol = 1;
  /** Damage it dealt: [time, victim uid, amount]. */
  private dealt: [number, number, number][] = [];
  /** A target acquired and not fired at yet (the sight-to-shot stat is taken at its first round). */
  private reactPending = false;
  private switchT = -Infinity;
  private jitter = 0;
  private swing: 'windup' | 'strike' | 'recover' | null = null;
  private swingT = 0;
  private zig = rand(0.8, 1.4);
  /** 19.0, the cover-hop push: the spot it is sprinting to (out of the target's sight), and when it picks again. */
  private hop: THREE.Vector3 | null = null;
  private hopT = 0;
  private seed = Math.random() * 100;
  /** 11.0: aiming (long range), how long it has focused on the target, and how long it needs. */
  aiming = false;
  focusT = 0;
  private focusNeed: number = ARENA.ads.focus[0];
  private lostT = 0;
  /** When it last lowered the rifle, and on whom (a short interruption keeps the focus). */
  private droppedAt = -Infinity;
  private droppedOn: Combatant | null = null;
  /** 12.0: its temperament. */
  readonly persona: Persona;
  /** 42.0: its role this life (ARENA.roles; Tdm deals it at the spawn). */
  role: ArenaRole = 'frontliner';
  /** 42.0: recovering: wanted (a hit), who hit it, when it may again, how it went; the warning shot. */
  private recoverWanted = false;
  private recoverFrom: Combatant | null = null;
  private recoverCd = -Infinity;
  private warnFor = -1;
  private warnAt = -Infinity;
  private warnMiss = false;
  /** 12.0: the hostile it is flanking (or came round on: kills on it count as flank kills), and the flank's side. */
  flankedOn = -1;
  private flankCd = -Infinity;
  /** The hostile it last decided whether to flank (one roll per contact, not one per decide). */
  private flankRolled = -1;
  private flankWill = false;
  /** 12.0: retreat: its health over the last seconds (time, hpFrac), when it may retreat again, why it is. */
  private hpLog: [number, number][] = [];
  private retreatCd = -Infinity;
  private slideCd = -Infinity;

  /** 30.0: its sprint's pool (its gun's weight class), and whether it is mid-sprint. */
  readonly stamina: Stamina;
  private sprintNow = false;
  /** 35.0: a shooter it can't see that hit it or fired close: where it turns, until when. */
  private readonly snapAt = new THREE.Vector3();
  private snapUntil = -Infinity;
  /** 35.0: when each hostile last hit it (uid → time; not a heard shot, unlike `alert`). */
  private readonly hitAt = new Map<number, number>();
  /** 35.0 (ARENA.scan): the next glance, the side it looks to, and until when. */
  private scanNext = 0;
  private scanSide = Math.random() < 0.5 ? -1 : 1;
  private scanUntil = -Infinity;

  /** 50.0: the time of its last frame (reachOf's default). */
  private nowT = 0;
  /** 54.0: an anchor's time at a post before it moves on, the last time it saw a hostile, its last kill. */
  private stayFor = rand(ARENA.roles.anchorStay[0], ARENA.roles.anchorStay[1]);
  private seenT = -Infinity;
  private killT = -Infinity;

  /** 54.0: it killed someone (Tdm): an anchor moves on from where it fired. */
  onKill(now: number) {
    this.killT = now;
    this.hotUntil = now + ARENA.instinct.hotFor;
  }

  // ------------------------------------------------------------------ 55.0: the instincts (ARENA.instinct)
  /** On the trail of (null: not on one): until when; where it was last seen, its run then, and when. */
  chasing: Combatant | null = null;
  private chaseUntil = 0;
  private readonly chaseAt = new THREE.Vector3();
  private readonly chaseVel = new THREE.Vector3();
  private chaseSeenT = -Infinity;
  /** At the trail's end with nothing in sight (it looks round there until it gives up). */
  private trailDone = false;
  /** Last roll for a victim (uid → time); the last one it hurt, to roll for at the next decide. */
  private readonly chaseRolled = new Map<number, number>();
  private chaseCand: Combatant | null = null;
  /** A teammate's killer it means to pay back, until when. */
  grudge: Combatant | null = null;
  private grudgeUntil = 0;
  /** The reload it rolled on (target uid, when); rushing one now. */
  private punishFor = -1;
  private punishT = -Infinity;
  punishing = false;
  /** Bolder after a kill until then (the hot hand). */
  private hotUntil = -Infinity;
  /** Quick reacquisitions since the last decide (for the stats). */
  private reacqN = 0;

  /** Its trail ends (`why`: ArenaStats.instinct.chaseEnd). */
  endChase(A: ArenaCtx, why: keyof ArenaCtx['stats']['instinct']['chaseEnd']) {
    if (!this.chasing) return;
    A.stats.instinct.chaseEnd[why]++;
    A.director.releaseChase(this.self.uid);
    this.chasing = null;
    if (this.state === 'chase') {
      this.goal = null;
      this.urgent = true;
    }
  }

  /** A teammate `v` was killed by `by`: near enough, it may mean to pay that one back (ARENA.instinct.grudge). */
  onMateDown(v: Combatant, by: Combatant, now: number, ctx: EnemyCtx) {
    const I = ARENA.instinct, G = I.grudge, me = this.self, A = ctx.arena;
    if (!I.on || !G.on || !A || !me.alive || me.kind !== 'gunner' || by.team === me.team || !by.alive || this.grudge?.alive) return;
    if (Math.hypot(v.pos.x - me.pos.x, v.pos.z - me.pos.z) > G.r || Math.hypot(by.pos.x - me.pos.x, by.pos.z - me.pos.z) > G.reach) return;
    if (Math.random() >= G.p * this.persona.aggro) return;
    this.grudge = by;
    this.grudgeUntil = now + G.time;
    A.stats.instinct.grudges++;
    // It saw where that came from.
    A.director.sighting(by, now, 'callout');
    this.urgent = true;
    me.bark('payback', ctx);
  }

  /**
   * Once a decide: a trail's end (the victim down, healed, home, lost; the chaser hurt; out of time),
   * a roll for a new one on the last one it hurt, the grudge and the punish running out.
   */
  private instincts(ctx: EnemyCtx, A: ArenaCtx, now: number) {
    const I = ARENA.instinct;
    if (!I.on) return;
    const me = this.self, dir = A.director, C = I.chase;
    if (this.reacqN) {
      A.stats.instinct.reacquired += this.reacqN;
      this.reacqN = 0;
    }
    if (this.grudge && (!this.grudge.alive || now > this.grudgeUntil)) this.grudge = null;
    if (this.punishing && (now >= this.pushUntil || this.state !== 'push')) this.punishing = false;
    const V = this.chasing;
    if (V) {
      if (this.visible(V)) {
        this.chaseAt.copy(V.pos);
        this.chaseVel.copy(V.vel);
        this.chaseSeenT = now;
        this.trailDone = false;
      }
      const lost = now - this.chaseSeenT > C.lose && (this.trailDone || now - this.chaseSeenT > C.lose * 2.5);
      const far = Math.hypot(this.chaseAt.x - me.pos.x, this.chaseAt.z - me.pos.z) > C.range;
      const why = !V.alive ? 'other' : me.hpFrac < C.quitHp ? 'hurt' : V.hpFrac > C.healed ? 'healed' : dir.progress(this.chaseAt) > C.deep ? 'home' : lost || far ? 'lost' : now > this.chaseUntil ? 'time' : null;
      if (why) this.endChase(A, why);
    }
    const V2 = this.chaseCand;
    this.chaseCand = null;
    if (!V2 || this.chasing || this.breach.canEngage || !C.on || me.kind !== 'gunner' || holding(dir) || this.watchAt || (ARENA.roles.on && this.role === 'anchor')) return;
    if (!V2.alive || V2.hpFrac > C.hp || this.dealtTo(V2.uid, now) < C.dealt) return;
    if (now - (this.chaseRolled.get(V2.uid) ?? -Infinity) < C.reroll) return;
    this.chaseRolled.set(V2.uid, now);
    const wolf = ARENA.roles.on && this.role === 'wolf';
    const p = C.p * this.persona.aggro * (wolf ? C.wolf : 1) * (now < this.hotUntil ? C.hot : 1) * (me.hpFrac < C.selfHp ? C.selfMult : 1);
    if (Math.random() >= p || !dir.claimChase(me.uid, V2.uid)) return;
    this.chasing = V2;
    this.chaseUntil = now + C.time;
    this.chaseAt.copy(V2.pos);
    this.chaseVel.copy(V2.vel);
    this.chaseSeenT = now;
    this.trailDone = false;
    A.stats.instinct.chases++;
    if (V2.isPlayer) A.stats.instinct.chaseOnPlayer++;
    me.bark('chase', ctx);
  }

  /** The trail out of sight: where it was going (its last seen run, `lead` s on), the team's newer sightings first. */
  private planChase(ctx: EnemyCtx, A: ArenaCtx) {
    const V = this.chasing!;
    const C = ARENA.instinct.chase;
    if (this.visible(V)) {
      this.goal = null;
      return;
    }
    const c = A.director.contacts.get(V.uid);
    if (c && c.seenT > this.chaseSeenT) {
      this.chaseAt.copy(c.pos);
      this.chaseVel.copy(c.vel);
      this.chaseSeenT = c.seenT;
      this.trailDone = false;
      this.goal = null;
    }
    if (this.goal || this.trailDone) return;
    const sp = Math.hypot(this.chaseVel.x, this.chaseVel.z);
    const l = Math.min(C.leadMax, sp * C.lead);
    _v.copy(this.chaseAt);
    if (sp > 0.5) _v.set(this.chaseAt.x + (this.chaseVel.x / sp) * l, this.chaseAt.y, this.chaseAt.z + (this.chaseVel.z / sp) * l);
    this.goal = this.snapGoal(ctx, _v, this.chaseAt.y) ?? this.chaseAt.clone();
  }

  /** 90.0: frags left this life, the next look for a throw, the frag it is running from, when it looks again, its reaction (s). */
  nades = NADE.perLife;
  private fragT = 0;
  /** 92.0: rockets it carries (a launcher picked up), its next look for a shot. */
  rockets = 0;
  private rocketT = 0;
  private fleeing: LiveGrenade | null = null;
  private nadeLookT = 0;
  private nadeReact = NADE.react[0] + Math.random() * (NADE.react[1] - NADE.react[0]);

  constructor(readonly self: ArenaBody, persona?: Persona) {
    this.persona = persona ?? drawPersona();
    this.stamina = new Stamina(WEIGHT[weightOf(self.arm.id)]);
    this.ammo = self.arm.mag;
    this.burstLeft = self.arm.burst;
  }

  /**
   * 12.0: act on something new after this bot's own reaction time (stretched or shortened a little
   * each time: `k` scales it, a hit startles faster). Never later than a decide already due.
   */
  private react(now: number, k = 1) {
    this.nextThink = Math.min(this.nextThink, now + this.persona.react * k * rand(0.8, 1.25));
  }

  get reloading() {
    return this.reloadT > 0;
  }

  private visible(h: Combatant | null): boolean {
    return !!h && h.alive && !!this.seen.get(h.uid)?.vis;
  }

  // ------------------------------------------------------------------ events
  onSight(h: Combatant, now: number, clarity = 1, was = -Infinity) {
    // 12.0: a new face in view is decided after its reaction time (7.0: on the same frame, which made
    // a squad turn as one). 34.0: slower for a figure the ground fog half hides (ARENA.fogReact).
    // 50.0: quicker to the human in form, slower to him struggling (ARENA.pressure).
    const lost = Math.min(1, Math.max(0, (1 - clarity) / (1 - ARENA_SEE)));
    const P = ARENA.pressure;
    // 55.0: one it lost a moment ago, back round the same corner: its gun was already there.
    const R = ARENA.instinct.reacquire;
    const back = ARENA.instinct.on && R.on && now - was < R.within && (h === this.target || h === this.chasing);
    if (back) this.reacqN++;
    this.react(now, (1 + ARENA.fogReact * lost) * (h.isPlayer && P.on ? pressureScale(P.react) : 1) * (back ? R.react : 1));
  }

  /** Hit by `by`: look at it now, maybe jump out of the line. */
  onHit(ctx: EnemyCtx, by: Combatant | null) {
    if (by && !by.isPlayer && by.team === this.self.team) return;
    // 42.0: an anchor or a wolf hit breaks off to recover (unless it is about to finish its target).
    if (this.mayRecover(ctx.time) && this.self.hpFrac < ARENA.roles.recoverBelow) {
      const T = this.target;
      const finishing = (!!T && T.alive && T.hpFrac <= ARENA.roles.finishHp && Math.hypot(T.pos.x - this.self.pos.x, T.pos.z - this.self.pos.z) <= this.self.arm.pushRange) || (!!this.chasing && this.self.hpFrac >= ARENA.instinct.chase.quitHp);
      if (!finishing) {
        this.recoverWanted = true;
        this.recoverFrom = by;
        this.urgent = true;
        if (this.state === 'recover') this.goal = null;
      }
    }
    if (by) {
      this.alert.set(by.uid, ctx.time);
      this.hitAt.set(by.uid, ctx.time);
    }
    this.notedFire(ctx, by, true);
    this.react(ctx.time, 0.6);
    if (by) this.snap(ctx, by);
    this.jitter = Math.max(this.jitter, 0.015);
    // Aiming, it flinches (the jitter) and holds its shot rather than jumping out of it.
    if (!this.aiming && (this.state === 'engage' || this.state === 'push' || this.state === 'hunt') && Math.random() < ARENA.hitJump) this.tryJump(ctx, false, ARENA.jumpV, 'hit');
  }

  /**
   * 35.0: hit while spawn-protected (no damage): it still knows it was shot, and by whom (until then a
   * protected bot noticed nothing, and fought on with its back to the shooter once it wore off).
   */
  onShotProtected(ctx: EnemyCtx, by: Combatant) {
    if (!ARENA.flankThreat.on || by.team === this.self.team) return;
    this.alert.set(by.uid, ctx.time);
    this.hitAt.set(by.uid, ctx.time);
    this.react(ctx.time, 0.6);
    this.snap(ctx, by);
    if (ctx.arena) ctx.arena.stats.aware.protectedHits++;
  }

  /**
   * 35.0: `by` fired within ARENA.flankThreat.hear (the caller tests the squared distance): it heard
   * where from, and looks (an alert lets Sensing check that way, even behind it).
   */
  onHeard(ctx: EnemyCtx, by: Combatant) {
    if (!ARENA.flankThreat.on || by.team === this.self.team || by === this.target) return;
    this.alert.set(by.uid, ctx.time);
    this.react(ctx.time, 0.8);
    this.snap(ctx, by);
    if (ctx.arena) ctx.arena.stats.aware.heardClose++;
  }

  /**
   * 35.0: turn to a shooter it doesn't see (not its target): drop what it was doing (the next decide
   * comes at once) and face where the shot came from for ARENA.flankThreat.snap s.
   */
  private snap(ctx: EnemyCtx, by: Combatant) {
    if (!ARENA.flankThreat.on || by === this.target || this.visible(by)) return;
    this.snapAt.set(by.pos.x, by.pos.y + by.chestY, by.pos.z);
    this.snapUntil = ctx.time + ARENA.flankThreat.snap;
    this.urgent = true;
    if (ctx.arena) ctx.arena.stats.aware.snaps++;
  }

  /** A round passed close: aim shakes a little (no pinning in the arena), maybe a jump. */
  onNearMiss(ctx: EnemyCtx, by: Combatant | null) {
    if (by) this.alert.set(by.uid, ctx.time);
    this.notedFire(ctx, by, false);
    this.jitter = Math.max(this.jitter, 0.02);
    if (this.state === 'engage' && !this.aiming && Math.random() < ARENA.hitJump * 0.5) this.tryJump(ctx, false, ARENA.jumpV, 'miss');
  }

  /** Its round hit someone. */
  /**
   * 20.0: a round from far off (a hit, or a near miss if `nearMisses`): remembered, and the next decide
   * breaks for cover from that shooter (or slides out of its line) instead of standing in it.
   */
  private notedFire(ctx: EnemyCtx, by: Combatant | null, hit: boolean) {
    const U = ARENA.underFire;
    if (!U.on || !by || (!hit && !U.nearMisses)) return;
    if (Math.hypot(by.pos.x - this.self.pos.x, by.pos.z - this.self.pos.z) < U.range) return;
    this.snipedT = ctx.time;
    this.snipedBy = by;
    this.urgent = true;
  }

  onDealt(victim: Combatant, dmg: number, now: number) {
    this.dealt.push([now, victim.uid, dmg]);
    if (this.dealt.length > 24) this.dealt.shift();
    // 55.0: worth a chase? (rolled at the next decide, on its health after this hit)
    this.chaseCand = victim;
  }

  died(A: ArenaCtx | undefined) {
    this.breach.reset();
    this.cover.reset();
    if (A) this.endChase(A, 'died');
    A?.director.releasePush(this.self.uid);
    A?.director.releaseFlank(this.self.uid);
    if (A && this.state === 'retreat') A.stats.retreatDeaths++;
  }

  /** 42.0: a floor point ~8 m straight away from `from`, on the nav (a recovery with no cover spot near). */
  private awayFrom(ctx: EnemyCtx, from: Combatant) {
    const me = this.self;
    const dx = me.pos.x - from.pos.x, dz = me.pos.z - from.pos.z, d = Math.hypot(dx, dz) || 1;
    return this.snapGoal(ctx, _v.set(me.pos.x + (dx / d) * 8, me.pos.y, me.pos.z + (dz / d) * 8), me.pos.y);
  }

  /**
   * 42.0: how far it fires: its gun's range, an anchor's `roles.anchorRange` × that. 50.0: and at `T`,
   * returning fire, `longFire.mult` × the gun's range (longFire).
   */
  private reachOf(T: Combatant | null = null, now = this.nowT) {
    const arm = this.self.arm;
    const r = ARENA.roles.on && this.role === 'anchor' ? arm.maxRange * ARENA.roles.anchorRange : arm.maxRange;
    return T && this.longFire(T, now) ? Math.max(r, arm.maxRange * (ARENA.longFire.mult[arm.id] ?? 1)) : r;
  }

  /**
   * 50.0, return fire (ARENA.longFire): `T` hit it or put a round past it in the last `hurt` s, or
   * stands `above` m or more over it (a perch). Not with a gun whose `mult` is 1 (the shotgun).
   */
  private longFire(T: Combatant, now: number) {
    const L = ARENA.longFire;
    if (!L.on || (L.mult[this.self.arm.id] ?? 1) <= 1) return false;
    return now - (this.alert.get(T.uid) ?? -Infinity) < L.hurt || T.pos.y - this.self.pos.y >= L.above;
  }

  /** 42.0: may it break off to recover (an anchor or a wolf, roles on, not on its cooldown)? */
  private mayRecover(now: number) {
    return ARENA.roles.on && (this.role === 'anchor' || this.role === 'wolf') && now >= this.recoverCd && this.self.kind === 'gunner';
  }

  /** 42.0: a hostile in its sight within `roles.corner` m (it fights instead of hiding). */
  private cornered(ctx: EnemyCtx) {
    const r2 = ARENA.roles.corner ** 2;
    const me = this.self;
    for (const h of hostilesOf(ctx)) if (h.alive && this.visible(h) && (h.pos.x - me.pos.x) ** 2 + (h.pos.z - me.pos.z) ** 2 < r2) return true;
    return false;
  }

  /**
   * 42.0: a wolf stalks `T` (closes in without firing): it is in sight, faces away from it (more than
   * `roles.stalkCos` off), is further than `roles.close` m and hasn't shot at it lately.
   */
  private stalkable(T: Combatant, dT: number, now: number) {
    const R = ARENA.roles;
    if (!R.on || this.role !== 'wolf' || dT <= R.close || now - (this.alert.get(T.uid) ?? -Infinity) < 1.5) return false;
    T.facing(_f);
    const me = this.self;
    return (_f.x * (me.pos.x - T.pos.x) + _f.y * (me.pos.z - T.pos.z)) / Math.max(1e-3, dT) < R.stalkCos;
  }

  /** 42.0: a point `roles.behind` m behind where `who` faces from `at` (a wolf's way in), on the nav. */
  private behindOf(ctx: EnemyCtx, who: Combatant, at: THREE.Vector3) {
    who.facing(_f);
    const b = ARENA.roles.behind;
    return this.snapGoal(ctx, _v.set(at.x - _f.x * b, at.y, at.z - _f.y * b), at.y);
  }

  private dealtTo(uid: number, now: number) {
    let s = 0;
    for (const [t, u, d] of this.dealt) if (u === uid && now - t < ARENA.pushWindow) s += d;
    return s;
  }

  /** 27.0, patrol: the area it is going to (-1: none), when its look round ends, the look point. */
  private hva = -1;
  private dwellUntil = -Infinity;
  private scanA = 0;
  private scan: THREE.Vector3 | null = null;

  private setState(s: ArenaState, ctx: EnemyCtx, A: ArenaCtx) {
    if (s === this.state) return;
    if (s === 'stalk') A.stats.stalks++;
    if (this.state === 'push') A.director.releasePush(this.self.uid);
    if (this.state === 'flank') {
      A.director.releaseFlank(this.self.uid);
      if (s === 'engage') A.stats.flankEngage++;
      else this.flankedOn = -1;
      this.flankCd = ctx.time + ARENA.flank.cooldown;
    }
    if (this.state === 'retreat') {
      this.retreatCd = ctx.time + ARENA.retreat.cooldown;
      if (this.self.alive) A.stats.retreatLived++;
    }
    if (this.state === 'break' && s !== 'break') this.evading = false;
    if (this.state === 'patrol') {
      A.director.patrolRelease(this.self.uid);
      this.hva = -1;
    }
    if (this.state === 'hold') {
      A.director.releaseHold(this.self.uid);
      this.holdAt = null;
    }
    if (s === 'engage' && STAMINA.on) A.stats.staminaAtEngage.push(Math.round(this.stamina.value));
    // 55.0: breaking off from a shooter calls it out to the team near (cover me off him).
    if (ARENA.instinct.on && ARENA.instinct.cover.on && (s === 'retreat' || s === 'recover' || s === 'break')) {
      const from = s === 'recover' ? this.recoverFrom : s === 'break' && this.evading ? this.snipedBy : this.target;
      if (from?.alive && from.team !== this.self.team) {
        A.director.callCover(from.uid, this.self.pos, ctx.time);
        A.stats.instinct.covers++;
      }
    }
    this.state = s;
    this.stateT = 0;
    this.goal = null;
    const t = this.self.tac;
    t.action = s;
    t.phase = '';
    t.actionT = t.phaseT = 0;
    if (s === 'push') {
      A.stats.pushes++;
      this.self.bark('go', ctx);
    } else if (s === 'break') {
      A.stats.breaks++;
      if (this.evading) A.stats.evades++;
      this.breakCd = ctx.time + ARENA.breakCooldown;
      if (this.reloading) this.self.bark('reload', ctx);
    }
  }

  /** 65.0: how long it has stood still with nothing in sight (s). */
  private idleT = 0;
  /** 65.0: how long its goal has had no route, how long it has stood with a goal (the watchdog). */
  private noRouteT = 0;
  private stillT = 0;
  /** 58.0: where and when it last left the ground (a jump in the same spot again is counted). */
  private jumpAt = new THREE.Vector3(0, -1e9, 0);
  /** 58.0: when it last looked for a window in a wall it walked into. */
  private diveTry = -Infinity;
  private jumpT = -Infinity;

  private tryJump(ctx: EnemyCtx, vault: boolean, vy = ARENA.jumpV, why = 'other') {
    // Keep obstacle traversal and melee lunges. Drop the random firefight hops.
    if (this.cover.active || this.breach.active || (ctx.arena?.tactical && !vault && why !== 'leap')) return false;
    if (this.self.airborne || this.self.sliding || (!vault && (this.jumpCd > 0 || this.swing))) return false;
    // 58.0: no jump on the spot it jumped from a moment ago: whatever it was went nowhere (a vault that
    // came down where it started, a hop into a wall); it walks for a while, the route picks another way.
    const me0 = this.self;
    if (ctx.time - this.jumpT < 2.5 && Math.hypot(me0.pos.x - this.jumpAt.x, me0.pos.z - this.jumpAt.z) < 0.9) {
      if (vault) this.goal = null;
      return false;
    }
    if (!this.self.jump(vy, vault)) return false;
    const A0 = ctx.arena;
    if (A0) {
      const J = A0.stats.jumpWhy;
      J[why] = (J[why] ?? 0) + 1;
      const me = this.self;
      if (ctx.time - this.jumpT < 3 && Math.hypot(me.pos.x - this.jumpAt.x, me.pos.z - this.jumpAt.z) < 1.2) {
        A0.stats.jumpRepeat[why] = (A0.stats.jumpRepeat[why] ?? 0) + 1;
        if (A0.stats.jumpLog.length < 60) A0.stats.jumpLog.push([+ctx.time.toFixed(1), why, this.state, +me.pos.x.toFixed(1), +me.pos.y.toFixed(1), +me.pos.z.toFixed(1)]);
      }
      this.jumpAt.copy(me.pos);
      this.jumpT = ctx.time;
    }
    if (!vault) this.jumpCd = ARENA.jumpCooldown;
    const A = ctx.arena;
    if (A) {
      const pb = (A.stats.perBot[this.self.name] ??= { jumps: 0, vaults: 0, team: this.self.team });
      if (vault) {
        A.stats.vaults++;
        pb.vaults++;
      } else {
        A.stats.jumps++;
        pb.jumps++;
      }
    }
    return true;
  }

  /**
   * 35.0 (ARENA.scan): is it glancing aside now? Only with no target in view, in its own half; every
   * `every` s it looks `hold` s to one side, the other side next time.
   */
  private glance(A: ArenaCtx, now: number) {
    const S = ARENA.scan;
    if (!S.on || this.visible(this.target) || A.director.progress(this.self.pos) > S.until) return false;
    if (now < this.scanUntil) return true;
    if (now < this.scanNext) return false;
    this.scanSide = -this.scanSide;
    this.scanUntil = now + S.hold;
    this.scanNext = now + rand(S.every[0], S.every[1]);
    A.stats.aware.scans++;
    return true;
  }

  // ------------------------------------------------------------------ decide
  decide(ctx: EnemyCtx) {
    const A = ctx.arena;
    if (!A) return;
    const me = this.self;
    const now = ctx.time;
    if (this.state === 'emerge' && this.stateT < ARENA.emerge) {
      this.nextThink = now + ARENA.emerge - this.stateT;
      return;
    }
    const dir = A.director;
    const wolf = ARENA.roles.on && this.role === 'wolf';
    this.instincts(ctx, A, now);
    const I = ARENA.instinct;
    // ---- Target: the highest threat among those it sees and the board's fresh contacts.
    let best: Combatant | null = null, bs = -Infinity, cur = -Infinity, bestShotMe = false, bestVis = false, bestFlank = false;
    me.facing(_f);
    const fx = _f.x, fz = _f.y;
    const F = ARENA.flankThreat;
    const R2 = F.radius * F.radius;
    const cT = this.target;
    const tD2 = cT && cT.alive ? (cT.pos.x - me.pos.x) ** 2 + (cT.pos.z - me.pos.z) ** 2 : Infinity;
    for (const h of hostilesOf(ctx)) {
      if (!h.alive) continue;
      const vis = !!this.seen.get(h.uid)?.vis;
      const c = dir.contacts.get(h.uid);
      const age = c ? now - c.t : Infinity;
      if (!vis && age > ARENA.contactTtl) continue;
      const p = vis ? h.pos : c!.pos;
      const d = Math.max(3, Math.hypot(p.x - me.pos.x, p.z - me.pos.z));
      // 27.0, patrol maps: the radar reaches patrol.radar m; a fight further off is left to those near
      // it (unless it is shooting at this bot), so a team doesn't all converge on one fight.
      if (!vis && dir.patrol && d > ARENA.patrol.radar && now - (this.alert.get(h.uid) ?? -Infinity) >= 1.5) continue;
      // 29.0: on the last stand (and not on the clock) the radar shrinks: nobody wanders off alone.
      if (!vis && holding(dir) && d > ARENA.lastStand.radar && now - (this.alert.get(h.uid) ?? -Infinity) >= 1.5) continue;
      const shotMe = now - (this.alert.get(h.uid) ?? -Infinity) < 1.5;
      // 41.0: chased by as many of the team as may (ARENA.sectors.commit): out of sight it is left to
      // them; in sight it is still shot, after a target nobody holds. One shooting at it is fair game.
      // 42.0: a wolf goes for a contact out of its sight only while a teammate is fighting it (a busy
      // one: it comes at it from behind), and for one in sight only within its gun's range.
      if (wolf && !shotMe && h !== cT) {
        if (!vis && (!c || c.by < 0 || c.by === me.uid || now - c.seenT > 1)) continue;
        if (vis && d > me.arm.maxRange) continue;
      }
      let over = false;
      if (h !== cT && !shotMe && dir.overCommitted(h.uid, me.uid, now, p)) {
        if (!vis) {
          A.stats.capSkips++;
          continue;
        }
        over = true;
      }
      let s = 12 / d;
      if (vis) {
        s += 1.5;
        // Facing me (within 25°): it is aiming my way.
        h.facing(_f);
        if ((_f.x * (me.pos.x - h.pos.x) + _f.y * (me.pos.z - h.pos.z)) / d > 0.9) s += 2;
        if (h.hpFrac < 0.4) s += 1;
      } else s -= age * 0.3;
      if (shotMe) s += 3;
      // 50.0: the human in form is a bigger threat (ARENA.pressure).
      if (h.isPlayer && ARENA.pressure.on) s += ARENA.pressure.focus * Math.max(0, PRESSURE.form);
      if (over) s -= ARENA.sectors.overPen;
      // 55.0: on its trail, its grudge, called out by a teammate breaking off from it.
      if (I.on) {
        if (h === this.chasing) s += I.chase.bonus;
        if (h === this.grudge) s += I.grudge.bonus;
        if (I.cover.on && dir.covering(h.uid, me.pos, now)) s += I.cover.bonus;
      }
      // 35.0, a pressing threat (squared distances; the facing is the one from before this loop): one
      // hitting it from outside its front cone, or nearer than what it fights; or one close on its
      // flank or behind it and nearer than what it fights (the nearer the bigger).
      let flank = false;
      if (F.on && vis && h !== cT) {
        const dx = p.x - me.pos.x, dz = p.z - me.pos.z, d2 = dx * dx + dz * dz;
        const outside = dx * fx + dz * fz < F.cos * Math.sqrt(d2);
        if (now - (this.hitAt.get(h.uid) ?? -Infinity) < F.hitFor && (outside || d2 < tD2)) {
          s += F.bonus;
          flank = true;
        } else if (outside && d2 < R2 && d2 < tD2) {
          s += F.bonus * (1 - (0.5 * d2) / R2);
          flank = true;
        }
      }
      if (h === this.target) cur = s;
      if (s > bs) {
        bs = s;
        best = h;
        bestShotMe = shotMe;
        bestVis = vis;
        bestFlank = flank;
      }
    }
    // Shoot what you can see: a visible threat replaces one out of view at once. Between two in
    // view it takes a clearly bigger threat (15%), at most every 0.4 s unless the new one is
    // shooting at us — no flicker between equals.
    const lost = !this.target || !this.target.alive || cur === -Infinity || (!this.visible(this.target) && bestVis);
    // 35.0: a flank threat that outscores the target is turned on now, margin or not (not twice in `hold` s).
    const flanked = bestFlank && bs > cur && now - this.switchT > F.hold;
    if (best !== this.target && (lost || flanked || (bs > cur * ARENA.switchMargin && (bestShotMe || now - this.switchT > 0.4)))) {
      const had = this.visible(this.target);
      if (this.target && best) {
        A.stats.switches++;
        A.stats.switchWhy[lost ? 'lost' : flanked ? 'flank' : bestShotMe ? 'shotAt' : 'threat']++;
      }
      this.target = best;
      this.switchT = now;
      this.warnFor = -1;
      // A new face to settle on: an aimed shot takes its focus again.
      this.focusT = 0;
      // Snap + spread: a fresh target blooms; switching from one in view keeps part of the bloom.
      this.bloom = had ? Math.max(this.bloom * ARENA.switchBloom, ARENA.bloom * 0.5) : ARENA.bloom;
      // Sight-to-shot measures the decision, not the magazine: a pick made mid-reload isn't timed.
      this.reactPending = !!best && !this.reloading;
      if (A.tactical && best && !this.reloading) {
        // A brief recognition beat on each new target. Still turn and seek cover immediately.
        this.shotT = Math.max(this.shotT, PORT_PACE.acquire + this.persona.react * 0.6);
      }
    }
    if (this.target?.uid !== this.flankedOn && this.state !== 'flank') this.flankedOn = -1;
    const T = this.target;
    const tv = T !== null && this.visible(T);
    const contact = T ? dir.contacts.get(T.uid) ?? null : null;
    const known = A.tactical && !tv ? contact?.pos : T?.pos;
    // 41.0: what it chases, for the team's engagement cap.
    dir.commit(me.uid, T ? T.uid : -1, now, known);
    const dT = known ? Math.hypot(known.x - me.pos.x, known.z - me.pos.z) : Infinity;

    // ---- State.
    const gunner = me.kind === 'gunner';
    const attackers = [...this.alert.values()].filter((t) => now - t < 1.5).length;
    this.hpLog.push([now, me.hpFrac]);
    while (this.hpLog.length && now - this.hpLog[0][0] > ARENA.retreat.window) this.hpLog.shift();
    let next: ArenaState = 'patrol';
    let retreatWhy: 'unseen' | 'outnumbered' | null = null;
    // 37.1: posted to the high ground (ArenaDirector.watch), not on the last stand: it goes there with
    // nothing in sight, and once there it fights from the post (no strafing off it, no hunting down).
    this.watchAt = holding(dir) ? null : dir.watchPost(me.uid);
    // 54.0: an anchor moves on: too long at its post, nothing seen from it lately, or a kill from it.
    if (this.watchAt && ARENA.roles.on && this.role === 'anchor' && dir.watchHeld(me.uid)) {
      const R = ARENA.roles;
      const at = dir.seatedAt(me.uid);
      if (bestVis) this.seenT = now;
      const stayed = now - at > this.stayFor;
      const idle = now - Math.max(this.seenT, at) > R.anchorIdle;
      const shot = this.killT > at && now - this.killT > R.anchorKillMove;
      if (stayed || idle || shot) {
        this.role = dir.reseat(me.uid);
        this.stayFor = rand(R.anchorStay[0], R.anchorStay[1]);
        this.watchAt = this.role === 'anchor' ? dir.watchPost(me.uid) : null;
        this.goal = null;
        A.stats.anchorMoves++;
      }
    }
    // 42.0: recovering until its health is back (ARENA.regen), out of time, or cornered.
    let recoverEnd: 'healed' | 'timeout' | 'cornered' | null = null;
    if (this.state === 'recover') {
      const R = ARENA.roles;
      recoverEnd = this.cornered(ctx) ? 'cornered' : me.hpFrac >= R.recoverHp ? 'healed' : this.stateT >= R.recoverMax ? 'timeout' : null;
      if (recoverEnd) {
        A.stats.recoverEnd[recoverEnd]++;
        this.recoverCd = now + R.recoverCd;
      }
    }
    if (this.state === 'recover' && !recoverEnd && !holding(dir)) next = 'recover';
    else if (this.recoverWanted && !holding(dir) && !this.cornered(ctx) && me.hpFrac < ARENA.roles.recoverHp) {
      next = 'recover';
      A.stats.recovers++;
      dir.leftPost(me.uid);
    }
    // 55.0: on a trail (tunnel vision: no breaking off, no regrouping), unless another in sight is the bigger threat.
    else if (this.chasing && !holding(dir) && (T === this.chasing || !tv)) next = 'chase';
    else if (this.state === 'retreat' && this.keepRetreating(ctx, A, T, tv, dT, contact)) next = 'retreat';
    else if ((retreatWhy = this.retreatWhy(ctx, now, T, tv, dT))) next = 'retreat';
    else if (this.state === 'break' && this.stateT < ARENA.breakMax && (this.reloading || this.stateT < 0.5)) next = 'break';
    // Reloading is done on the move unless someone is shooting at it.
    else if (gunner && tv && now > this.breakCd && ((this.reloading && attackers >= 1) || (me.hpFrac < ARENA.breakHp && T.hpFrac > me.hpFrac) || attackers >= 2)) next = 'break';
    // 20.0: shot at from far off, and not winning that duel (it isn't its target, or its own aimed
    // shot isn't nearly ready): out of the line now (ARENA.underFire), not a step later.
    // (42.0: not an anchor or a wolf: hurt, they recover; an anchor's long duels are its job. On Old
    // Port an anchor sniped on its post broke in and out of one spot for 15 s and more.)
    else if (gunner && !(ARENA.roles.on && (this.role === 'anchor' || this.role === 'wolf')) && this.evadeNow(now, T, dT)) {
      next = 'break';
      this.evading = true;
      this.evadeCd = now + ARENA.underFire.cooldown;
    }
    // 42.0: an anchor holds its post with nothing in reach of it (it never hunts or runs up).
    else if (this.watchAt && (!tv || dir.watchHeld(me.uid) || (this.role === 'anchor' && dT > this.reachOf()))) next = 'hold';
    else if (T && (tv || (contact && now - contact.t < ARENA.contactTtl))) {
      // 12.0: a bold bot pushes sooner (higher health, less damage dealt), a careful one later.
      // 55.0: bolder after a kill (the hot hand).
      const ag = this.persona.aggro * (I.on && now < this.hotUntil ? I.hotAggro : 1);
      // 29.0: on the last stand only a nearly dead target is worth leaving the group for.
      const LS = dir.lastStand && ARENA.lastStand.on;
      const HOLD = holding(dir);
      const hurt = HOLD ? T.hpFrac <= ARENA.lastStand.pushHp : T.hpFrac <= (gunner ? ARENA.pushHp * ag : ARENA.runnerPushHp) || this.dealtTo(T.uid, now) >= ARENA.pushDamage / ag || (!gunner && T.reloading);
      let pushing = this.state === 'push' && now < this.pushUntil;
      // A blade has one way to fight, close in; a claimed rush on someone hurt is a push (it counts,
      // it barks, two at most). A gunner pushes only what it can see.
      // 11.0: a gunner rushes only what is within pushRange; further out it keeps aiming.
      const reach = !gunner || dT <= me.arm.pushRange;
      // 42.0: an anchor never leaves its post to rush, flank or go round; a wolf never goes round with a crowd.
      const anchor = ARENA.roles.on && this.role === 'anchor';
      // On Old Port finish the sidestep back to cover before starting a new rush.
      // An immediate chance to catch a reload (below) can still interrupt it.
      const teamed = A.tactical && this.breach.canEngage;
      const finishPeek = A.tactical && A.oldPort && this.cover.active;
      if (!pushing && !teamed && !finishPeek && hurt && reach && (tv || !gunner) && !anchor && dir.claimPush(me.uid, T.uid, now, !gunner)) {
        this.pushUntil = now + ARENA.pushMax;
        pushing = true;
      }
      // 55.0: caught reloading close: a roll (once a reload) to rush it while its gun is empty.
      const PU = I.punish;
      if (!pushing && !teamed && I.on && PU.on && gunner && tv && T.reloading && !anchor && !HOLD && dT <= me.arm.pushRange * PU.range && (this.punishFor !== T.uid || now - this.punishT > 3)) {
        this.punishFor = T.uid;
        this.punishT = now;
        if (Math.random() < PU.p * ag) {
          this.pushUntil = now + PU.time;
          pushing = this.punishing = true;
          A.stats.instinct.punishes++;
          me.bark('go', ctx);
        }
      }
      // 12.0: out of its sight but in a teammate's (the shared spotting): go round.
      const flanking = !pushing && !teamed && !tv && !!contact && !LS && !anchor && this.wantsFlank(ctx, A, T, contact, now);
      // 32.0: one of a crowd fighting from one spot goes round, shooting as it goes (ARENA.space).
      const going = !pushing && !teamed && tv && !LS && !anchor && !wolf && this.crowdFlank(ctx, A, T, now);
      // 42.0: a wolf behind one that faces away closes in before it fires.
      const stalk = !pushing && !teamed && tv && !LS && this.stalkable(T, dT, now);
      next = pushing ? 'push' : stalk ? 'stalk' : going ? 'flank' : tv ? 'engage' : flanking ? 'flank' : 'hunt';
      // 44.0: with the fronts a frontliner (and an anchor with no post) walks its lane to the line; a wolf still prowls.
    } else next = holding(A.director) ? 'hold' : A.director.patrol && !(A.director.fronts && !wolf) ? 'patrol' : 'advance';
    // Keep an angle while ducked out of sight. A retreat, chase, post or urgent push still wins.
    const sameShooter = A.oldPort && tv && T === this.snipedBy;
    const support = A.tactical && this.breach.canEngage && !holding(dir) && !this.reloading &&
      (next === 'engage' || next === 'advance' || next === 'patrol' || next === 'hunt' || next === 'flank' || next === 'push');
    if (A.tactical && !support && T && (tv || !this.breach.active) &&
      (next === 'engage' || next === 'hunt' || (next === 'break' && (!this.evading || sameShooter)) || (next === 'flank' && this.cover.active))) {
      if (this.cover.decide(ctx, me, T, tv, this.reloading, this.alert.get(T.uid), A.oldPort && tv ? this.reachOf(T, now) : undefined)) {
        this.evading = false;
        if (next === 'flank') {
          dir.releaseFlank(me.uid);
          this.flankGoal = null;
        }
        next = 'engage';
      }
    } else this.cover.reset();
    this.setState(next, ctx, A);
    this.recoverWanted = false;
    if (retreatWhy) {
      A.stats.retreats++;
      A.stats.retreatWhy[retreatWhy]++;
      A.director.releasePush(me.uid);
    }

    // ---- Goals.
    if (next === 'retreat' && !this.goal) {
      // First out of its line of sight (the nearest spot that breaks it, as a BREAK finds), then to a friend.
      const cover = T && this.visible(T) ? this.breakSpot(ctx, A, T) : null;
      this.retreatLeg = cover ? 'cover' : 'regroup';
      this.goal = cover ?? this.regroupGoal(ctx, A, T, contact);
    }
    else if (next === 'flank' && this.flankGoal) {
      this.goal = this.flankGoal;
      this.flankGoal = null;
    } else if (next === 'break' && !this.goal && (this.evading && this.snipedBy ? this.snipedBy : T)) this.goal = this.breakSpot(ctx, A, (this.evading && this.snipedBy ? this.snipedBy : T)!);
    else if (next === 'recover' && !this.goal) {
      // 42.0: out of the shooter's sight (the nearest such spot, further than a BREAK looks), else away.
      const from = this.recoverFrom?.alive ? this.recoverFrom : T;
      this.goal = from ? this.breakSpot(ctx, A, from, ARENA.breakRadius * 2) ?? this.awayFrom(ctx, from) : null;
    } else if (next === 'hunt' && contact && ARENA.roles.on && this.role === 'wolf' && Math.hypot(contact.pos.x - me.pos.x, contact.pos.z - me.pos.z) > ARENA.roles.behind * 1.5) {
      // 42.0: a wolf comes at a contact from behind it.
      this.goal = this.behindOf(ctx, T!, contact.pos) ?? contact.pos.clone();
    } else if (next === 'hunt' && contact && this.pointGoal(ctx, A, ARENA.objectives.pull)) {
      // 51.0: a point of its front it doesn't hold, near: the point first (the contact is fought on it).
    } else if (next === 'hunt' && contact) {
      this.goal = this.laneGoal(ctx, A, contact.pos) ?? this.approach(ctx, A, T!, contact.pos) ?? _v.copy(contact.pos).addScaledVector(contact.vel, ARENA.huntLead).clone();
      if (!this.laneTo && !this.approaching) this.goal.y = contact.pos.y;
    } else if (next === 'hunt' && T && !contact) this.goal = T.pos.clone();
    else if (next === 'chase') this.planChase(ctx, A);
    else if (next === 'advance') this.planLane(ctx, A);
    else if (next === 'patrol') this.planPatrol(ctx, A);
    else if (next === 'hold') {
      if (this.watchAt) this.planWatch(ctx, A);
      else this.planHold(ctx, A);
    }

    // A runner closing in leaps the last metres now and then.
    if (!gunner && tv && dT > 4 && dT < 9 && Math.random() < 0.08) this.tryJump(ctx, false, ARENA.jumpV, 'leap');

    const advance = next === 'advance' || next === 'patrol' || next === 'hunt' || next === 'flank' || next === 'chase';
    // A sentry can return fire through a partition without abandoning its post to make a door.
    if (!support) {
      if (this.breach.supporting) this.breach.reset();
      if (A.tactical && gunner && !tv && !this.reloading && !this.cover.active && !holding(dir) && (advance || next === 'hold' || next === 'push')) {
        this.breach.decide(ctx, me, advance ? this.goal : null, contact, this.ammo, () => this.freeGuards(ctx));
      } else this.breach.reset();
    }
    if (!this.cover.active && !this.breach.active) this.considerSlide(ctx, A, next, T, dT, now);

    const iv = tv && dT < ARENA.decide.closeDist ? ARENA.decide.close : T ? ARENA.decide.far : ARENA.decide.calm;
    // 12.0: wider jitter (7.0: ±15%), so bots that saw the same thing drift apart in time.
    const J = ARENA.persona.jitter;
    this.nextThink = now + iv * (1 - J + 2 * J * Math.random());
  }

  /** Only uncommitted gunmen in this group. No pulling a sentry off a post or a friend out of cover. */
  private freeGuards(ctx: EnemyCtx) {
    const mates = [];
    for (const f of ctx.friends ?? []) {
      if (f === this.self || f.team !== this.self.team || !f.alive || f.isPlayer || f.reloading || f.hpFrac < 0.48 ||
        ctx.time - f.pressureT < 0.9 || f.pos.distanceToSquared(this.self.pos) > 12 ** 2 ||
        !('brain' in f) || !(f.brain instanceof DeathmatchBrain)) continue;
      const b = f.brain;
      if (b.self.kind !== 'gunner' || b.self.sliding || b.self.airborne || b.ammo < 3 || b.watchAt ||
        b.cover.active || b.breach.active || b.visible(b.target) || b.swing || b.recoverWanted ||
        !(b.state === 'advance' || b.state === 'hunt' || b.state === 'patrol' || b.state === 'flank')) continue;
      mates.push({ body: b.self, breach: b.breach });
    }
    return mates;
  }

  // ------------------------------------------------------------------ 12.0: retreat, flank, slide
  /** Why it should break off and regroup now (see ARENA.retreat), or null. */
  private retreatWhy(ctx: EnemyCtx, now: number, T: Combatant | null, tv: boolean, dT: number): 'unseen' | 'outnumbered' | null {
    const R = ARENA.retreat;
    const me = this.self;
    // (Already breaking off: keepRetreating says when that ends, and the cooldown starts then.)
    if (!R.on || now < this.retreatCd || this.state === 'emerge' || this.state === 'retreat') return null;
    // Finishing a kill beats running: its target in sight, close and nearly down.
    if (tv && T && T.hpFrac < 0.25 && dT < 15) return null;
    let peak = me.hpFrac;
    for (const [, h] of this.hpLog) if (h > peak) peak = h;
    if (peak - me.hpFrac >= R.unseenDmg) {
      let seenShooter = false;
      for (const [uid, t] of this.alert) if (now - t < R.window && this.seen.get(uid)?.vis) seenShooter = true;
      if (!seenShooter) return 'unseen';
    }
    if (me.hpFrac < R.outHp) {
      let vis = 0;
      for (const h of hostilesOf(ctx)) if (h.alive && this.seen.get(h.uid)?.vis) vis++;
      if (vis >= R.outSeen) {
        let fr = 0;
        for (const f of ctx.friends ?? []) if (f !== me && f.alive && Math.hypot(f.pos.x - me.pos.x, f.pos.z - me.pos.z) < R.friendR) fr++;
        if (vis - fr >= R.outnumbered) return 'outnumbered';
      }
    }
    return null;
  }

  /** Who it is falling back to (a friend behind it), if anyone; and which leg of the retreat it is on. */
  private regroupWith: Combatant | null = null;
  private retreatLeg: 'cover' | 'regroup' = 'regroup';

  /** Still breaking off: not cornered, not with its friend yet, not out of time. */
  private keepRetreating(ctx: EnemyCtx, A: ArenaCtx, T: Combatant | null, tv: boolean, dT: number, contact: ArenaContact | null) {
    const R = ARENA.retreat;
    const me = this.self;
    // Out of sight at the first spot: now back to a friend.
    if (!this.goal && this.retreatLeg === 'cover') {
      this.retreatLeg = 'regroup';
      this.goal = this.regroupGoal(ctx, A, T, contact);
    }
    if (this.stateT > R.maxT || !this.goal) return false;
    if (tv && T && dT < R.corner) return false;
    const w = this.retreatLeg === 'regroup' ? this.regroupWith : null;
    if (w && (!w.alive || Math.hypot(w.pos.x - me.pos.x, w.pos.z - me.pos.z) < R.joinR)) return false;
    // Follow a friend who moves.
    if (w && this.goal) this.goal.copy(w.pos);
    return true;
  }

  /**
   * Where to fall back to: the nearest friend further from the threat than it is (not one already at
   * its side), else two waypoints back down its own lane.
   */
  private regroupGoal(ctx: EnemyCtx, A: ArenaCtx, T: Combatant | null, contact: ArenaContact | null): THREE.Vector3 | null {
    const R = ARENA.retreat;
    const me = this.self;
    let threat: THREE.Vector3 | null = T ? (this.visible(T) ? T.pos : (contact?.pos ?? T.pos)) : null;
    if (!threat) {
      // Shot from nowhere: whoever alerted it last, as the board has them.
      let lt = -Infinity;
      for (const [uid, t] of this.alert) {
        const c = A.director.contacts.get(uid);
        if (c && t > lt) {
          lt = t;
          threat = c.pos;
        }
      }
    }
    const myT = threat ? Math.hypot(threat.x - me.pos.x, threat.z - me.pos.z) : 0;
    let best: Combatant | null = null, bs = Infinity;
    for (const f of ctx.friends ?? []) {
      if (f === me || !f.alive) continue;
      const d = Math.hypot(f.pos.x - me.pos.x, f.pos.z - me.pos.z);
      if (d < R.joinR) continue;
      if (threat && Math.hypot(f.pos.x - threat.x, f.pos.z - threat.z) < myT + 2) continue;
      if (d < bs) {
        bs = d;
        best = f;
      }
    }
    this.regroupWith = best;
    if (best) return best.pos.clone();
    const L = ctx.lanes;
    if (!L || !L.length) return null;
    const W = L[A.director.laneFor(me.uid, me.pos)];
    let bi = 0, bd = Infinity;
    W.forEach((w, i) => {
      const d = Math.hypot(w.x - me.pos.x, w.z - me.pos.z);
      if (d < bd) {
        bd = d;
        bi = i;
      }
    });
    const w = W[Math.max(0, bi - 2)];
    return new THREE.Vector3(w.x, w.y, w.z);
  }

  /** The flank goal decided this decide (set once the state is 'flank'). */
  private flankGoal: THREE.Vector3 | null = null;

  /** Go round a contact a teammate is fighting (ARENA.flank)? Claims the flank and plans its point. */
  private wantsFlank(ctx: EnemyCtx, A: ArenaCtx, T: Combatant, c: ArenaContact, now: number) {
    const F = ARENA.flank;
    const me = this.self;
    if (this.state === 'flank') return this.stateT < F.maxT && !!this.goal && now - c.t < ARENA.contactTtl;
    if (now < this.flankCd || c.src !== 'sight' || now - c.seenT > F.fresh || c.by < 0 || c.by === me.uid) return false;
    if (Math.hypot(c.from.x - me.pos.x, c.from.z - me.pos.z) < F.spotterGap) return false;
    const d = Math.hypot(c.pos.x - me.pos.x, c.pos.z - me.pos.z);
    if (d < F.min || d > F.max) return false;
    // One roll per contact: its temperament decides whether it goes round or straight in.
    if (this.flankRolled !== T.uid) {
      this.flankRolled = T.uid;
      this.flankWill = Math.random() < this.persona.flank;
    }
    if (!this.flankWill) return false;
    const pa = flankPoint(c.pos, c.from, 1, new THREE.Vector3());
    const pb = flankPoint(c.pos, c.from, -1, new THREE.Vector3());
    const prefer = Math.hypot(pa.x - me.pos.x, pa.z - me.pos.z) <= Math.hypot(pb.x - me.pos.x, pb.z - me.pos.z) ? 1 : -1;
    const side = A.director.claimFlank(me.uid, T.uid, now, prefer);
    if (!side) return false;
    const goal = this.snapGoal(ctx, side > 0 ? pa : pb, c.pos.y, ARENA.vantage.on);
    if (!goal) {
      A.director.releaseFlank(me.uid);
      return false;
    }
    this.flankGoal = goal;
    this.flankedOn = T.uid;
    A.stats.flanks++;
    if (goal.y > c.pos.y + 2.5) A.stats.flankHigh++;
    return true;
  }

  /**
   * 32.0, the crowd flank (ARENA.space): it sees its target, `crowd`+ teammates are within `crowdR` m,
   * it is the group's highest uid and has `crowdHp` of its health or more: it claims a flank on the target and goes round to ARENA.flank's
   * point off the group's line (the group's centre as the spotter). Already going: until it gets there,
   * the claim times out, or ARENA.flank.maxT.
   */
  private crowdFlank(ctx: EnemyCtx, A: ArenaCtx, T: Combatant, now: number) {
    const S = ARENA.space;
    const F = ARENA.flank;
    if (this.state === 'flank' && this.crowdGoing) return this.stateT < F.maxT && !!this.goal;
    this.crowdGoing = false;
    const me = this.self;
    // A hurt bot stays with its friends (ARENA.retreat's company); only a healthy one leaves the group.
    // 41.0: with sectors, also when the target has its share of the team on it already (ARENA.sectors.commit).
    const over = ARENA.sectors.on && ARENA.sectors.overFlank && A.director.overCommitted(T.uid, me.uid, now, T.pos);
    if ((!S.on && !over) || !ctx.friends || now < this.crowdCd || me.hpFrac < S.crowdHp) return false;
    let n = 0, cx = me.pos.x, cz = me.pos.z, top = true;
    for (const f of ctx.friends) {
      if (f === me || !f.alive || Math.hypot(f.pos.x - me.pos.x, f.pos.z - me.pos.z) >= S.crowdR) continue;
      n++;
      cx += f.pos.x;
      cz += f.pos.z;
      if (f.uid > me.uid && !f.isPlayer) top = false;
    }
    if (n < S.crowd || !top) return false;
    const d = Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z);
    if (d < F.min || d > F.max) return false;
    const from = { x: cx / (n + 1), z: cz / (n + 1) };
    const pa = flankPoint(T.pos, from, 1, new THREE.Vector3());
    const pb = flankPoint(T.pos, from, -1, new THREE.Vector3());
    const prefer = Math.hypot(pa.x - me.pos.x, pa.z - me.pos.z) <= Math.hypot(pb.x - me.pos.x, pb.z - me.pos.z) ? 1 : -1;
    const side = A.director.claimFlank(me.uid, T.uid, now, prefer);
    if (!side) return false;
    const goal = this.snapGoal(ctx, side > 0 ? pa : pb, T.pos.y, ARENA.vantage.on);
    if (!goal) {
      A.director.releaseFlank(me.uid);
      return false;
    }
    this.flankGoal = goal;
    this.flankedOn = T.uid;
    this.crowdGoing = true;
    this.crowdCd = now + S.crowdCd;
    A.stats.crowdFlanks++;
    return true;
  }
  /** 32.0: on a crowd flank; when it may take another. */
  private crowdGoing = false;
  private crowdCd = -Infinity;

  /**
   * The nav node nearest `p` (XZ, within 8 m) on the level `y`. 14.0, `high`: a floor up to
   * ARENA.vantage.up above it also qualifies, each metre of height counting as `perM` m nearer (a
   * flank onto a landing or a roof edge over the contact rather than round it on the street).
   */
  private snapGoal(ctx: EnemyCtx, p: THREE.Vector3, y: number, high = false): THREE.Vector3 | null {
    const V = ARENA.vantage;
    let best: THREE.Vector3 | null = null, bs = Infinity;
    for (const n of ctx.nav.nodes) {
      const fy = n.y - 1;
      const up = fy - y;
      if (up < -2.5 || up > (high ? V.up : 2.5)) continue;
      const d = Math.hypot(n.x - p.x, n.z - p.z);
      if (d >= (high ? V.reach : 8)) continue;
      const s = d - (high ? Math.max(0, up) * V.perM : 0);
      if (s >= bs || ctx.avoid?.(n)) continue;
      bs = s;
      best = n;
    }
    return best ? new THREE.Vector3(best.x, best.y - 1, best.z) : null;
  }

  /** Slide (ARENA.slide): into a wounded target, into a spot, or across open ground near a contact. */
  private considerSlide(ctx: EnemyCtx, A: ArenaCtx, next: ArenaState, T: Combatant | null, dT: number, now: number) {
    const S = ARENA.slide;
    const me = this.self;
    if (!S.on || now < this.slideCd || me.airborne || me.sliding || this.aiming || this.swing) return;
    const hs = Math.hypot(me.vel.x, me.vel.z);
    if (hs < me.speed * ARENA.run) return;
    const dx = me.vel.x / hs, dz = me.vel.z / hs;
    const toward = (p: THREE.Vector3, d: number) => ((p.x - me.pos.x) * dx + (p.z - me.pos.z) * dz) / Math.max(d, 1e-3) > 0.8;
    // 21.0: the gun sets the liking too (a shotgun dives into range; it slides while engaging, not only pushing).
    const k = this.persona.slide * me.arm.agility.slide;
    const closing = next === 'push' || (next === 'engage' && me.arm.agility.slide > 1.5);
    let why: 'push' | 'dive' | 'exposed' | 'evade' | null = null;
    if (closing && T && dT >= S.push[0] && dT <= S.push[1] && toward(T.pos, dT) && Math.random() < 0.6 * k) why = 'push';
    else if (next === 'break' && this.evading && !this.goal && Math.random() < ARENA.underFire.slide) why = 'evade';
    else if ((next === 'break' || next === 'retreat') && this.goal) {
      const d = Math.hypot(this.goal.x - me.pos.x, this.goal.z - me.pos.z);
      if (d >= S.dive[0] && d <= S.dive[1] && toward(this.goal, d) && Math.random() < 0.8 * k) why = 'dive';
    } else if ((next === 'hunt' || next === 'flank' || next === 'advance' || next === 'patrol') && Math.random() < 0.06 * k) {
      for (const c of A.director.contacts.values()) {
        if (now - c.seenT < 1 && Math.hypot(c.pos.x - me.pos.x, c.pos.z - me.pos.z) < S.exposed) {
          why = 'exposed';
          break;
        }
      }
    }
    if (!why || !me.open(ctx, dx, dz, S.open)) return;
    // 30.0: a slide comes only out of a sprint, and costs breath.
    if (!this.sprintNow || !this.stamina.slide()) return;
    if (!me.slide()) return;
    A.stats.slides++;
    A.stats.slideWhy[why]++;
    this.slideCd = now + S.cooldown / k;
  }

  /** The current hunt goal is a lane waypoint (not the contact itself). */
  private laneTo = false;

  /**
   * Lane discipline (8.0): a far contact is approached along the bot's own lane, to the waypoint
   * level with it (by progress along the base-to-base axis); within ARENA.laneLeave of it, or once
   * at that waypoint, the bot crosses over to it directly. A raised waypoint (a catwalk on the lane)
   * is taken at any distance: an unseen contact is hunted from the high ground when the lane has it.
   * Null: go straight at the contact.
   */
  private laneGoal(ctx: EnemyCtx, A: ArenaCtx, at: THREE.Vector3): THREE.Vector3 | null {
    this.laneTo = false;
    const L = ctx.lanes;
    const me = this.self;
    if (!L || !L.length) return null;
    const far = Math.hypot(at.x - me.pos.x, at.z - me.pos.z) >= ARENA.laneLeave;
    const W = L[A.director.laneFor(me.uid, me.pos)];
    const pc = A.director.progress(at);
    let best = 0, bd = Infinity;
    W.forEach((w, i) => {
      const d = Math.abs(A.director.progress(w) - pc);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    const w = W[best];
    if (!far && w.y <= 1) return null;
    // 37.1: a contact high over the lane (Old Port's deck and bridge over its lane under the hull) isn't
    // closed on along it: the waypoint level with it was under its feet, and a hunter there turned for
    // it, turned back for the lane, and paced the stair up (17 of 18 got up, median 12 s; one never).
    if (at.y > w.y + 2) return null;
    if (Math.hypot(w.x - me.pos.x, w.z - me.pos.z) < 5 && Math.abs(w.y - me.pos.y) < 1.5) return null;
    this.laneTo = true;
    const off = w.y > 0.5 ? 0.4 : 1.2;
    return new THREE.Vector3(w.x + Math.cos(this.seed) * off, w.y, w.z + Math.sin(this.seed) * off);
  }

  /**
   * 32.0, spread: the 2nd, 3rd … bot hunting one contact comes at it from the side (ARENA.space), not in
   * its teammates' footsteps: a point `approach` m off the line to it, alternating sides, on the nav
   * (the nearest node on that level within 8 m). Null: straight in (the first, close, or nowhere to go).
   */
  private approach(ctx: EnemyCtx, A: ArenaCtx, T: Combatant, at: THREE.Vector3): THREE.Vector3 | null {
    this.approaching = false;
    const S = ARENA.space;
    if (!S.on) return null;
    const me = this.self;
    const dx = at.x - me.pos.x, dz = at.z - me.pos.z;
    const d = Math.hypot(dx, dz);
    const k = A.director.huntSlot(me.uid, T.uid, ctx.time);
    if (k === 0 || d < S.direct) return null;
    const side = k % 2 ? 1 : -1;
    const off = S.approach * Math.ceil(k / 2);
    const px = at.x + (-dz / d) * side * off, pz = at.z + (dx / d) * side * off;
    const nodes = ctx.nav.nodes;
    let best = -1, bd = 64;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (Math.abs(n.y - at.y) > 2) continue;
      const q = (n.x - px) ** 2 + (n.z - pz) ** 2;
      if (q < bd) {
        bd = q;
        best = i;
      }
    }
    if (best < 0) return null;
    const n = nodes[best];
    if (Math.hypot(n.x - me.pos.x, n.z - me.pos.z) < S.arrive) return null;
    this.approaching = true;
    A.stats.approaches++;
    return new THREE.Vector3(n.x, n.y, n.z);
  }
  /** 32.0: the hunt's goal is a side approach (keep its own height). */
  private approaching = false;

  /**
   * 27.0, patrol/search (no bases: TdmData.pads): the team's radar first (the freshest contact, straight
   * at it); else the area the director gave it (ArenaDirector.patrolPick), looked round for a moment on
   * arrival, then the next.
   */
  /**
   * 29.0, HOLD (the team's last stand): a cover spot near the team's centre, claimed, re-picked every
   * lastStand.every s or when the centre has moved away; there, crouched, facing the freshest threat
   * (or out from the centre). With no spot near, a place on a ring round the centre.
   */
  private planHold(ctx: EnemyCtx, A: ArenaCtx) {
    const L = ARENA.lastStand;
    const me = this.self;
    const now = ctx.time;
    const dir = A.director;
    const c = dir.freshest(me.pos, now);
    const moved = this.holdAt && Math.hypot(this.holdAt.x - dir.anchor.x, this.holdAt.z - dir.anchor.z) > L.near + L.drift;
    if (!this.holdAt || moved || now - this.holdT > L.every) {
      this.holdT = now;
      const spot = dir.holdSpot(me.uid, ctx.coverPoints, L.near, this.seed);
      this.holdAt = spot
        ? spot.clone()
        : new THREE.Vector3(dir.anchor.x + Math.cos(this.seed * 3) * 3, dir.anchor.y, dir.anchor.z + Math.sin(this.seed * 3) * 3);
    }
    const there = Math.hypot(this.holdAt.x - me.pos.x, this.holdAt.z - me.pos.z) < 1.2;
    this.goal = there ? null : this.holdAt.clone();
    if (there && !this.held) A.stats.holdArrive++;
    this.held = there;
    // Watching: the freshest threat, else outward from the team's centre.
    const lookAt = c?.pos ?? _v.set(me.pos.x * 2 - dir.anchor.x, me.pos.y, me.pos.z * 2 - dir.anchor.z);
    (this.scan ??= new THREE.Vector3()).set(lookAt.x, me.pos.y + 1.5, lookAt.z);
  }

  /** 37.1: the high-ground post it is sent to (ArenaDirector.watchPost), or null. */
  private watchAt: THREE.Vector3 | null = null;
  /** 65.0: the spot on its post it steps to, and when it picks another. */
  private shuffleAt: THREE.Vector3 | null = null;
  private shuffleT = 0;

  /**
   * 37.1: to the post, then hold it standing (a crouch hides it behind the bridge's rails), facing the
   * freshest contact, else a slow sweep out and down over the floors below.
   */
  private planWatch(ctx: EnemyCtx, A: ArenaCtx) {
    const me = this.self;
    const now = ctx.time;
    const P = this.watchAt!;
    // (2 m: the move eases in over its last metres, and a bridge roof is 3 × 5 m. On the post's own
    // floor: within 1 m of its height a bot near the top of the roof's stair counted as there, and held
    // the stair.)
    const there = Math.hypot(P.x - me.pos.x, P.z - me.pos.z) < 2 && Math.abs(P.y - me.pos.y) < 0.4;
    this.goal = there ? null : new THREE.Vector3(P.x + Math.cos(this.seed) * 0.3, P.y, P.z + Math.sin(this.seed) * 0.3);
    if (there && A.director.watchArrived(me.uid, now)) A.stats[ARENA.roles.on && this.role === 'anchor' ? 'anchorArrive' : 'watchHolds']++;
    // 65.0: on the post it shifts its feet now and then (a step or so off the post's spot): stock-still
    // for 10-15 s it read as stuck, and a head that never moves is easy to pre-aim.
    if (!there) this.shuffleAt = null;
    else if (now > this.shuffleT) {
      this.shuffleT = now + rand(2.5, 5);
      const a = Math.random() * Math.PI * 2, r = 0.4 + Math.random() * 0.5;
      const ca = Math.cos(a), sa = Math.sin(a);
      // (Only where the post's floor goes on half a metre past it: never off a roof's edge.)
      const floor = (k: number) => ctx.col.groundHeightAt(P.x + ca * k, P.z + sa * k, 0.05, P.y) > P.y - 0.25;
      if (floor(r) && floor(r + 0.5) && !ctx.col.blocked(_v.set(P.x + ca * r, P.y, P.z + sa * r), me.radius)) (this.shuffleAt ??= new THREE.Vector3()).set(P.x + ca * r, P.y, P.z + sa * r);
    }
    const c = A.director.freshest(me.pos, now);
    this.scanA += (this.seed > Math.PI ? 1 : -1) * 0.45;
    const s = (this.scan ??= new THREE.Vector3());
    if (c) s.set(c.pos.x, c.pos.y + 1.2, c.pos.z);
    else s.set(me.pos.x + Math.sin(this.scanA) * 14, me.pos.y - 2, me.pos.z + Math.cos(this.scanA) * 14);
  }

  /** 29.0: the hold spot, when it was picked, whether it is there. */
  private holdAt: THREE.Vector3 | null = null;
  private holdT = -Infinity;
  private held = false;

  private planPatrol(ctx: EnemyCtx, A: ArenaCtx) {
    const me = this.self;
    const now = ctx.time;
    // 42.0: a wolf keeps to its way round (it takes on busy contacts through its target choice).
    const c = ARENA.roles.on && this.role === 'wolf' ? null : A.director.freshest(me.pos, now, me.uid);
    if (c && Math.hypot(c.pos.x - me.pos.x, c.pos.z - me.pos.z) <= ARENA.patrol.radar) {
      this.goal = c.pos.clone();
      return;
    }
    if (now < this.dwellUntil) {
      this.goal = null;
      // Looking round: the look point swings either way at each decide (faced smoothly in the move).
      this.scanA += (this.seed > Math.PI ? 1 : -1) * 0.8;
      (this.scan ??= new THREE.Vector3()).set(me.pos.x + Math.sin(this.scanA) * 10, me.pos.y + 1.5, me.pos.z + Math.cos(this.scanA) * 10);
      return;
    }
    if (this.follow(A, now)) return;
    this.scan = null;
    // 41.0: the director sent its fireteam to another sector: a new area.
    if (A.director.takeRepick(me.uid)) this.hva = -1;
    let h = this.hva >= 0 ? A.director.hvas[this.hva] : null;
    // Arrived: as near as the director counts an area looked at (the move stops 2 m short of its goal).
    if (h && Math.hypot(h.x - me.pos.x, h.z - me.pos.z) < ARENA.patrol.near && Math.abs(h.y - me.pos.y) < 1.5) {
      A.director.visited(this.hva, now);
      A.stats.patrolArrive++;
      const [d0, d1] = ARENA.patrol.dwell;
      this.dwellUntil = now + d0 + Math.random() * (d1 - d0);
      this.scanA = me.yaw;
      this.hva = -1;
      this.goal = null;
      return;
    }
    if (!h) {
      this.hva = A.director.patrolPick(me.uid, me.pos, now);
      h = this.hva >= 0 ? A.director.hvas[this.hva] : null;
      if (!h) return;
    }
    // 34.0: less off a raised area (as a lane's waypoints): 0.8 m off a 3 m deck's patrol point put
    // some bots' goals in the air beside it, and they stood under it (self-play, Neon Block's rail).
    const off = h.y > 0.5 ? 0.3 : 0.8;
    this.goal = new THREE.Vector3(h.x + Math.cos(this.seed) * off, h.y, h.z + Math.sin(this.seed) * off);
  }

  /**
   * 41.0, a fireteam's member with nothing on the board goes with its leader (ARENA.sectors): to the
   * leader when it has fallen behind (or is on another level), else to the leader's patrol area,
   * beside it; there, it looks round, its sweep the other way to the leader's. False: it leads (or
   * has no fireteam), and patrols on its own.
   */
  private follow(A: ArenaCtx, now: number) {
    const S = ARENA.sectors;
    const lead = S.on ? A.director.leaderOf(this.self.uid) : null;
    if (!lead) {
      this.following = false;
      return false;
    }
    const me = this.self;
    if (this.hva >= 0) {
      A.director.patrolRelease(me.uid);
      this.hva = -1;
    }
    const keep = Math.max(S.followMin, S.follow * A.director.densityR);
    const dl = Math.hypot(lead.pos.x - me.pos.x, lead.pos.z - me.pos.z);
    const i = A.director.claimOf(lead.uid);
    const h = i >= 0 ? A.director.hvas[i] : null;
    // The leader is fighting what this one can't take on (out of its sight, or the team has enough on
    // it): it comes up beside the leader and watches round it, not standing back.
    const close = A.director.fighting(lead.uid, now) ? S.followMin * 0.6 : keep;
    if (dl > close || Math.abs(lead.pos.y - me.pos.y) > 2.5) {
      if (!this.following) A.stats.follows++;
      this.following = true;
      this.goal = lead.pos.clone();
      this.scan = null;
      return true;
    }
    this.following = false;
    if (h && (Math.hypot(h.x - me.pos.x, h.z - me.pos.z) > ARENA.patrol.near || Math.abs(h.y - me.pos.y) > 1.5)) {
      const off = h.y > 0.5 ? 0.3 : 1.6;
      this.goal = new THREE.Vector3(h.x + Math.cos(this.seed) * off, h.y, h.z + Math.sin(this.seed) * off);
      this.scan = null;
      return true;
    }
    this.goal = null;
    this.scanA += (this.seed > Math.PI ? -1 : 1) * 0.6;
    (this.scan ??= new THREE.Vector3()).set(me.pos.x + Math.sin(this.scanA) * 10, me.pos.y + 1.5, me.pos.z + Math.cos(this.scanA) * 10);
    return true;
  }
  /** 41.0: on its way back to its leader (counted once a time). */
  private following = false;

  /** No contact: walk the lane towards the director's front, then patrol a step either side of it. */
  private planLane(ctx: EnemyCtx, A: ArenaCtx) {
    const L = ctx.lanes;
    const me = this.self;
    // The freshest contact on the board beats the lane (the team's radar). 18.0: on a strict lane (the
    // map's centre of gravity: the maglev's aisle) it is closed on along the lane, as a far hunt is.
    // 44.0: with the fronts, only a contact within the radar or in its own sector: a fight in another
    // lane is that lane's (the team doesn't all converge on it, as 20.0's did).
    const D = A.director;
    const R2 = ARENA.fronts.radar ** 2;
    const mine = D.fronts && L?.length ? D.sectorOfLane(D.laneFor(me.uid, me.pos)) : -1;
    const c = D.freshest(me.pos, ctx.time, me.uid, D.fronts ? (k) => (k.pos.x - me.pos.x) ** 2 + (k.pos.z - me.pos.z) ** 2 <= R2 || D.fronts!.sectorOf(k.pos.x, k.pos.y, k.pos.z) === mine : undefined);
    if (c) {
      const strict = !!L && L.length > 0 && A.director.isStrict(A.director.laneFor(me.uid, me.pos));
      this.goal = (strict ? this.laneGoal(ctx, A, c.pos) : null) ?? c.pos.clone();
      return;
    }
    if (!L || !L.length) return;
    const lane = A.director.laneFor(me.uid, me.pos);
    // 51.0: a frontliner goes for its front's point while its team doesn't hold it (or is losing it).
    if (this.pointGoal(ctx, A, Infinity)) return;
    const W = L[lane];
    const want = A.director.laneTarget[lane] ?? 0;
    if (this.laneIdx < 0 || this.laneIdx >= W.length) {
      let bi = 0, bd = Infinity;
      W.forEach((w, i) => {
        const d = Math.hypot(w.x - me.pos.x, w.z - me.pos.z);
        if (d < bd) {
          bd = d;
          bi = i;
        }
      });
      this.laneIdx = bi;
    }
    const at = W[this.laneIdx];
    // Arrived means on its level too: a catwalk waypoint isn't reached from the floor below it.
    const arrived = Math.hypot(at.x - me.pos.x, at.z - me.pos.z) < 3 && Math.abs(at.y - me.pos.y) < 1.5;
    if (arrived) {
      if (this.laneIdx < want) this.laneIdx++;
      else if (this.laneIdx > want) this.laneIdx--;
      else {
        // At the front with nobody there: keep moving, a waypoint either side of it.
        this.laneIdx = Math.max(0, Math.min(W.length - 1, want + this.patrol));
        this.patrol = -this.patrol;
      }
    }
    const w = W[this.laneIdx];
    // Spread a lane so it isn't walked single file (less on a raised deck: it's 3 m wide).
    this.goal = this.spotNear(ctx, w, w.y > 0.5 ? 0.4 : 1.6);
  }

  /**
   * 51.0: a frontliner (not a wolf or an anchor) whose front's point its team doesn't hold, or is
   * losing, within `reach` m: the goal is a spot of its own on the point (its seed: not all to its
   * middle). True if it set one.
   */
  private pointGoal(ctx: EnemyCtx, A: ArenaCtx, reach: number) {
    const D = A.director;
    if (!D.objectives || this.role === 'wolf' || this.role === 'anchor' || !ctx.lanes?.length) return false;
    const me = this.self;
    const o = D.objectiveFor(D.sectorOfLane(D.laneFor(me.uid, me.pos)));
    if (!o || Math.hypot(o.pos.x - me.pos.x, o.pos.z - me.pos.z) > reach) return false;
    let spot = this.spotNear(ctx, o.pos, Math.min(o.r * 0.55, 5));
    // On its spot already: another one on the point (it holds the point on the move, not standing).
    if (Math.hypot(spot.x - me.pos.x, spot.z - me.pos.z) < 1.5 && Math.abs(spot.y - me.pos.y) < 1.5) {
      this.seed += 2.1;
      spot = this.spotNear(ctx, o.pos, Math.min(o.r * 0.55, 5));
    }
    this.goal = spot;
    return true;
  }

  /**
   * Its own spot `off` m from `p` (its seed's bearing), on `p`'s level; `p` itself where that spot has
   * no floor at that level or no room for a body (51.0: a lane's waypoint in a 2.8 m alley put the spot in its wall, and the bot
   * walked at the wall for good).
   */
  private spotNear(ctx: EnemyCtx, p: THREE.Vector3, off: number) {
    const x = p.x + Math.cos(this.seed) * off, z = p.z + Math.sin(this.seed) * off;
    // (And a floor there on `p`'s level: round a point on a gantry, its spot was in the air beside it.)
    // (53.0: and inside the map, in sight of `p`: by Neon Block's east point the spot fell behind the
    // boundary's facade, on open ground no route reaches.)
    const bad =
      off > 0 &&
      ((ctx.bounds && !ctx.bounds.containsPoint(_xz.set(x, z))) ||
        ctx.col.blocked(_v.set(x, p.y + 1, z), 0.5) ||
        Math.abs(ctx.col.groundHeightAt(x, z, 0.3, p.y + 0.6) - p.y) > 0.6 ||
        !ctx.col.lineOfSight(_v.set(p.x, p.y + 1, p.z), _v2.set(x, p.y + 1, z)));
    if (bad) return new THREE.Vector3(p.x, p.y, p.z);
    return new THREE.Vector3(x, p.y, z);
  }

  /**
   * 19.0, the cover-hop push (ARENA.coverPush, a map's profile turns it on): a close-range gun pushing
   * a target it sees more than `minDist` m away keeps a hop: a cover spot within `hop` m of it, at
   * least `gain` m nearer the target, that the target can't see (a wall or a trunk: one ray; or the
   * undergrowth: the concealment field, no ray). Re-picked every `every` s or on arrival. False: no
   * spot (or not this gun, or close enough): it rushes straight in.
   */
  private hopping(ctx: EnemyCtx, A: ArenaCtx, T: Combatant, now: number): boolean {
    const C = ARENA.coverPush;
    const me = this.self;
    // 21.0: a gun can hop on every map (the shotgun: BotArm.agility.hop).
    if (!(C.on && C.arms.includes(me.arm.id)) && !me.arm.agility.hop) return false;
    const dT = Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z);
    if (dT < C.minDist) {
      this.hop = null;
      return false;
    }
    // Picked (or found nothing) a moment ago: keep that answer (the scan and its rays are rationed).
    if (now - this.hopT < C.every) return this.hop !== null;
    this.hopT = now;
    this.hop = null;
    const cands: [number, THREE.Vector3][] = [];
    for (const p of ctx.coverPoints) {
      const d = Math.hypot(p.x - me.pos.x, p.z - me.pos.z);
      if (d < 1.5 || d > C.hop || Math.abs(p.y - me.pos.y) > 1.2) continue;
      const toT = Math.hypot(p.x - T.pos.x, p.z - T.pos.z);
      if (toT > dT - C.gain || toT < 3) continue;
      // Nearer the target is better; a long detour sideways is worse.
      cands.push([toT + d * 0.5, p]);
    }
    cands.sort((a, b) => a[0] - b[0]);
    const eye = _v.set(T.pos.x, T.pos.y + 1.6, T.pos.z);
    for (let k = 0; k < Math.min(2, cands.length); k++) {
      const p = cands[k][1];
      if (A.tactical) {
        if (hardCover(ctx, p, T.pos)) { this.hop = p.clone(); return true; }
        continue;
      }
      const chest = new THREE.Vector3(p.x, p.y + 1.1, p.z);
      if (ctx.concealment && ctx.concealment(eye, chest) < 0.35) {
        this.hop = p.clone();
        return true;
      }
      if (!A.sched.canAfford(1)) break;
      A.sched.spend(1);
      if (!ctx.col.lineOfSight(eye, chest)) {
        this.hop = p.clone();
        return true;
      }
    }
    return false;
  }

  /** 20.0: break from a long-range shooter now? (see the decide: not while winning that duel). */
  private evadeNow(now: number, T: Combatant | null, dT: number): boolean {
    const U = ARENA.underFire;
    if (!U.on || now - this.snipedT > U.window || now < this.evadeCd || this.state === 'break' || this.state === 'push' || this.state === 'retreat') return false;
    const by = this.snipedBy;
    if (!by || !by.alive) return false;
    // Its own target, close or nearly in its sights: it fights instead.
    if (T === by && (dT < U.range || (this.aiming && this.focusT >= this.focusNeed * U.duel))) return false;
    return true;
  }

  /** The nearest spot within 7 m the threat can't see (one ray each, two tries), else null (it strafes out). */
  private breakSpot(ctx: EnemyCtx, A: ArenaCtx, T: Combatant, radius = ARENA.breakRadius): THREE.Vector3 | null {
    const me = this.self;
    const threat = A.tactical && !this.visible(T) ? A.director.contacts.get(T.uid)?.pos : T.pos;
    if (!threat) return null;
    const cands: [number, THREE.Vector3][] = [];
    for (const p of ctx.coverPoints) {
      const d = Math.hypot(p.x - me.pos.x, p.z - me.pos.z);
      if (d > radius || Math.abs(p.y - me.pos.y) > 1) continue;
      const dt = Math.hypot(p.x - threat.x, p.z - threat.z);
      if (dt < 5) continue;
      // Away from the threat is better than towards it.
      const away = ((me.pos.x - threat.x) * (p.x - me.pos.x) + (me.pos.z - threat.z) * (p.z - me.pos.z)) / Math.max(1, dt);
      cands.push([d - away * 0.3, p]);
    }
    cands.sort((a, b) => a[0] - b[0]);
    if (A.tactical) {
      for (const [, p] of cands.slice(0, 5)) if (hardCover(ctx, p, threat)) return p.clone();
      return null;
    }
    const eye = new THREE.Vector3(T.pos.x, T.pos.y + 1.6, T.pos.z);
    for (let k = 0; k < Math.min(2, cands.length); k++) {
      if (!A.sched.canAfford(1)) break;
      A.sched.spend(1);
      const p = cands[k][1];
      if (!ctx.col.lineOfSight(eye, _v.set(p.x, p.y + 1.0, p.z))) return p.clone();
    }
    return null;
  }

  /**
   * 30.0: why it would sprint now (or null: it walks). Retreating or diving for cover; flanking;
   * pushing with a close gun (SMG, shotgun, pistol), or closing to range with one; moving across
   * ground a hostile can see (in its own view, or seen by the team just now, near).
   */
  private sprintReason(A: ArenaCtx, T: Combatant | null, tv: boolean, gunner: boolean, now: number): keyof ArenaCtx['stats']['sprintWhy'] | null {
    const st = this.state;
    if (st === 'retreat' || st === 'break' || st === 'recover') return 'retreat';
    if (st === 'stalk') return 'flank';
    if (st === 'flank') return 'flank';
    const close = !gunner || this.self.arm.id !== 'ar';
    if (st === 'push') return close ? 'push' : null;
    // 55.0: on a trail it runs it down (in sight a rifle walks and fires).
    if (st === 'chase') return close || !this.chasing || !this.visible(this.chasing) ? 'push' : null;
    if (st === 'engage') {
      // Only to close a gap the gun can't shoot across (its strafe is a walk anyway).
      const far = T && Math.hypot(T.pos.x - this.self.pos.x, T.pos.z - this.self.pos.z) > this.reachOf(T, now);
      return far && close ? 'push' : null;
    }
    // Hunting, patrolling, holding, advancing: only across ground a hostile can see.
    if (tv) return 'cross';
    for (const s of this.seen.values()) if (s.vis) return 'cross';
    const S = ARENA.stamina;
    const me = this.self;
    for (const c of A.director.contacts.values()) {
      if (now - c.seenT < S.exposedFor && Math.hypot(c.pos.x - me.pos.x, c.pos.z - me.pos.z) < S.exposedR) return 'cross';
    }
    // 65.0: somewhere far to be (ARENA.rotate).
    const R = ARENA.rotate;
    if (R.on && !A.tactical && this.goal && st !== 'hold' && Math.hypot(this.goal.x - me.pos.x, this.goal.z - me.pos.z) > R.far) return 'rotate';
    return null;
  }

  // ------------------------------------------------------------------ act
  /** Every frame: aim, fire, move. Fills `desired` (velocity) and returns the crouch it wants. */
  act(dt: number, ctx: EnemyCtx, desired: THREE.Vector3): number {
    const A = ctx.arena!;
    const me = this.self;
    const now = ctx.time;
    this.nowT = now;
    this.stateT += dt;
    me.tac.actionT += dt;
    me.tac.phaseT += dt;
    this.jumpCd -= dt;
    this.jitter = Math.max(0, this.jitter - dt * 0.04);
    this.bloom = Math.max(0, this.bloom - dt * (ARENA.bloom / ARENA.bloomTime));
    if (this.state === 'emerge') {
      if (this.stateT > ARENA.emerge) this.urgent = true;
      return 0;
    }
    const T = this.target;
    const tv = T !== null && this.visible(T);
    const gunner = me.kind === 'gunner';
    let crouch = 0;
    let strafing = false;
    this.updateAim(dt, now, T, tv, gunner);

    // ---- Movement by state.
    // 21.0: the gun in hand sets the pace (the pistol runs fastest, the shotgun is heaviest).
    const agile = gunner ? me.arm.agility.run : 1;
    const run = me.speed * (gunner ? ARENA.run : 1) * agile * (A.tactical ? PORT_PACE.patrol : 1);
    // 30.0: the sprint needs a reason and the breath for it (Stamina.ts); otherwise it walks (`run`).
    const full = me.speed * (gunner ? ARENA.sprint : 1.05) * agile * (A.tactical ? PORT_PACE.rush : 1);
    const why = this.sprintReason(A, T, tv, gunner, now);
    const S = ARENA.stamina;
    // Optional sprints start with `reserve`, keep `floor` for the fight; a push keeps `pushFloor`.
    const v = this.stamina.value;
    // 65.0: the opening's run for the middle goes down to the push's floor.
    const floor = why === 'rotate' && now - A.director.startT < ARENA.rotate.opening ? S.pushFloor : S.floor;
    const room = why === 'retreat' ? true : why === 'push' ? v > S.pushFloor : this.sprintNow ? v > floor : v >= S.reserve;
    const ok = !STAMINA.on || (why !== null && this.stamina.canSprint && room);
    const sprint = ok ? full : run;
    // 90.0: a frag it has noticed near it: away from it first, whatever it was doing.
    const nade = this.swing ? null : this.nadeToFlee(ctx, now);
    if (!A.tactical || nade || this.swing) {
      this.cover.reset();
      this.breach.reset();
    }
    if (this.breach.active) {
      if ((tv && !this.breach.canEngage) || this.reloading) this.breach.reset();
      else this.breach.update(ctx, me, T?.alive ? T.uid : -1);
      if (!this.breach.active) this.urgent = true;
    }
    if (gunner && !nade && !this.breach.active && !this.cover.active) {
      this.considerFrag(ctx, A, T, tv, now);
      if (this.rockets > 0) this.considerRocket(ctx, A, T, tv, now);
    }
    if (nade) {
      this.flee(ctx, nade, full, desired);
    } else if (this.swing) {
      this.melee(dt, ctx, desired);
    } else if (this.breach.active) {
      crouch = this.breach.move(me, run, desired);
      strafing = this.breach.canEngage && desired.lengthSq() > 0.1;
    } else if (this.cover.active) {
      crouch = this.cover.move(me, run, desired);
      strafing = desired.lengthSq() > 0;
    } else if (this.state === 'engage' && gunner && T && Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z) > this.reachOf(T, now)) {
      // Out of effective range: sprint up (no shots, see gun()) until it is in range.
      me.steer(T.pos, sprint, ctx, dt, desired);
    } else if (this.state === 'engage' && gunner && T) {
      strafing = true;
      // Aiming: feet planted while it focuses, then a walking strafe; from the hip, the full run.
      // 21.0: a pistol keeps its full run while aiming (no planted feet): it strafes hard the whole fight.
      const am = me.arm.agility.aimMove;
      const sp = this.aiming ? run * (am ?? (this.focusT < this.focusNeed ? ARENA.ads.focusMove : ARENA.ads.walk)) : run;
      this.strafe(dt, ctx, T, A.tactical ? sp * PORT_PACE.strafe : sp, desired);
    } else if (this.state === 'push' && gunner && T && tv && this.hopping(ctx, A, T, now)) {
      // 19.0: hop from cover to cover towards it (the spot is out of its sight), firing on the way.
      if (me.steer(this.hop!, sprint, ctx, dt, desired) < 1) {
        // Arrived: the next hop at once.
        this.hop = null;
        this.hopT = -Infinity;
      }
    } else if ((this.state === 'push' || this.state === 'engage') && T) {
      // Rush: straight at it (a runner zig-zags while it is being watched).
      const goal = tv ? T.pos : (A.director.contacts.get(T.uid)?.pos ?? T.pos);
      const d = me.steer(goal, sprint, ctx, dt, desired);
      if (!gunner && tv && d > 4.5) {
        const l = Math.hypot(desired.x, desired.z) || 1;
        const side = Math.sin(now * 2.6 * this.zig + this.seed) * 0.7;
        const nx = desired.x / l, nz = desired.z / l;
        desired.x += -nz * side * l;
        desired.z += nx * side * l;
      }
      if (gunner && d < 6) {
        // Close enough: circle it instead of running into it.
        strafing = true;
        this.strafe(dt, ctx, T, run, desired);
      }
      if (!gunner && tv && d < ARENA.melee.start && Math.abs(T.pos.y - me.pos.y) < 1.2) {
        this.swing = 'windup';
        this.swingT = 0;
        me.tac.action = 'windup';
        me.tac.actionT = 0;
      }
    } else if (this.state === 'chase' && this.chasing) {
      // 55.0: in sight, at it (a rifle closes to 14 m, a close gun to 6, then circles it, firing);
      // out of sight, down the trail.
      const V = this.chasing;
      if (this.visible(V)) {
        const near = me.arm.id === 'ar' ? 14 : 6;
        const d = me.steer(V.pos, sprint, ctx, dt, desired);
        if (gunner && d < near) {
          strafing = true;
          this.strafe(dt, ctx, V, run, desired);
        }
      } else if (this.goal) {
        if (me.steer(this.goal, sprint, ctx, dt, desired) < 1.5 && Math.abs(this.goal.y - me.pos.y) < 1.5) {
          this.goal = null;
          this.trailDone = true;
          this.urgent = true;
        }
      }
    } else if (this.state === 'stalk' && T) {
      // 42.0: closing in behind it, gun down (it fires once it turns, or close enough: engage).
      me.steer(T.pos, sprint, ctx, dt, desired);
    } else if (this.state === 'recover') {
      // 42.0: into cover out of the shooter's sight, then down behind it until it has healed.
      if (this.goal) {
        if (me.steer(this.goal, sprint, ctx, dt, desired) < 0.7) {
          desired.set(0, 0, 0);
          this.goal = null;
        }
      } else crouch = 1;
    } else if (this.state === 'break') {
      if (this.goal) {
        const d = me.steer(this.goal, sprint, ctx, dt, desired);
        if (d < 0.7) {
          desired.set(0, 0, 0);
          crouch = 1;
        }
      } else if (T) {
        // No spot: sidestep out of its line, away from it.
        this.strafe(dt, ctx, T, sprint, desired, -1);
      }
    } else if (this.state === 'hold') {
      // 29.0: no sprinting on the last stand; at the spot, down behind it. 37.1: a watch sprints to
      // its post and stands there.
      A.stats.holdT += dt;
      if (this.goal) me.steer(this.goal, this.watchAt ? sprint : run, ctx, dt, desired);
      else if (this.watchAt) {
        A.stats.watchT += dt;
        // Fighting from the post: a strafe across it (a standing target on a roof was shot off it: 14
        // deaths there to 5 kills from it), held within WATCH_LEASH m of the post, never off it.
        if (gunner && T && tv) {
          strafing = true;
          this.strafe(dt, ctx, T, run * ARENA.ads.walk, desired);
          const ox = this.watchAt.x - me.pos.x, oz = this.watchAt.z - me.pos.z, o = Math.hypot(ox, oz);
          const along = (desired.x * ox + desired.z * oz) / (o || 1);
          if (o > WATCH_LEASH && along < 0) {
            // Off the leash: drop the outward part, step back towards the post.
            desired.x -= (ox / o) * along - (ox / o) * run * 0.5;
            desired.z -= (oz / o) * along - (oz / o) * run * 0.5;
          }
        } else if (this.shuffleAt && Math.hypot(this.shuffleAt.x - me.pos.x, this.shuffleAt.z - me.pos.z) > 0.15) me.steer(this.shuffleAt, run * 0.35, ctx, dt, desired);
      } else crouch = 1;
    } else if ((this.state === 'hunt' || this.state === 'advance' || this.state === 'patrol' || this.state === 'flank' || this.state === 'retreat') && this.goal) {
      // 29.0: on the last stand a hunt is walked, not sprinted (a retreat still runs flat out).
      // (Pressing on the clock it still runs, not sprints: the group moves as one.)
      const pace = A.director.lastStand && ARENA.lastStand.on && this.state !== 'retreat' ? run : sprint;
      const d = me.steer(this.goal, pace, ctx, dt, desired);
      const at = this.state === 'flank' ? ARENA.flank.arrive : 2;
      if (d < at && Math.abs(this.goal.y - me.pos.y) < 1.5) {
        if (this.state === 'hunt' && T) A.director.cleared(T.uid, now);
        if (this.state === 'flank') A.stats.flankArrive++;
        this.goal = null;
        this.urgent = true;
      }
    } else this.urgent = this.urgent || this.stateT > 0.3;

    // ---- Facing: the target, else where the threat was (pre-aim), else where it runs. Retreating it
    // runs, looking where it goes (12.0).
    const fleeing = this.state === 'retreat';
    if (this.breach.active && !tv) {
      this.aimPoint.copy(this.breach.aim);
      me.face(this.aimPoint, dt, ARENA.yawRate);
    } else if (this.cover.active && !tv) {
      this.aimPoint.copy(this.cover.threat).y += 1.15;
      me.face(this.aimPoint, dt, ARENA.yawRate);
    } else if (tv && !fleeing) {
      // Between visibility probes use the team's last observation. Crossing a cardboard edge
      // cannot keep updating the shooter's lead until the next probe reports the loss.
      const report = A.tactical ? A.director.contacts.get(T.uid) : undefined;
      const p = report?.pos ?? T.pos;
      const flight = Math.hypot(p.x - me.pos.x, p.z - me.pos.z) / ARENA.boltSpeed;
      _aim.set(p.x, p.y + T.chestY, p.z).addScaledVector(report?.vel ?? T.vel, flight);
      this.aimPoint.copy(_aim);
      me.face(_aim, dt, ARENA.yawRate);
    } else if (now < this.snapUntil && !fleeing) {
      // 35.0: shot at by one it can't see: it turns to the shot's origin, fast (its eyes then find it).
      me.face(this.snapAt, dt, ARENA.yawRate);
    } else if (this.state === 'chase' && this.chasing) {
      // 55.0: its gun on where it went (pre-aimed: chest height).
      me.face(_v.set(this.chaseAt.x, this.chaseAt.y + this.chasing.chestY, this.chaseAt.z), dt, 12);
    } else if (T && this.state !== 'advance' && this.state !== 'patrol' && !fleeing) {
      const c = A.director.contacts.get(T.uid);
      const p = c?.pos ?? T.pos;
      if (Math.hypot(p.x - me.pos.x, p.z - me.pos.z) < 25) me.face(_v.set(p.x, p.y + 1.3, p.z), dt, 12);
      else if (Math.hypot(me.vel.x, me.vel.z) > 0.3) me.face(_v.copy(me.pos).add(me.vel), dt, 10);
    } else if (Math.hypot(me.vel.x, me.vel.z) > 0.3) {
      // 35.0 (ARENA.scan): on the way out of its half, a glance to each side now and then.
      if (this.glance(A, now)) {
        const a = Math.atan2(me.vel.x, me.vel.z) + this.scanSide * ARENA.scan.angle * (Math.PI / 180);
        me.face(_v.set(me.pos.x + Math.sin(a) * 10, me.pos.y + 1.5, me.pos.z + Math.cos(a) * 10), dt, 12);
      } else me.face(_v.copy(me.pos).add(me.vel), dt, 10);
    } else if (this.scan && (this.state === 'patrol' || this.state === 'hold')) me.face(this.scan, dt, 5);

    // ---- Fire (gunner) and reload.
    const holdFire = this.state === 'stalk' || this.state === 'recover' || this.cover.hiding;
    if (gunner) this.gun(dt, ctx, A, tv && !fleeing && !holdFire ? T : null, strafing);
    me.tac.phase = this.reloading ? 'reload' : this.breach.active && !tv ? 'aim' :
      tv && gunner && !this.cover.hiding ? (this.aiming && this.focusT < this.focusNeed ? 'aim' : 'fire') : '';
    if (this.aiming) A.stats.aimT += dt;

    // ---- Vault what's in the way; jump now and then.
    this.probeT -= dt;
    const hs = Math.hypot(desired.x, desired.z);
    if (this.probeT <= 0 && hs > 1.5 && !me.airborne && !this.cover.active && !this.breach.active) {
      this.probeT = 0.1;
      const h = me.wallAhead(ctx, desired.x / hs, desired.z / hs, _wallOut);
      if (h > 0) this.tryJump(ctx, true, Math.sqrt(2 * ARENA.gravity * (h + 0.3)), 'vault');
      // 58.0: a wall it walks into: a window in it to dive through (its route may run through one).
      else if (_wallOut.wall && me.diveThrough && A.sched.canAfford(4) && ctx.time - this.diveTry > 0.6) {
        this.diveTry = ctx.time;
        A.sched.spend(4);
        if (me.diveThrough(ctx, desired.x / hs, desired.z / hs)) A.stats.windowDives++;
      }
    }

    // ---- 30.0: the pool. Sprinting means it chose to and is moving faster than its walk.
    {
      const hs = Math.hypot(desired.x, desired.z);
      this.sprintNow = ok && STAMINA.on && hs > run * 1.05;
      const emptied = this.stamina.stats.emptied;
      this.stamina.step(dt, this.sprintNow, hs < 0.5 || crouch > 0.5);
      if (STAMINA.on) {
        if (this.sprintNow && why) A.stats.sprintWhy[why] += dt;
        if (this.stamina.exhausted) A.stats.exhaustedT += dt;
        if (this.stamina.stats.emptied > emptied) A.stats.emptied++;
      }
    }

    // ---- 65.0: the watchdog. A goal with no route from here walks it to the graph's nearest node and
    // stands it there until the goal changes (self-play: wolves 10-14 s on a patrol area up on a roof,
    // flankers 7-9 s); and anything else that leaves it standing with somewhere to go. The goal is dropped
    // (a patrol area counted as looked at) and it thinks again now.
    const sp = Math.hypot(me.vel.x, me.vel.z);
    const W = ARENA.watchdog;
    if (W.on && this.goal && !tv && !this.breach.active && MOVERS.has(this.state)) {
      this.noRouteT = me.noRoute ? this.noRouteT + dt : 0;
      this.stillT = sp < 0.3 && Math.hypot(this.goal.x - me.pos.x, this.goal.z - me.pos.z) > 2.5 ? this.stillT + dt : 0;
      if (this.noRouteT > W.noRoute || this.stillT > W.still) {
        A.stats.idle.replans[this.noRouteT > W.noRoute ? 'noRoute' : 'still']++;
        if (this.state === 'patrol' && this.hva >= 0) {
          A.director.visited(this.hva, now);
          this.hva = -1;
        }
        if (this.state === 'hunt' && T) A.director.cleared(T.uid, now);
        if (this.state === 'chase') this.trailDone = true;
        this.goal = null;
        this.noRouteT = this.stillT = 0;
        this.urgent = true;
      }
    } else this.noRouteT = this.stillT = 0;

    // ---- Stats.
    const st = A.stats;
    // 65.0: standing still with nothing in sight (a stretch over 6 s is logged when it ends: how long,
    // state, crouched, role, where, its goal's distance and rise, no route, the move it ends with, airborne).
    if (sp < 0.3 && !tv) {
      st.idle.t += dt;
      this.idleT += dt;
    } else if (this.idleT > 0) {
      if (this.idleT > 6 && st.idle.long.length < 80) st.idle.long.push([+this.idleT.toFixed(1), this.state, crouch > 0.5, this.role, +me.pos.x.toFixed(1), +me.pos.y.toFixed(1), +me.pos.z.toFixed(1), this.goal ? +Math.hypot(this.goal.x - me.pos.x, this.goal.z - me.pos.z).toFixed(1) : -1, this.goal ? +(this.goal.y - me.pos.y).toFixed(1) : 0, me.noRoute ? 1 : 0, +Math.hypot(desired.x, desired.z).toFixed(2), me.airborne ? 1 : 0]);
      this.idleT = 0;
    }
    if (st.firstMid[me.team] === null && Math.hypot(me.pos.x, me.pos.z) < 15 && A.director.startT !== undefined) st.firstMid[me.team] = +(now - A.director.startT).toFixed(1);
    st.aliveT += dt;
    st.speedSum += sp * dt;
    if (sp > 1.5) st.movingT += dt;
    if (this.state === 'break') st.breakT += dt;
    if (crouch > 0.5) st.crouchT += dt;
    return crouch;
  }

  /**
   * 90.0: the frag it runs from: the nearest one within NADE.dodge m that can hurt it (the other
   * team's, or its own) and that it has noticed (in its sight, or close; after its reaction time).
   * Looked for every 0.15 s.
   */
  private nadeToFlee(ctx: EnemyCtx, now: number): LiveGrenade | null {
    const G = ctx.grenades;
    if (!G) return null;
    const me = this.self;
    if (now >= this.nadeLookT) {
      this.nadeLookT = now + 0.15;
      let best: LiveGrenade | null = null, bd = NADE.dodge;
      for (const g of G.live) {
        if (!g.active || g.fuse < 0.1 || (g.team === me.team && g.by !== me)) continue;
        if (g.age < this.nadeReact && g.by !== me) continue;
        const d = Math.hypot(g.body.pos.x - me.pos.x, g.body.pos.z - me.pos.z);
        if (d >= bd || Math.abs(g.body.pos.y - me.pos.y) > 3) continue;
        if (d > NADE.feel && !ctx.col.lineOfSight(_v.set(me.pos.x, me.pos.y + 1.5, me.pos.z), _miss.copy(g.body.pos).setY(g.body.pos.y + 0.12))) continue;
        best = g;
        bd = d;
      }
      if (best && best !== this.fleeing) {
        G.stats.dodges++;
        if (best.by !== me) me.bark('nade', ctx);
      }
      this.fleeing = best;
    }
    const g = this.fleeing;
    if (g && (!g.active || g.fuse <= 0)) this.fleeing = null;
    return this.fleeing;
  }

  /** 90.0: away from the frag at `speed`, round what's in the way (the clear one of seven headings). */
  private flee(ctx: EnemyCtx, g: LiveGrenade, speed: number, desired: THREE.Vector3) {
    const me = this.self;
    let ax = me.pos.x - g.body.pos.x, az = me.pos.z - g.body.pos.z;
    const l = Math.hypot(ax, az);
    if (l < 0.05) {
      me.facing(_f);
      ax = -_f.x;
      az = -_f.y;
    } else {
      ax /= l;
      az /= l;
    }
    for (const a of FLEE_TURNS) {
      const c = Math.cos(a), s = Math.sin(a);
      const dx = ax * c - az * s, dz = ax * s + az * c;
      if (me.open(ctx, dx, dz, 2.5)) {
        desired.set(dx * speed, 0, dz * speed);
        return;
      }
    }
    desired.set(ax * speed, 0, az * speed);
  }

  /**
   * 90.0: a frag at a target in cover. A gunner with one left, the team's last throw NADE.teamGap s
   * ago, at a target NADE.min..max m off: one it lost behind something in the last few seconds (where
   * it was last seen), or one standing still in its sight. Never where a teammate stands. The arc is
   * planned through the map (Explosives.planThrow); none that lands near it, no throw (for a while).
   */
  private considerFrag(ctx: EnemyCtx, A: ArenaCtx, T: Combatant | null, tv: boolean, now: number) {
    const G = ctx.grenades;
    const me = this.self;
    if (!G || !T || !T.alive || this.nades <= 0 || now < this.fragT || me.airborne || me.sliding) return;
    this.fragT = now + NADE.think * (0.7 + Math.random() * 0.6);
    if (now - (G.teamLast[me.team] ?? -Infinity) < NADE.teamGap) return;
    if (this.state !== 'engage' && this.state !== 'push' && this.state !== 'hunt' && this.state !== 'hold' && this.state !== 'chase') return;
    const c = A.director.contacts.get(T.uid);
    let at: THREE.Vector3 | null = null;
    if (tv) {
      if (Math.hypot(T.vel.x, T.vel.z) < 1.2 && Math.random() < NADE.camper) at = T.pos;
    } else if (c && now - c.seenT > NADE.hidden[0] && now - c.seenT < NADE.hidden[1]) at = c.pos;
    if (!at) return;
    const d = Math.hypot(at.x - me.pos.x, at.z - me.pos.z);
    G.stats.looks++;
    if (d < NADE.min || d > NADE.max) {
      G.stats.range++;
      return;
    }
    for (const f of ctx.friends ?? [])
      if (f.alive && f !== me && Math.hypot(f.pos.x - at.x, f.pos.z - at.z) < NADE.clear) {
        G.stats.mates++;
        return;
      }
    me.facing(_f);
    const from = _v.set(me.pos.x + _f.x * 0.3, me.pos.y + 1.55, me.pos.z + _f.y * 0.3);
    const v = planThrow(ctx.col, from, at, FRAG, NADE.slack, NADE.cook);
    if (!v) {
      G.stats.noArc++;
      this.fragT = now + NADE.retry;
      return;
    }
    if (!G.throw(from, v, me, NADE.cook)) return;
    this.nades--;
    G.teamLast[me.team] = now;
    G.stats.botThrows++;
    me.bark('frag', ctx);
  }

  /**
   * 92.0: the launcher (taken from a pickup: `rockets` carried). A rocket at a target in its sight
   * ROCKET_AI.min..max m off that stands by others of its side (`group` within `groupR` m) or still,
   * or at anyone else on an `any` roll a look; or at the wall a target it lost a moment ago hides behind, when that wall
   * breaks (a destructible piece in the line: the rocket opens it). Never where a teammate stands
   * within `clear` m of the impact, never closer than `min`; facing it (`cone`); the team's rockets
   * `teamGap` s apart, its own `reload` s.
   */
  private considerRocket(ctx: EnemyCtx, A: ArenaCtx, T: Combatant | null, tv: boolean, now: number) {
    const R = ctx.rockets;
    const me = this.self;
    if (!R || !T || !T.alive || now < this.rocketT || me.airborne || me.sliding) return;
    this.rocketT = now + ROCKET_AI.think;
    if (now - (R.teamLast[me.team] ?? -Infinity) < ROCKET_AI.teamGap) return;
    const eye = _v.set(me.pos.x, me.pos.y + 1.55, me.pos.z);
    let at: THREE.Vector3 | null = null;
    if (tv) {
      const d = Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z);
      if (d < ROCKET_AI.min || d > ROCKET_AI.max) return;
      let group = 0;
      for (const h of hostilesOf(ctx)) if (h !== T && h.alive && Math.hypot(h.pos.x - T.pos.x, h.pos.z - T.pos.z) < ROCKET_AI.groupR) group++;
      const still = Math.hypot(T.vel.x, T.vel.z) < 1.2;
      // A group, or one standing still: at once; anyone else in its sight, now and then.
      if (group < ROCKET_AI.group - 1 && !still && Math.random() > ROCKET_AI.any) return;
      // At its feet: the blast takes it whatever the aim's error.
      at = _rk.set(T.pos.x, T.pos.y + 0.4, T.pos.z);
    } else {
      const c = A.director.contacts.get(T.uid);
      if (!c || now - c.seenT > ROCKET_AI.hidden) return;
      const goal = _rk.set(c.pos.x, c.pos.y + 1.2, c.pos.z);
      const dir = _rd.subVectors(goal, eye);
      const len = dir.length();
      dir.divideScalar(len || 1);
      const hit = ctx.col.raycast(eye, dir, len, _rh);
      // A breakable wall between, the target close behind it: at the wall.
      if (!hit?.collider?.wreck || len - hit.dist > 6 || hit.dist < ROCKET_AI.min) return;
      at = _rk.copy(hit.point);
    }
    for (const f of ctx.friends ?? []) if (f.alive && f !== me && f.pos.distanceTo(at) < ROCKET_AI.clear) return;
    if (Math.hypot(at.x - me.pos.x, at.z - me.pos.z) < ROCKET_AI.min) return;
    me.facing(_f);
    const dx = at.x - me.pos.x, dz = at.z - me.pos.z, dl = Math.hypot(dx, dz) || 1;
    if ((_f.x * dx + _f.y * dz) / dl < Math.cos(ROCKET_AI.cone)) return;
    const from = eye.clone().add(_rd.set(_f.x * 0.5, 0, _f.y * 0.5));
    const dir = at.clone().sub(from).normalize();
    dir.x += (Math.random() - 0.5) * ROCKET_AI.spread;
    dir.y += (Math.random() - 0.5) * ROCKET_AI.spread;
    dir.z += (Math.random() - 0.5) * ROCKET_AI.spread;
    if (!R.fire(from, dir.normalize(), me)) return;
    this.rockets--;
    this.rocketT = now + ROCKET_AI.reload;
    R.teamLast[me.team] = now;
    R.stats.botFired++;
    me.carryLauncher?.(this.rockets > 0);
    me.bark('rocket', ctx);
  }

  /** 92.0: the cover it is behind (or making for) was blown away: it moves now. */
  onCoverLost(ctx: EnemyCtx) {
    if (this.cover.active) {
      this.cover.reset();
      this.urgent = true;
    }
    if (this.state === 'hold' || this.state === 'recover' || this.state === 'break') {
      this.goal = null;
      this.urgent = true;
      this.self.bark('blown', ctx);
    }
  }

  /** Lateral movement round the target (dir -1 also backs off), keeping to the range band. */
  private strafe(dt: number, ctx: EnemyCtx, T: Combatant, speed: number, desired: THREE.Vector3, away = 0) {
    const me = this.self;
    const dx = T.pos.x - me.pos.x, dz = T.pos.z - me.pos.z;
    const d = Math.hypot(dx, dz) || 1;
    const tx = dx / d, tz = dz / d;
    this.flipT -= dt;
    if (this.flipT <= 0) {
      this.flipT = rand(ARENA.flip[0], ARENA.flip[1]) * (ctx.arena?.tactical ? PORT_PACE.reverseAfter : 1);
      const left = me.open(ctx, -tz, tx, 1.5), right = me.open(ctx, tz, -tx, 1.5);
      const prev = this.strafeDir;
      this.strafeDir = left && right ? (Math.random() < 0.5 ? 1 : -1) : left ? 1 : right ? -1 : -this.strafeDir;
      if (this.strafeDir !== prev && !this.aiming && Math.random() < ARENA.flipJump) this.tryJump(ctx, false, ARENA.jumpV, 'flip');
    } else if (this.probeT <= 0 && !me.open(ctx, -tz * this.strafeDir, tx * this.strafeDir, 1)) {
      this.strafeDir = -this.strafeDir;
      this.flipT = rand(ARENA.flip[0], ARENA.flip[1]) * (ctx.arena?.tactical ? PORT_PACE.reverseAfter : 1);
    }
    const [lo, hi] = me.arm.band;
    // 12.0: a bold bot keeps a closer band, a careful one a longer one.
    const ag = this.persona.aggro;
    let radial = away ? -0.7 : me.kind === 'runner' ? 1 : d < lo / ag ? -0.6 : d > hi / ag ? 0.6 : Math.sin(ctx.time * 0.9 + this.seed) * 0.25;
    // 41.0: a target the team has enough on already (ARENA.sectors): it shoots from where it is, it
    // doesn't close in (the fight doesn't grow into a crowd).
    if (radial > 0 && !away && ctx.arena && ctx.arena.director.overCommitted(T.uid, me.uid, ctx.time, T.pos)) radial = 0;
    // 42.0: an anchor fights from where it stands (its post), never closing in.
    if (radial > 0 && !away && ARENA.roles.on && this.role === 'anchor') radial = 0;
    const k = away ? 1 : ARENA.strafe;
    desired.set((-tz * this.strafeDir * k + tx * radial) * speed, 0, (tx * this.strafeDir * k + tz * radial) * speed);
    // 32.0, spread: a teammate fighting beside it: strafe away from it and ease off it (ARENA.space).
    // 41.0: with the sectors too, its own fireteam allowed nearer (`sectors.mateR`).
    const S = ARENA.space;
    const SC = ARENA.sectors;
    if ((S.on || SC.on) && ctx.friends) {
      const ft = SC.on ? ctx.arena?.director.fireteamOf(me.uid) : null;
      let fx = 0, fz = 0, fd = S.engageR, fr = S.engageR;
      for (const f of ctx.friends) {
        if (f === me || !f.alive) continue;
        const ex = me.pos.x - f.pos.x, ez = me.pos.z - f.pos.z, e = Math.hypot(ex, ez);
        const r = ft?.includes(f.uid) ? SC.mateR : S.engageR;
        if (e < r && e < fd && e > 1e-3) {
          fr = r;
          fd = e;
          fx = ex / e;
          fz = ez / e;
        }
      }
      if (fd < fr) {
        // Which way along the strafe line is away from it; take that way at the next flip if it's open.
        const off = Math.sign(-tz * fx + tx * fz) || 1;
        if (this.strafeDir !== off && me.open(ctx, -tz * off, tx * off, 1.5)) this.strafeDir = off;
        const push = S.engagePush * (1 - fd / fr) * speed;
        desired.x += fx * push;
        desired.z += fz * push;
      }
    }
  }

  private gun(dt: number, ctx: EnemyCtx, A: ArenaCtx, T: Combatant | null, strafing: boolean) {
    const me = this.self;
    const arm = me.arm;
    if (this.reloadT > 0) {
      this.reloadT -= dt;
      if (this.reloadT <= 0) {
        this.ammo = arm.mag;
        this.burstLeft = arm.burst;
        this.urgent = true;
      }
      return;
    }
    if (this.ammo <= 0) {
      this.reloadT = arm.reload;
      this.urgent = true;
      return;
    }
    this.shotT -= dt;
    if (this.shotT > 0 || (!T && !this.breach.active)) return;
    // Within the fire cone of where it aims.
    const aim = this.aimPoint;
    const want = Math.atan2(aim.x - me.pos.x, aim.z - me.pos.z);
    const err = Math.abs(Math.atan2(Math.sin(want - me.yaw), Math.cos(want - me.yaw)));
    if (err > ARENA.fireCone) return;
    if (!T) {
      if (!this.breach.canFire(ctx, me, this.ammo)) return;
      const range = Math.hypot(aim.x - me.pos.x, aim.z - me.pos.z);
      const result = me.fireRound(ctx, aim, this.breach.spread, { aimed: false, range });
      if (result === 'fired') {
        this.breach.fired(ctx);
        this.spentRound(A, range);
      } else this.shotT = arm.burstGap;
      return;
    }
    // Aimed: nothing leaves the barrel until it has settled on the target; nothing beyond effective range.
    if (this.aiming && this.focusT < this.focusNeed) return;
    if (Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z) > this.reachOf(T, ctx.time)) return;
    // 42.0, the warning shot: a wolf opening up on the human from outside his view waits a moment,
    // and its first round goes wide (he hears it, and has his chance to turn).
    const now = ctx.time;
    if (this.warnFor !== T.uid) {
      this.warnFor = T.uid;
      const R = ARENA.roles;
      if (R.on && this.role === 'wolf' && T.isPlayer) {
        T.facing(_f);
        const dx = me.pos.x - T.pos.x, dz = me.pos.z - T.pos.z, d = Math.hypot(dx, dz) || 1;
        if ((_f.x * dx + _f.y * dz) / d < R.warnCos) {
          this.warnAt = now + rand(R.warn[0], R.warn[1]);
          this.warnMiss = true;
        }
      }
    }
    if (now < this.warnAt) return;
    if (this.warnMiss) {
      this.warnMiss = false;
      const dx = _aim.x - me.pos.x, dz = _aim.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
      const side = Math.random() < 0.5 ? 1 : -1, w = ARENA.roles.warnMiss;
      _miss.set(_aim.x + (-dz / d) * side * w, _aim.y + 0.4, _aim.z + (dx / d) * side * w);
      if (me.fireRound(ctx, _miss, 0, { aimed: false, range: d }) === 'fired') {
        if (this.breach.supporting) A.stats.portPairs.guardShots++;
        A.stats.warnShots++;
        A.stats.shots++;
        this.ammo--;
        this.shotT = arm.burstGap;
        this.reactPending = false;
      }
      return;
    }
    let bloom = this.bloom;
    if (this.state === 'push') bloom = Math.min(bloom, ARENA.pushBloomMax);
    // Fog: aim degrades with the contrast lost on the way (and nothing is fired past fog sight).
    // The scene's own fog density (9.0; 8.1 inferred it from sightRange, which the jungle scales).
    let fog = 0;
    // 46.0: the weather's (not the picture's), and none between two under a roof.
    const rho = ctx.sheltered?.(me.pos, T.pos) ? 0 : ctx.weatherFog ?? ctx.fog?.density ?? (ctx.sightRange !== undefined ? densityOfSightRange(ctx.sightRange) : 0);
    if (rho > 0) {
      const d = Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z);
      if (d > fogRange(rho, ARENA_SEE)) {
        A.stats.fogShots++;
        return;
      }
      fog = ARENA.fogSpread * (1 - contrastAt(rho, d));
    }
    // 34.0: and with what the ground fog leaves of it (Sensing's last check of this pair).
    const clarity = this.seen.get(T.uid)?.clarity ?? 1;
    fog = Math.max(fog, ARENA.fogSpread * (1 - clarity));
    // Aimed: pinpoint (no bloom; a walking strafe adds a touch). Hip: the 7.0 cone, wider by hipSpread.
    const range = Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z);
    // 50.0: returning fire past the gun's range, a little wider each 10 m (ARENA.longFire); on the human,
    // tighter as he is in form, wider as he struggles (ARENA.pressure).
    const long = range > arm.maxRange ? (ARENA.longFire.spread * (range - arm.maxRange)) / 10 : 0;
    const P = ARENA.pressure;
    const vsHuman = T.isPlayer && P.on ? pressureScale(P.spread) : 1;
    const spread = vsHuman * (this.aiming
      ? ARENA.ads.spread + this.jitter + fog + long + (strafing ? ARENA.strafeSpread * 0.3 : 0)
      : ARENA.spread + arm.hipSpread + bloom + this.jitter + fog + long + (strafing ? ARENA.strafeSpread : 0) + (me.airborne ? ARENA.airSpread : 0) + (me.sliding ? ARENA.slide.spread : 0));
    const r = me.fireRound(ctx, _aim, spread, { aimed: this.aiming, range });
    if (r === 'friend') {
      this.shotT = Math.min(ARENA.burstGap, arm.burstGap);
      return;
    }
    if (r !== 'fired') return;
    if (this.breach.supporting) A.stats.portPairs.guardShots++;
    this.spentRound(A, range);
    if (this.reactPending && T) {
      // From the moment it both saw this target and had it picked, to the first round at it.
      const s = this.seen.get(T.uid);
      if (s) A.stats.reactions.push(ctx.time - Math.max(s.since, this.switchT));
      this.reactPending = false;
    }
  }

  private spentRound(A: ArenaCtx, range: number) {
    const arm = this.self.arm;
    A.stats.shots++;
    if (this.aiming) {
      A.stats.aimedShots++;
      A.stats.aimedRange.push(range);
    } else {
      A.stats.hipShots++;
      A.stats.hipRange.push(range);
    }
    this.ammo--;
    // Aimed: short controlled bursts with a longer rest; hip: the long 7.0 bursts.
    if (--this.burstLeft > 0) this.shotT = arm.burstGap;
    else {
      this.burstLeft = this.aiming && arm.aim ? arm.aim.burst : arm.burst;
      this.shotT = this.aiming && arm.aim ? arm.aim.burstRest : arm.burstRest;
      if (A.tactical) this.shotT += PORT_PACE.burstPause;
    }
  }

  /**
   * 11.0: hip or aimed, by range. Only a gunner engaging what it can see aims; anything else (a push,
   * a break, the air, a reload, a swing) is hip. Entering an aimed shot sets how long it must focus
   * (further = longer); a burst in progress is cut to the aimed burst length.
   */
  private updateAim(dt: number, now: number, T: Combatant | null, tv: boolean, gunner: boolean) {
    const a = ARENA.ads;
    const me = this.self;
    // Engaging, or a hunt or advance that just caught sight of it (the state follows at the next
    // decide, a frame or few later); never in a push, a break, the air, a reload or a swing.
    const st = this.state;
    const can = gunner && T !== null && (st === 'engage' || st === 'hunt' || st === 'advance' || st === 'patrol' || st === 'hold' || st === 'flank') && !this.reloading && !me.airborne && !me.sliding && !this.swing;
    if (can && tv) {
      this.lostT = 0;
      const d = Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z);
      const far = wantsAim(d, this.aiming, me.arm, this.reachOf(T, now));
      if (far && !this.aiming) {
        this.aiming = true;
        // Back on the same face after a moment's break: the focus it had stands.
        if (this.droppedOn !== T || now - this.droppedAt > a.keep) this.focusT = 0;
        this.focusNeed = focusFor(d, me.arm) * this.persona.patience;
        this.burstLeft = Math.min(this.burstLeft, me.arm.aim?.burst ?? a.burst);
      } else if (!far && this.aiming) this.lower(now);
    } else if (can && this.aiming && st === 'engage') {
      // It holds the angle a moment after the target ducks out of view (not while it runs a hunt).
      this.lostT += dt;
      if (this.lostT > a.hold) this.lower(now);
    } else if (this.aiming) this.lower(now);
    if (this.aiming && tv) this.focusT += dt;
    me.isAiming = this.aiming;
  }

  private lower(now: number) {
    this.aiming = false;
    this.droppedAt = now;
    this.droppedOn = this.target;
  }

  /** The runner's swing: windup, strike (lands if still in reach), recover. */
  private melee(dt: number, ctx: EnemyCtx, desired: THREE.Vector3) {
    const me = this.self;
    const T = this.target;
    const M = ARENA.melee;
    this.swingT += dt;
    if (T) me.face(T.pos, dt, 16);
    if (this.swing === 'windup') {
      if (T) desired.set(T.pos.x - me.pos.x, 0, T.pos.z - me.pos.z).setLength(2);
      if (this.swingT > M.windup) {
        this.swing = 'strike';
        this.swingT = 0;
        me.tac.action = 'strike';
        me.tac.actionT = 0;
        if (T && T.alive && Math.hypot(T.pos.x - me.pos.x, T.pos.z - me.pos.z) < M.land && Math.abs(T.pos.y - me.pos.y) < 1.2) me.strike(ctx, T);
      }
    } else if (this.swing === 'strike') {
      if (this.swingT > M.strike) {
        this.swing = 'recover';
        this.swingT = 0;
        me.tac.action = 'recover';
        me.tac.actionT = 0;
      }
    } else if (this.swingT > M.recover) {
      this.swing = null;
      me.tac.action = this.state;
      this.urgent = true;
    }
  }
}

/**
 * 29.0: a team on its last stand holds cover together, unless it is on the sudden-death clock with
 * lastStand.pressAt s or less left: then it presses (as a group: it still never flanks alone).
 */
export function holding(dir: { lastStand: boolean; sudden: number | null }) {
  return ARENA.lastStand.on && dir.lastStand && (dir.sudden === null || dir.sudden > ARENA.lastStand.pressAt);
}
