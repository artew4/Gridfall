import { Vector3 } from 'three';
import { exitDist, PIERCE, pierceOf } from '../../world/Collision';
import type { Destruction } from '../../world/Destruction';
import type { EnemyCtx } from '../Enemy';
import type { ArenaContact } from './ArenaDirector';
import type { ArenaBody } from './DeathmatchAI';
import { GUARD_SPREAD, PortPair, throughDoor } from './PortPair';

type Sheet = Destruction['pieces'][number];
interface Panel {
  w: Sheet;
  centre: Vector3;
  reservedUntil: number;
}
export interface Passage {
  panel: Panel;
  side: number;
  near: Vector3;
  exit: Vector3;
  look: number;
  needsPair: boolean;
}

const eye = new Vector3(), line = new Vector3();
const standOff = 2.15;

/** One team, one life of the map. The actual collision fragments stay owned by Destruction. */
export class PortPanels {
  private readonly panels: Panel[];
  private nextCut = 0;

  constructor(walls: Destruction) {
    this.panels = walls.pieces
      .filter(w => w.kind === 'cardboard' && w.va === 'y' && w.nu === 4)
      .map(w => ({ w, centre: w.min.clone().lerp(w.max, 0.5).setY(w.min.y), reservedUntil: 0 }));
  }

  /** Is a divider across the direction of travel? A guard walking parallel to a wall leaves it alone. */
  shortcut(ctx: EnemyCtx, from: Vector3, goal: Vector3, enlist?: (task: Passage) => boolean): Passage | null {
    if (ctx.time < this.nextCut) return null;
    // Old Port often assigns a distant point upstairs or in the dry dock. A pair may
    // clear the current floor on its way there, never cut across the actual change of level.
    const levelChange = Math.abs(goal.y - from.y) > 1.4;
    if (levelChange && !(enlist && ctx.arena?.oldPort)) return null;
    const length = Math.hypot(goal.x - from.x, goal.z - from.z);
    const sched = ctx.arena!.sched;
    if (length < 2.5 || !sched.canAfford(4)) return null;
    const choices: { panel: Panel; cost: number; needsPair: boolean }[] = [];
    for (const panel of this.panels) {
      const { w, centre: p, reservedUntil } = panel;
      if (!w.cols.length || ctx.time < reservedUntil || Math.abs(p.y - from.y) > 0.35) continue;
      const run = goal[w.t] - from[w.t], d = p[w.t] - from[w.t];
      if (Math.abs(run) < 0.55 * length || Math.abs(d) < 1.2 || Math.abs(d) > (enlist ? 14 : 7)) continue;
      const progress = d / run;
      if (progress <= 0 || progress >= 1 || Math.abs(run - d) < 0.9) continue;
      if (levelChange && (progress > 0.55 || Math.abs(run - d) < 14)) continue;
      const side = p[w.ua] - from[w.ua];
      const offset = Math.abs(side - (goal[w.ua] - from[w.ua]) * progress);
      // When two gunners are moving together, plan one bay earlier while still on the same lane.
      const needsPair = levelChange || Math.abs(d) > 7 || offset > 0.85;
      if ((needsPair && (!enlist || offset > 4.5)) || Math.abs(side) > 0.9 * Math.abs(d) + 0.4) continue;
      const cost = Math.abs(d) + 2 * offset + Math.abs(side) * 0.5;
      choices.push({ panel, cost, needsPair });
    }
    // A cabinet can block one end. Try one neighbouring line before giving up on teamwork.
    choices.sort((a, b) => a.cost - b.cost);
    let task: Passage | null = null;
    for (let i = 0; i < Math.min(choices.length, enlist ? 2 : 1) && sched.canAfford(4); i++) {
      const { panel, needsPair } = choices[i];
      const p = this.approach(ctx, panel, from, goal, needsPair);
      if (!p) continue;
      if (enlist?.(p)) { task = p; break; }
      if (!needsPair && !task) task = p;
    }
    if (!task) return null;
    // One shooter per local run. A dead/interrupted shooter's reservation expires by itself.
    for (const panel of this.panels) {
      if (panel.centre.distanceToSquared(task.panel.centre) < 3.8 ** 2) panel.reservedUntil = ctx.time + 9;
    }
    this.nextCut = ctx.time + 2.5;
    return task;
  }

