import { Vector3 } from 'three';
import type { Combatant } from '../../combat/Team';
import { pierceOf, type Collider, type RayHit } from '../../world/Collision';
import type { EnemyCtx } from '../Enemy';
import { COVER } from '../tactics/Cover';
import type { ArenaBody } from './DeathmatchAI';

const from = new Vector3(), to = new Vector3(), direction = new Vector3();
const hit: RayHit = { dist: 0, point: new Vector3(), normal: new Vector3(), surface: 'concrete' };
const samples = [COVER.crouchChest, COVER.crouchHead];
const claims = new WeakMap<Combatant, PortCover>();
const axes = [['x', 'z'], ['z', 'x']] as const;
const RADIUS = 5;
const QUAY_RADIUS = 7;
const SHELTER_RADIUS = 4;
const OFFSET = 0.65;

function stopsRounds(c: Collider) {
  return c.solid && c.ray && c.surface !== 'cardboard' && c.surface !== 'glass' && pierceOf(c) === 0;
}

/**
 * Trace out from the hiding place, so a wall across the street cannot pass for
 * the crate beside the shooter. Both rays must stop on local, bulletproof solids.
 * The last hit also supplies the face along which this bot can step out.
 */
function coverFace(ctx: EnemyCtx, spot: Vector3, threat: Vector3) {
  const sched = ctx.arena?.sched;
  if (!sched?.canAfford(2)) return null;
  to.copy(threat).y += COVER.threatEye;
  for (const height of samples) {
    from.copy(spot).y += height;
    direction.subVectors(to, from);
    sched.spend(1);
    const reach = Math.min(1.8, direction.length());
    const c = ctx.col.raycast(from, direction.normalize(), reach, hit)?.collider;
    if (!c || !stopsRounds(c)) return null;
  }
  return hit;
}

export function hardCover(ctx: EnemyCtx, spot: Vector3, threat: Vector3): boolean {
  return coverFace(ctx, spot, threat) !== null;
}

/**
 * The level limits generated spots. Fill gaps beside nearby box corners on
 * the face away from the contact. At a slant, move farther inside its shadow.
 * These go into the same short list and draw on the same ray budget.
 */
function candidates(ctx: EnemyCtx, self: Vector3, threat: Vector3, quay: boolean) {
  const radius = quay ? QUAY_RADIUS : RADIUS;
  const near = ctx.coverPoints.filter(p => Math.abs(p.y - self.y) < 0.28 && p.distanceToSquared(self) <= radius ** 2);
  const corners: Vector3[] = quay ? [] : near;
  const r = radius + OFFSET;
  for (const c of ctx.col.near(self.x - r, self.z - r, self.x + r, self.z + r)) {
    if (c.dynamic || c.min.y > self.y + 0.5 || c.max.y < self.y + 1 || !stopsRounds(c)) continue;
    // The dry dock stands are cylinders. Tuck directly behind the post, regardless
    // of which of its six map samples survived the level's cover-point limit.
    if (quay && c.kind === 'cyl' && c.r! >= 0.3) {
      from.set(c.cx! - threat.x, 0, c.cz! - threat.z).setLength(c.r! + OFFSET);
      from.set(c.cx! + from.x, self.y, c.cz! + from.z);
      if (from.distanceToSquared(self) <= radius ** 2) corners.push(from.clone());
    }
    if (c.kind !== 'box') continue;
    if (quay && c.max.y <= self.y + COVER.crouchHead && threat.y >= self.y) continue;
    for (const [axis, along] of axes) {
      const side = threat[axis] > c.max[axis] ? -1 : threat[axis] < c.min[axis] ? 1 : 0;
      if (!side) continue;
      const face = side < 0 ? c.min[axis] : c.max[axis];
      const at = face + side * OFFSET;
      const width = c.max[along] - c.min[along];
      if (width < 0.5 || Math.abs(at - self[axis]) > radius) continue;
      for (const sign of [-1, 1]) {
        const edge = sign < 0 ? c.min[along] : c.max[along];
        const slope = sign * (threat[along] - edge) / Math.abs(threat[axis] - face);
        const inset = Math.min(width * 0.5, 0.4 + OFFSET * Math.max(0, slope));
        const corner = edge - sign * inset;
        if ((at - self[axis]) ** 2 + (corner - self[along]) ** 2 > radius ** 2) continue;
        from[axis] = at;
        from[along] = corner;
        from.y = self.y;
        if (!corners.some(p => p.distanceToSquared(from) < 0.2 ** 2)) corners.push(from.clone());
      }
    }
  }
  const byDistance = (a: Vector3, b: Vector3) => a.distanceToSquared(self) - b.distanceToSquared(self);
  // Spend the first rays on the protected side. The nearest authored points
  // in the container yard often face the shooter or sit by a low barrier.
  near.sort(byDistance);
  return quay ? corners.sort(byDistance).concat(near) : near;
}

