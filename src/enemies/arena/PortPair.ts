import { Vector3 } from 'three';
import { segmentDistance } from '../../combat/Team';
import type { EnemyCtx } from '../Enemy';
import type { ArenaBody } from './DeathmatchAI';
import type { Passage } from './PortBreach';

const sample = new Vector3(), eye = new Vector3(), direction = new Vector3(), chest = new Vector3();
const burstLimit = { shotgun: 1, pistol: 2, ar: 3, smg: 4 };
export const GUARD_SPREAD = 0.035;

/** Check a short, level sidestep or approach with the same body radius as movement. */
function fits(ctx: EnemyCtx, me: ArenaBody, from: Vector3, to: Vector3) {
  const steps = Math.max(1, Math.ceil(from.distanceTo(to) / 0.35));
  for (let i = 1; i <= steps; i++) {
    sample.lerpVectors(from, to, i / steps);
    if (ctx.avoid?.(sample) || Math.abs(ctx.col.groundHeightAt(sample.x, sample.z, 0.25, sample.y) - sample.y) > 0.3 ||
      ctx.col.resolveCircle(sample, me.radius, 1.8)) return false;
  }
  return true;
}

export function throughDoor(me: ArenaBody, { panel: { w, centre }, side }: Passage) {
  return (me.pos[w.t] - centre[w.t]) * side < -0.55 &&
    Math.abs(me.pos[w.ua] - centre[w.ua]) < 0.6 && Math.abs(me.pos.y - centre.y) < 0.4;
}

/** Shared by exactly two lives. No tasks survive a respawn or keep a slot on the team board. */
export class PortPair {
  live = true;
  private covered = false;
  opened = false;
  private fireAt = Infinity;
  private cutShots = 0;
  private entryShots = 0;
  private readonly watch = new Vector3();
  private crossedAt = Infinity;
  private aligned = false;
  private settledAt = Infinity;
  private doneAt = Infinity;
  private readonly follow: Vector3;

  private constructor(
    private readonly lead: ArenaBody, readonly guard: ArenaBody, private readonly task: Passage,
    private readonly post: Vector3, private readonly flank: Vector3, readonly waitUntil: number,
  ) {
    const { panel: { centre, w }, side } = task;
    this.follow = centre.clone();
    this.follow[w.t] -= 0.85 * side;
  }

  static plan(ctx: EnemyCtx, lead: ArenaBody, guard: ArenaBody, task: Passage) {
    const { near, exit, panel: { w, centre }, side } = task;
    // Need room on the far side for two bodies, and a clear side of the rifle to stand on.
    if (exit.distanceToSquared(centre) < 1.9 ** 2 || (guard.pos[w.t] - centre[w.t]) * side < 0.55 ||
      Math.abs(guard.pos.y - near.y) > 0.35 || guard.pos.distanceToSquared(near) > 15 ** 2) return null;
    const preferred = Math.sign(guard.pos[w.ua] - centre[w.ua]) || -task.look;
    for (const sign of [preferred, -preferred]) {
      const post = near.clone();
      post[w.ua] += 1.65 * sign;
      post[w.t] += 0.32 * side;
      if (!fits(ctx, guard, near, post) || !fits(ctx, guard, guard.pos, post)) continue;
      if (ctx.friends?.some(f => f !== guard && f !== lead && f.alive && f.pos.distanceToSquared(post) < 1)) continue;
      // Check the view out of the bay, then along the wall. Don't cover the back of a cabinet.
      const sched = ctx.arena!.sched;
      eye.copy(post).y += 1.25;
      for (const forward of [1, 0]) {
        if (!sched.canAfford(1)) return null;
        sched.spend(1);
        direction.set(0, 0, 0);
        direction[w.ua] = sign;
        direction[w.t] = -side * forward;
        direction.normalize();
        if (ctx.col.raycast(eye, direction, 2.4)) continue;
        const flank = eye.clone().addScaledVector(direction, 11);
        return new PortPair(lead, guard, task, post, flank, ctx.time + Math.min(5.2, 0.9 + guard.pos.distanceTo(post) / 2.7));
      }
    }
    return null;
  }

  get ready() {
    return this.covered && this.guard.pos.distanceToSquared(this.post) < 0.55 ** 2 &&
      this.guard.alive && !this.guard.reloading && !this.guard.sliding && !this.guard.airborne;
  }

  startCut(now: number) {
    this.fireAt = now + 0.09;
  }

  /** End the first burst. Save the second until the lead actually moves into the doorway. */
  onOpen() {
    this.opened = true;
    this.fireAt = Infinity;
  }

  /** Only report positions on our side of the doorway are useful here. Keep the point fixed
   * for a burst. When nobody has seen or heard anything, cover the open lane checked at plan time. */
  private watchFlank(ctx: EnemyCtx, aim: Vector3) {
    const { panel: { w, centre }, side } = this.task;
    const count = this.opened ? this.entryShots : this.cutShots;
    if (!count) {
      this.watch.copy(this.flank);
      let nearest = Math.min(20, this.guard.arm.maxRange) ** 2;
      const sign = Math.sign(this.post[w.ua] - centre[w.ua]);
      for (const c of ctx.arena!.director.contacts.values()) {
        const d = c.pos.distanceToSquared(this.post);
        if (ctx.time - c.t > 0.85 || c.src === 'callout' || d >= nearest || d < 2.5 ** 2 ||
          (c.pos[w.ua] - centre[w.ua]) * sign < 1.4 || (c.pos[w.t] - this.post[w.t]) * side > 0.5) continue;
        nearest = d;
        this.watch.copy(c.pos).y += 1.15;
      }
    }
    aim.copy(this.watch);
  }