  private approach(ctx: EnemyCtx, best: Panel, from: Vector3, goal: Vector3, needsPair: boolean): Passage | null {
    const { w, centre } = best;
    const side = Math.sign(from[w.t] - centre[w.t]);
    const near = centre.clone(), exit = centre.clone();
    near[w.t] += side * standOff;
    exit[w.t] -= side * 0.95;
    if (ctx.avoid?.(exit) || ctx.col.blocked(near, 0.48) || ctx.col.blocked(exit, 0.48)) return null;
    // The approach is walked directly. Never skip a corner, step through a crate or walk off a pier.
    const a = eye.copy(from).setY(from.y + 1), b = line.copy(near).setY(near.y + 1);
    ctx.arena!.sched.spend(4);
    if (!ctx.nav.clear(a, b) || !ctx.nav.walkable(a, b)) return null;
    // Test the whole lane, not just its endpoints. Leave room beyond the threshold for the
    // next body if possible, but never step over a drop to do so.
    for (const d of [1.6, 1.1, 0.65, -0.65, -0.95, -1.3, -1.65, -2]) {
      const p = line.copy(centre);
      p[w.t] += side * d;
      const ground = ctx.col.groundHeightAt(p.x, p.z, 0.3, p.y, 0.4);
      if (ctx.avoid?.(p) || Math.abs(ground - p.y) > 0.25 || ctx.col.blocked(p, 0.45)) {
        if (d >= -0.95) return null;
        break;
      }
      if (d < -0.95) exit.copy(p);
    }
    const look = Math.sign(goal[w.ua] - centre[w.ua]) || side;
    return { panel: best, side, near, exit, look, needsPair };
  }
}

/** First obstruction must be thin paper. Reject e.g. a steel container behind the screen. */
function throughPaper(ctx: EnemyCtx, me: ArenaBody, aim: Vector3, sheet?: Sheet) {
  const sched = ctx.arena!.sched;
  const cost = sheet ? 1 : 2;
  if (!sched.canAfford(cost)) return false;
  sched.spend(cost);
  eye.copy(me.pos).setY(me.pos.y + me.chestY);
  line.subVectors(aim, eye);
  const range = line.length();
  const hit = ctx.col.raycast(eye, line.normalize(), range + (sheet ? 0.07 : 0));
  if (hit?.surface !== 'cardboard' || !hit.collider) return false;
  if (sheet) return sheet.cols.includes(hit.collider);
  if (!pierceOf(hit.collider)) return false;
  const depth = exitDist(hit.collider, hit.point, line);
  if (depth > PIERCE.maxThrough || hit.dist + depth >= range) return false;
  eye.copy(hit.point).addScaledVector(line, depth + 0.01);
  return ctx.col.lineOfSight(eye, aim);
}

function walk(me: ArenaBody, p: Vector3, speed: number, desired: Vector3) {
  desired.subVectors(p, me.pos).setY(0);
  desired.setLength(Math.min(speed, desired.length() * 5));
}

/** Short tasks layered over the director's route. No edits to geometry, damage, path links or ammo. */
export class PortBreach {
  readonly aim = new Vector3();
  private task: Passage | null = null;
  private pair: PortPair | null = null;
  private recruitUntil = 0;
  private phase: 'cut' | 'cross' | 'check' = 'cut';
  private until = 0;
  private ready = 0;
  private nextBurst = 0;
  private nextCut = 0;
  private rounds = 0;
  private contact = -1;
  private lastShot = -Infinity;
  private pressureAtStart = -Infinity;

  get active() { return !!this.task || this.contact >= 0 || !!this.pair; }
  get supporting() { return !!this.pair && !this.task; }
  // Sensing runs before movement. A new sightline on the frame the panel falls must not
  // cancel the entry before update() can check the actual opening.
  get canEngage() { return !!this.pair && (!this.task || (this.rounds > 0 && !this.task.panel.w.cols.length)); }