// A shot across a deep container must clear its far corner as well as the
// near one. Project the far corner back to the gunner's walking line.
function stepOut(c: Collider, p: Vector3, threat: Vector3, axis: 'x' | 'z', sign: number) {
  const edge = sign < 0 ? c.min[axis] : c.max[axis];
  const across = axis === 'x' ? 'z' : 'x';
  const far = p[across] < c.min[across] ? c.max[across] : c.min[across];
  const distance = Math.abs(far - p[across]);
  const remaining = Math.abs(threat[across] - p[across]) - distance;
  if (remaining <= 0) return edge + sign * OFFSET;
  const shift = sign * (edge - threat[axis]) * distance / remaining;
  return edge + sign * Math.max(OFFSET, shift + 0.4);
}

/** A short strafe has to fit a standing gunner all the way, including at a corner or a dock edge. */
function clearWalk(ctx: EnemyCtx, me: ArenaBody, a: Vector3, b: Vector3) {
  const bounds = ctx.bounds;
  if (bounds && (b.x < bounds.min.x || b.x > bounds.max.x || b.z < bounds.min.y || b.z > bounds.max.y)) return false;
  if (ctx.avoid?.(b)) return false;
  const steps = Math.max(1, Math.ceil(a.distanceTo(b) / 0.35));
  for (let i = 1; i <= steps; i++) {
    from.lerpVectors(a, b, i / steps);
    const floor = ctx.col.groundHeightAt(from.x, from.z, 0.2, from.y);
    if (Math.abs(floor - from.y) > 0.28 || ctx.col.resolveCircle(from, me.radius, 1.8)) return false;
  }
  return true;
}

// Keep the line low enough to clear the muzzle as well as standing eyes.
function shot(ctx: EnemyCtx, p: Vector3, threat: Vector3, chestY = COVER.threatChest) {
  ctx.arena!.sched.spend(1);
  from.copy(p).y += 1.4;
  to.copy(threat).y += chestY;
  return ctx.col.lineOfSight(from, to);
}

/**
 * One exchange at an angle. The arena brain owns the gun, sensing and priorities.
 * Only decide spends rays. Movement feeds the normal acceleration, pose and hitboxes.
 */
export class PortCover {
  readonly threat = new Vector3();
  private enemy = -1;
  private knownAt = -Infinity;
  private spot: Vector3 | null = null;
  private readonly peek = new Vector3();
  private viaPeek = false;
  private peeked = false;
  private phase: 'in' | 'hide' | 'out' | 'fire' | 'back' | 'rest' = 'in';
  private until = 0;
  private expires = 0;
  private checkAt = 0;
  private searchAt = 0;
  private previous: Vector3 | null = null;
  private avoidUntil = 0;
  private quay = false;
  private reach = 0;
  private shelterOnly = false;

  get active() {
    return this.spot !== null;
  }

  get hiding() {
    return this.active && this.phase !== 'in' && this.phase !== 'fire';
  }

  reset() {
    this.spot = null;
    this.shelterOnly = false;
    return false;
  }

  /** Reserve both ends of a sidestep, even while a teammate is still on the way. */
  private occupied(ctx: EnemyCtx, me: ArenaBody, p: Vector3) {
    for (const f of ctx.friends ?? []) {
      if (!f.alive || f === me) continue;
      if (p.distanceToSquared(f.pos) < 1.65 ** 2) return true;
      const other = claims.get(f);
      if (other?.spot && (p.distanceToSquared(other.spot) < 2 ** 2 || p.distanceToSquared(other.peek) < 1.65 ** 2)) return true;
    }
    return false;
  }