  /** The gun still owns reaction time, the fire cone, magazine, burst gap and muzzle check. */
  canSuppress(ctx: EnemyCtx, ammo: number) {
    const me = this.guard, { w } = this.task.panel;
    const elapsed = ctx.time - this.fireAt, clear = w.cols.length === 0;
    if (!ctx.arena?.tactical || !this.live || !this.ready || !this.lead.alive || this.crossedAt !== Infinity ||
      elapsed < 0 || elapsed > 0.9 || this.opened !== clear || throughDoor(this.lead, this.task)) return false;
    // Keep a round in reserve and, while cutting, at least one more for the entry.
    if (ammo <= (this.opened ? 1 : 2) || (this.opened ? this.entryShots : this.cutShots) >= burstLimit[me.arm.id]) return false;
    const sched = ctx.arena.sched;
    if (!sched.canAfford(1)) return false;
    eye.copy(me.pos).y += me.chestY;
    direction.subVectors(this.watch, eye).normalize();
    sched.spend(1);
    const hit = ctx.col.raycast(eye, direction, me.arm.maxRange);
    if (hit && (hit.dist < 2.2 || (hit.collider && w.cols.includes(hit.collider)))) return false;
    // A round continues past its aim point. Check the lane for teammates before each pull.
    const end = sample.copy(eye).addScaledVector(direction, me.arm.maxRange);
    for (const f of ctx.friends ?? []) {
      if (f === me || !f.alive) continue;
      chest.copy(f.pos).y += f.chestY;
      const { d, t } = segmentDistance(eye, end, chest);
      if (t > 0 && d < 0.85 + t * me.arm.maxRange * (GUARD_SPREAD + me.arm.pelletSpread)) return false;
    }
    return true;
  }

  guardFired(ctx: EnemyCtx) {
    const stats = ctx.arena!.stats.portPairs;
    stats.guardShots++;
    if (this.opened) {
      if (!this.entryShots && this.cutShots) stats.both++;
      this.entryShots++;
      stats.entryShots++;
    } else {
      this.cutShots++;
      stats.cutShots++;
    }
  }

  /** Clear the doorway to opposite sides, only after each body really passed the jamb. */
  leadThrough(ctx: EnemyCtx) {
    this.crossedAt = ctx.time;
    const { exit, look, panel: { w } } = this.task;
    const corner = exit.clone();
    corner[w.ua] += look * 1.35;
    if (fits(ctx, this.lead, this.lead.pos, corner)) exit.copy(corner);
  }

  /** The guard owns its gun. It looks down the exposed side, or towards a fresh team report.
   * The brain's normal sight, reaction, turn and friendly-fire tests win over this fallback. */
  updateGuard(ctx: EnemyCtx, aim: Vector3) {
    const { near, panel: { centre, w }, side, look } = this.task;
    const now = ctx.time, me = this.guard;
    if (!this.live || !this.lead.alive || now >= this.doneAt || (this.doneAt === Infinity && now > this.crossedAt + 2.4) ||
      Math.abs(me.pos.y - centre.y) > 0.4) return false;
    if (this.opened && (w.cols.length || ctx.col.blocked(centre, me.radius))) return false;
    if (this.crossedAt === Infinity) {
      if (me.pos.distanceToSquared(this.post) < 0.4 ** 2) {
        this.settledAt = Math.min(now, this.settledAt);
        if (!this.covered && now >= this.settledAt + 0.12) {
          this.covered = true;
          ctx.arena!.stats.portPairs.covering++;
        }
      } else this.settledAt = Infinity;
      if (this.opened && this.fireAt === Infinity && (this.lead.pos[w.t] - centre[w.t]) * side <= 1.15) {
        this.fireAt = now;
      }
      this.watchFlank(ctx, aim);
    } else {
      // Line up first. Cutting diagonally from the guard post hits the intact sheet next door.
      if (!this.aligned && me.pos.distanceToSquared(near) < 0.16 ** 2) this.aligned = true;
      if (this.aligned && this.doneAt === Infinity && throughDoor(me, this.task)) {
        if ((this.lead.pos[w.t] - centre[w.t]) * side >= -0.55 || this.lead.pos.distanceToSquared(centre) > 3.2 ** 2) return false;
        const corner = this.follow.clone();
        corner[w.ua] -= look * 1.25;
        corner[w.t] -= side * 0.65;
        if (fits(ctx, me, me.pos, corner)) this.follow.copy(corner);
        this.doneAt = now + 0.85;
        ctx.arena!.stats.portPairs.through++;
        if (this.cutShots && this.entryShots) ctx.arena!.stats.portPairs.bothThrough++;
      }
      aim.copy(centre).y += 1.3;
      aim[w.t] -= side * 4;
      aim[w.ua] -= look * 2.5;
    }
    return true;
  }

  moveGuard(run: number, desired: Vector3) {
    const { near, panel: { w }, side } = this.task;
    const clearance = (near[w.t] - this.lead.pos[w.t]) * side;
    const stack = this.crossedAt !== Infinity && clearance > 0.75;
    const goal = !stack ? this.post : this.aligned && clearance > 1.35 ? this.follow : near;
    desired.subVectors(goal, this.guard.pos).y = 0;
    desired.multiplyScalar(Math.min(5, run / Math.max(0.01, desired.length())));
    return stack ? 0 : desired.lengthSq() < 0.1 ? 0.4 : 0;
  }
}