  reset() {
    if (this.pair) this.pair.live = false;
    this.pair = null;
    this.task = null;
    this.contact = -1;
  }

  private enlist(ctx: EnemyCtx, lead: ArenaBody, task: Passage, mates: { body: ArenaBody; breach: PortBreach }[]) {
    const near = task.near;
    mates.sort((a, b) => a.body.pos.distanceToSquared(near) - b.body.pos.distanceToSquared(near));
    for (const { body, breach } of mates) {
      if (breach.active || !body.alive || body === lead || body.team !== lead.team || body.kind !== 'gunner') continue;
      const plan = PortPair.plan(ctx, lead, body, task);
      if (!plan) continue;
      this.pair = breach.pair = plan;
      this.recruitUntil = 0;
      this.until = ctx.time + 7.5;
      breach.pressureAtStart = body.pressureT;
      breach.until = ctx.time + 12;
      ctx.arena!.stats.portPairs.formed++;
      return true;
    }
    return false;
  }

  /** The board contains snapshots from sight and reports. Never read a hidden body's current position. */
  decide(ctx: EnemyCtx, me: ArenaBody, goal: Vector3 | null, c: ArenaContact | null, ammo: number,
    volunteers?: () => { body: ArenaBody; breach: PortBreach }[]) {
    const now = ctx.time;
    if (!ctx.arena?.tactical) return this.reset();
    if (this.task && !goal) return this.reset();
    if (me.airborne || me.sliding || me.arm.pellets > 1 || ammo <= 0) return;
    if (this.active) {
      // Another gunner might still be finishing a burst on the same report. Give it a moment
      // to join while approaching, never reseat a guard that pulled out under pressure.
      if (this.task && !this.pair && !this.rounds && now < this.recruitUntil && volunteers)
        this.enlist(ctx, me, this.task, volunteers());
      return;
    }
    this.pressureAtStart = me.pressureT;
    if (c && now >= this.nextBurst && now - c.t < 0.95 && c.src !== 'callout') {
      // Lead the last *observed* motion briefly, even if the contact has since changed direction.
      const lead = Math.min(0.28, 0.12 + now - c.t, 1.25 / Math.max(1, c.vel.length()));
      this.aim.copy(c.pos).addScaledVector(c.vel, lead).setY(c.pos.y + 1.12);
      if (this.aim.distanceToSquared(me.pos) < Math.min(30, me.arm.maxRange) ** 2 && throughPaper(ctx, me, this.aim)) {
        this.contact = c.who.uid;
        this.rounds = 0;
        this.ready = now + 0.14;
        this.until = Math.min(now + 1.1, c.t + 1.4);
        this.nextBurst = now + 2.4;
        return;
      }
    }
    if (!goal || now < this.nextCut || now - me.pressureT < 1.25 || me.hpFrac < 0.48 || ammo < 9) return;
    const mates = volunteers?.();
    const task = ctx.arena!.panels?.shortcut(ctx, me.pos, goal,
      mates?.length ? p => this.enlist(ctx, me, p, mates) : undefined);
    if (!task) return;
    this.task = task;
    this.phase = 'cut';
    this.rounds = 0;
    this.lastShot = -Infinity;
    this.ready = now + 0.28;
    this.recruitUntil = this.pair ? 0 : now + 0.8;
    this.until = now + (this.pair ? 7.5 : 5.2);
    this.nextCut = now + 13;
    ctx.arena!.stats.portWalls.attempts++;
  }