  private find(ctx: EnemyCtx, me: ArenaBody, needShelter: boolean, inRange: boolean) {
    const now = ctx.time;
    const sched = ctx.arena!.sched;
    if (now < this.searchAt || !sched.tryCoverSearch(3)) return false;
    this.searchAt = now + (this.quay ? 0.38 : 0.6);
    const budget = Math.min(sched.rayBudget, sched.rays + 10);
    let shelter: Vector3 | null = null;
    for (const p of candidates(ctx, me.pos, this.threat, this.quay)) {
      if (sched.rays + 3 > budget) break;
      if (now < this.avoidUntil && this.previous && p.distanceToSquared(this.previous) < 1.6 ** 2) continue;
      if (p.distanceToSquared(this.threat) < 5 ** 2 || this.occupied(ctx, me, p)) continue;
      const nearby = p.distanceToSquared(me.pos) <= SHELTER_RADIUS ** 2;
      if (shelter && !nearby) continue;
      const face = coverFace(ctx, p, this.threat);
      if (!face) continue;
      // Reload or wait out a burst even if neither end of this wall is open.
      // Keep looking for a firing position, but don't cross open ground for it.
      if (needShelter && !shelter && nearby && clearWalk(ctx, me, me.pos, p)) shelter = p;
      if (needShelter && !inRange) {
        if (shelter) break;
        continue;
      }
      const c = face.collider!;
      this.peek.copy(p);
      if (c.max.y >= p.y + 1.4 || !shot(ctx, p, this.threat)) {
        // A tall wall needs a real step past its end. Prefer the nearer corner.
        const axis = Math.abs(face.normal.x) > Math.abs(face.normal.z) ? 'z' : 'x';
        const side = p[axis] < (c.min[axis] + c.max[axis]) / 2 ? -1 : 1;
        let open = false;
        for (const sign of [side, -side]) {
          if (sched.rays >= budget) break;
          this.peek[axis] = this.quay && c.kind === 'box' ? stepOut(c, p, this.threat, axis, sign)
            : (sign < 0 ? c.min[axis] : c.max[axis]) + sign * OFFSET;
          if (Math.abs(this.peek[axis] - p[axis]) > 2 || this.occupied(ctx, me, this.peek)) continue;
          if (!clearWalk(ctx, me, p, this.peek) || !shot(ctx, this.peek, this.threat)) continue;
          open = true;
          break;
        }
        if (!open) continue;
      }
      // When the direct line cuts the corner, come in by the firing position.
      this.viaPeek = shelter !== p && !clearWalk(ctx, me, me.pos, p);
      if (this.viaPeek && (this.peek.equals(p) || me.pos.distanceTo(this.peek) + this.peek.distanceTo(p) > (this.quay ? QUAY_RADIUS : RADIUS)
        || !clearWalk(ctx, me, me.pos, this.peek) || !clearWalk(ctx, me, this.peek, p))) continue;
      return this.claim(me, p, now, false);
    }
    if (!shelter) return false;
    this.viaPeek = false;
    this.peek.copy(shelter);
    return this.claim(me, shelter, now, true);
  }

  private claim(me: ArenaBody, p: Vector3, now: number, shelterOnly: boolean) {
    this.spot = this.previous = p;
    this.shelterOnly = shelterOnly;
    this.peeked = false;
    this.avoidUntil = now + (this.quay ? 4 : 7);
    this.phase = 'in';
    this.until = now + (this.quay ? 2.9 : 2.45);
    this.expires = now + 5.5;
    this.checkAt = now + 0.3;
    claims.set(me, this);
    return true;
  }

  decide(ctx: EnemyCtx, me: ArenaBody, target: Combatant | null, visible: boolean, reloading: boolean, alertedAt = -Infinity, reach?: number): boolean {
    const { arena, time: now } = ctx;
    if (!arena?.tactical || me.kind !== 'gunner' || me.airborne || me.sliding || !target?.alive) return this.reset();
    this.quay = !!arena.oldPort;
    const switched = this.active && this.enemy !== target.uid;
    // Keep the gunner's effective return-fire range while it ducks out of sight.
    if (visible || !this.active) this.reach = this.quay && reach !== undefined ? reach : me.arm.maxRange;
    if (visible) {
      this.threat.copy(target.pos);
      this.knownAt = now;
      this.enemy = target.uid;
    } else {
      if (switched) return this.reset();
      const contact = arena.director.contacts.get(target.uid);
      // A fresh visual report can start the approach. At the quay a gunner
      // can also finish ducking behind a container it just lost sight around.
      if (!this.active) {
        if (!contact || contact.src !== 'sight' || contact.by < 0 || (!this.quay && contact.by === me.uid)
          || now - contact.seenT > (this.quay ? 0.65 : 0.35)) return false;
        this.threat.copy(contact.pos);
        this.knownAt = contact.seenT;
        this.enemy = target.uid;
      } else if (contact && contact.src !== 'gunfire' && contact.seenT > this.knownAt) {
        this.threat.copy(contact.pos);
        this.knownAt = contact.seenT;
      }
      if (now - this.knownAt > 2.7 && !reloading) return this.reset();
    }
    const range = Math.hypot(me.pos.x - this.threat.x, me.pos.z - this.threat.z);
    const underFire = now - Math.max(me.pressureT, alertedAt) < 0.24;
    const needShelter = this.quay && (reloading || underFire);
    const inRange = range <= this.reach + (this.active ? 2 : 0);
    if (range < 5 || (!reloading && !inRange && !needShelter && !this.shelterOnly)) return this.reset();
    const p = this.spot;
    if (!p) return this.find(ctx, me, needShelter, inRange);
    if (now >= this.expires || Math.abs(me.pos.y - p.y) > 0.4) return this.reset();
    const tucked = me.pos.distanceToSquared(p) < 0.22 ** 2 && me.crouch > 0.8;
    const settling = (this.phase === 'in' || this.phase === 'back') && tucked;
    if (settling || switched || now >= this.checkAt) {
      if (this.occupied(ctx, me, p)) return this.reset();
      // Another visible opponent at this angle can be fought from the same
      // corner. A flanker must immediately invalidate that choice.
      if (switched && !this.shelterOnly && (!arena.sched.canAfford(3) || !shot(ctx, this.peek, this.threat, target.chestY))) return this.reset();
      if (!arena.sched.canAfford(2)) return now < this.until || this.reset();
      if (!hardCover(ctx, tucked ? me.pos : p, this.threat)) return this.reset();
      this.checkAt = now + 0.3;
    }
    const stats = arena.stats.portCover;
    switch (this.phase) {
      case 'in':
      case 'back':
        if (!tucked) return now < this.until || this.reset();
        if (this.phase === 'in') {
          stats.taken++;
          this.phase = 'hide';
        } else {
          if (this.peeked) stats.returns++;
          this.phase = 'rest';
        }
        this.until = now + 0.18 + (me.uid % 4) * 0.045;
        break;
      case 'hide':
      case 'rest':
        if (reloading || underFire || now < this.until) break;
        if (this.shelterOnly || this.phase === 'rest' || this.occupied(ctx, me, this.peek) || !clearWalk(ctx, me, p, this.peek)) return this.reset();
        this.phase = 'out';
        this.until = now + 1.35;
        break;
      case 'out':
      case 'fire':
        if (reloading || underFire || (this.phase === 'fire' && (!visible || now >= this.until))) {
          this.phase = 'back';
          this.until = now + 1.35;
        } else if (this.phase === 'out') {
          if (now >= this.until) return this.reset();
          if (!visible || me.crouch > 0.2 || me.pos.distanceToSquared(this.peek) > 0.25 ** 2) break;
          if (!arena.sched.canAfford(1)) break;
          if (!shot(ctx, me.pos, this.threat, target.chestY)) return this.reset();
          this.peeked = true;
          stats.peeks++;
          this.phase = 'fire';
          this.until = now + (this.quay ? 0.58 : 0.76);
        }
        break;
    }
    return true;
  }

  /** Per-frame velocity request, slowing over the last half metre to account for the body's inertia. */
  move(me: ArenaBody, run: number, desired: Vector3) {
    if (this.viaPeek && me.pos.distanceToSquared(this.peek) < 0.2 ** 2) this.viaPeek = false;
    const out = this.viaPeek || this.phase === 'out' || this.phase === 'fire';
    const goal = out ? this.peek : this.spot!;
    desired.subVectors(goal, me.pos).y = 0;
    const d = desired.length();
    if (d < 0.045) desired.set(0, 0, 0);
    else desired.multiplyScalar(Math.min(5.5, (out ? run * 0.85 : run) / d));
    return !out && d < 0.5 ? 1 : 0;
  }
}