  /** Run before moving. Seeing a hostile, taking a hit or losing the report cancels the detour. */
  update(ctx: EnemyCtx, me: ArenaBody, targetId: number) {
    const now = ctx.time;
    if (!ctx.arena?.tactical || now >= this.until || me.sliding || me.airborne || me.pressureT > this.pressureAtStart) return this.reset();
    if (this.contact >= 0 && targetId !== this.contact) return this.reset();
    if (!this.task) {
      if (this.pair && !this.pair.updateGuard(ctx, this.aim)) this.reset();
      return;
    }
    if (this.pair && (!this.pair.live || !this.pair.guard.alive ||
      (!this.pair.opened && !this.pair.ready && (now >= this.pair.waitUntil || !this.task.panel.w.cols.length)))) {
      this.pair.live = false;
      this.pair = null;
      if (this.phase === 'check' || (this.task.needsPair && !this.rounds)) return this.reset();
    }
    const { panel: { w, centre }, exit, near, side } = this.task;
    const stats = ctx.arena!.stats.portWalls;
    if (!w.cols.length && this.phase === 'cut') {
      if (now - this.lastShot < 0.35) stats.opened++;
      // Only the aligned walk from the firing spot was checked. If somebody else tears it down
      // while we are still approaching, let the navigator take over instead of cutting the corner.
      if (!this.rounds || me.pos.distanceToSquared(near) > 0.35 ** 2 ||
        ctx.col.blocked(centre, me.radius) || ctx.col.blocked(exit, me.radius)) return this.reset();
      this.phase = 'cross';
      this.pair?.onOpen();
      this.until = now + 3;
    }
    if (this.phase !== 'cut') {
      if (this.phase === 'cross' && throughDoor(me, this.task)) {
        stats.crossed++;
        this.phase = 'check';
        this.pair?.leadThrough(ctx);
        this.until = now + (this.pair ? 3.3 : 0.82);
      }
      this.aim.copy(exit).setY(exit.y + 1.25);
      this.aim[w.t] -= side * 2;
      if (this.phase === 'check') this.aim[w.ua] += this.task.look * 1.35;
      return;
    }
    if (this.rounds >= 13) return this.reset();
    if (me.pos.distanceToSquared(near) > 0.23 ** 2) this.ready = now + 0.16;
    // Work along the supporting row. Re-evaluate the live cells as each real round arrives.
    for (const cell of [1, 2, 0, 3]) {
      if (w.alive && !w.alive[cell]) continue;
      this.aim.copy(centre).setY(w.min.y + w.cv / 2);
      this.aim[w.ua] = w.min[w.ua] + w.cu * (cell + 0.5);
      this.aim[w.t] = side > 0 ? w.max[w.t] : w.min[w.t];
      return;
    }
    this.reset();
  }

  move(me: ArenaBody, run: number, desired: Vector3) {
    if (this.pair && !this.task) return this.pair.moveGuard(run, desired);
    if (!this.task) return 0.45;
    const { exit, near } = this.task;
    if (this.phase !== 'cut') walk(me, exit, run, desired);
    else if (me.pos.distanceToSquared(near) > 0.09 ** 2) walk(me, near, run, desired);
    return this.phase === 'cut' && me.pos.distanceToSquared(near) < 0.55 ** 2 ? 0.8 : 0;
  }

  canFire(ctx: EnemyCtx, me: ArenaBody, ammo = 0) {
    if (this.pair && !this.task) return this.pair.canSuppress(ctx, ammo);
    if (!this.active || (this.task && this.phase !== 'cut') || ctx.time < this.ready) return false;
    if (this.pair && !this.pair.ready) return false;
    if (throughPaper(ctx, me, this.aim, this.task?.panel.w)) return true;
    this.ready = ctx.time + 0.1;
    return false;
  }

  get spread() { return this.supporting ? GUARD_SPREAD : this.task ? 0.016 : 0.035; }

  /** Only accepted shots count. Every round still goes through the normal gun and projectile pipeline. */
  fired(ctx: EnemyCtx) {
    if (this.pair && !this.task) return this.pair.guardFired(ctx);
    const stats = ctx.arena!.stats.portWalls;
    this.rounds++;
    this.lastShot = ctx.time;
    if (this.task) {
      stats.breachShots++;
      if (this.rounds === 1) this.pair?.startCut(ctx.time);
    } else {
      if (this.rounds === 1) stats.bursts++;
      stats.suppressionShots++;
      if (this.rounds === 3) this.reset();
    }
  }
}
