import { Scene, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { operatorFor } from '../../entities/enemies/operators';
import { ARMORY, type WeaponId } from '../../entities/weapons/armory';
import { CollisionWorld } from '../../world/Collision';
import { Destruction } from '../../world/Destruction';
import { addPartitions } from '../../world/Partitions';
import type { EnemyCtx } from '../Enemy';
import { Nav } from '../Nav';
import { ThinkScheduler } from '../tactics/Scheduler';
import { ArenaGunner } from './ArenaBots';
import { newArenaStats } from './ArenaCtx';
import { ArenaDirector } from './ArenaDirector';
import { PortBreach, PortPanels } from './PortBreach';

vi.mock('../../world/Textures', () => ({ cardboardTexture: () => ({ map: null, surface: null }) }));

function setup(axis: 'x' | 'z' = 'x') {
  const pos = (offset: number, along = 0) => axis === 'x'
    ? new Vector3(along, 0, 8 + offset) : new Vector3(8 + offset, 0, 8 + along);
  const scene = new Scene(), col = new CollisionWorld();
  const walls = new Destruction(scene, col, { broke() {}, changed() {} });
  const centre = pos(0);
  addPartitions(walls, [[centre.x, centre.z, axis, 3]], 'docks');
  walls.build();
  const me = new ArenaGunner(pos(4), 1, scene, operatorFor('docks', 'alpha', 0));
  me.team = 'alpha';
  const foe = new ArenaGunner(pos(-3), 1, scene, operatorFor('oldport', 'omega', 0));
  foe.team = 'omega';
  const director = new ArenaDirector('alpha', pos(20), pos(-20), []);
  const sched = new ThinkScheduler();
  const arena = { tactical: true, director, sched, panels: new PortPanels(walls), stats: newArenaStats() };
  const ctx = { arena, time: 12, col, nav: new Nav(col, { nodes: [], links: [] }), avoid: () => false } as unknown as EnemyCtx;
  director.heard(foe.pos, foe, ctx.time, [me]);
  const c = director.contacts.get(foe.uid)!;
  const brain = new PortBreach();
  const tick = (dt: number) => {
    ctx.time += dt;
    sched.pick([], ctx.time);
    brain.update(ctx, me, foe.uid);
  };
  const helper = (weapon: WeaponId = 'ar') => {
    const body = new ArenaGunner(pos(2.47, 1.65), 1, scene, operatorFor('docks', 'alpha', 1), ARMORY[weapon].bot);
    body.team = me.team;
    return { body, breach: new PortBreach() };
  };
  return { ctx, arena, brain, tick, c, me, foe, pos, col, walls, helper, stats: arena.stats.portWalls };
}

describe('Two gunners at a port divider', () => {
  it.each(['x', 'z'] as const)('waits for the guard, covers opposite sides and counts two crossings once along %s', axis => {
    const { ctx, arena, brain, tick, me, pos, helper, walls } = setup(axis);
    const guard = helper(), spare = helper(), pairs = arena.stats.portPairs;
    spare.body.pos.copy(pos(5, -2));
    me.pos.copy(pos(2.15));
    brain.decide(ctx, me, pos(-4), null, 20, () => [spare, guard]);
    expect(guard.breach.supporting).toBe(true);
    expect(spare.breach.active).toBe(false);
    expect(guard.breach.canEngage).toBe(true);
    expect(brain.canEngage).toBe(false);
    const step = (dt: number) => {
      tick(dt);
      guard.breach.update(ctx, guard.body, -1);
    };
    step(0.31);
    expect(brain.canFire(ctx, me)).toBe(false);
    step(0.15);
    expect(pairs).toEqual({ formed: 1, covering: 1, guardShots: 0, cutShots: 0, entryShots: 0, both: 0, through: 0, bothThrough: 0 });
    expect(brain.canFire(ctx, me)).toBe(true);
    expect(guard.breach.canFire(ctx, guard.body)).toBe(false);
    // A teammate pushes the guard off the post. Wait without counting a second arrival.
    guard.body.pos.copy(pos(2.47, 2.4));
    step(0.05);
    expect(brain.canFire(ctx, me)).toBe(false);
    guard.body.pos.copy(pos(2.47, 1.65));
    step(0.04);
    step(0.15);
    expect(brain.canFire(ctx, me)).toBe(true);
    brain.fired(ctx);
    const sheet = walls.pieces.find(w => pos(0).distanceTo(w.min.clone().lerp(w.max, 0.5).setY(0)) < 0.1)!;
    for (const n of [-0.45, -0.15, 0.15]) walls.roundHit(sheet, pos(0, n).setY(0.15), 25);
    // Sensing precedes the next act on the frame the panel falls.
    expect(brain.canEngage).toBe(true);
    step(0.01);
    const dir = new Vector3();
    guard.breach.move(guard.body, 3, dir);
    expect(dir.length()).toBeCloseTo(0);
    me.pos.copy(pos(-0.65));
    step(0.5);
    expect(arena.stats.portWalls.crossed).toBe(1);
    expect(pairs.through).toBe(0);
    guard.body.pos.copy(pos(2.15));
    step(0.1);
    guard.breach.move(guard.body, 3, dir);
    expect(dir.dot(pos(-1).sub(pos(1)))).toBeGreaterThan(0);
    me.pos.copy(pos(-2, 1.35));
    guard.body.pos.copy(pos(-0.65));
    step(0.7);
    step(0.1);
    expect(pairs).toMatchObject({ formed: 1, covering: 1, through: 1 });
    expect(brain.aim.clone().sub(pos(0)).dot(pos(0, 1).sub(pos(0)))).toBeGreaterThan(0);
    expect(guard.breach.aim.clone().sub(pos(0)).dot(pos(0, 1).sub(pos(0)))).toBeLessThan(0);
    step(1);
    step(0.03);
    expect(guard.breach.active || brain.active).toBe(false);
  });

  it.each(['enemy', 'other side', 'busy', 'other floor', 'isolated', 'no post', 'budget', 'dead', 'classic'])('does not reserve a guard if %s', reason => {
    const { ctx, me, brain, arena, col, pos, helper, c } = setup();
    const guard = helper();
    if (reason === 'enemy') guard.body.team = 'omega';
    if (reason === 'other side') guard.body.pos.copy(pos(-2, 1));
    if (reason === 'busy') guard.breach.decide(ctx, guard.body, null, c, 12);
    if (reason === 'other floor') guard.body.pos.y += 3;
    if (reason === 'isolated') guard.body.pos.copy(pos(18));
    if (reason === 'no post') for (const s of [-1, 1]) col.add(1.65 * s - 0.2, 0, 9.5, 1.65 * s + 0.2, 3, 11);
    if (reason === 'budget') arena.sched.spend(arena.sched.rayBudget - 4);
    if (reason === 'dead') guard.body.alive = false;
    if (reason === 'classic') arena.tactical = false;
    brain.decide(ctx, me, pos(-4), null, 20, () => [guard]);
    expect(guard.breach.supporting).toBe(false);
    expect(arena.stats.portPairs.formed).toBe(0);
    expect(brain.active).toBe(reason !== 'classic');
  });

  it.each(['leader hit', 'guard hit', 'guard delayed', 'disabled', 'cancelled'])('releases the partner on %s', reason => {
    const { ctx, me, brain, arena, pos, helper, tick } = setup();
    const guard = helper();
    me.pos.copy(pos(9));
    brain.decide(ctx, me, pos(-5), null, 18, () => [guard]);
    expect(guard.breach.supporting).toBe(true);
    if (reason === 'leader hit') me.pressureT = ctx.time;
    if (reason === 'guard hit') guard.body.pressureT = ctx.time;
    if (reason === 'disabled') arena.tactical = false;
    if (reason === 'cancelled') brain.reset();
    for (let i = 0; i < 2; i++) {
      tick(reason === 'guard delayed' ? 1 : 0.03);
      guard.breach.update(ctx, guard.body, -1);
    }
    expect(brain.active || guard.breach.active).toBe(false);
    expect(arena.stats.portPairs.through).toBe(0);
    expect(arena.stats.portWalls.breachShots).toBe(0);
  });

  it('lets a nearby partner finish a short burst and catch up without losing the firing window', () => {
    const { ctx, me, brain, pos, helper, tick } = setup();
    const guard = helper();
    brain.decide(ctx, me, pos(-4), null, 20);
    tick(0.7);
    guard.body.pos.copy(pos(13, 1.65));
    brain.decide(ctx, me, pos(-4), null, 20, () => [guard]);
    expect(guard.breach.supporting).toBe(true);
    me.pos.copy(pos(2.15));
    guard.body.pos.copy(pos(2.47, 1.65));
    tick(4);
    guard.breach.update(ctx, guard.body, -1);
    tick(0.2);
    guard.breach.update(ctx, guard.body, -1);
    tick(0.5);
    expect(brain.canFire(ctx, me)).toBe(true);
  });
});

describe('Suppressive fire at the divider', () => {
  function posted(weapon: WeaponId = 'ar') {
    const world = setup();
    const { ctx, me, brain, tick, helper, pos, walls, arena } = world;
    const { body, breach } = helper(weapon);
    ctx.friends = [me, body];
    me.pos.copy(pos(2.15));
    brain.decide(ctx, me, pos(-5), null, 20, () => [{ body, breach }]);
    const step = (dt: number) => {
      tick(dt);
      breach.update(ctx, body, -1);
    };
    step(0.31);
    step(0.14);
    const canFire = (ammo = body.arm.mag) => breach.canFire(ctx, body, ammo);
    expect(canFire()).toBe(false);
    expect(brain.canFire(ctx, me)).toBe(true);
    brain.fired(ctx);
    const open = () => {
      const sheet = walls.pieces.find(w => w.min.x < 0 && w.max.x > 0 && w.min.z > 0)!;
      for (const n of [-0.45, -0.15, 0.15]) walls.roundHit(sheet, pos(0, n).setY(0.15), 25);
      expect(sheet.cols.length).toBe(0);
      step(0.02);
      step(0.08);
      expect(canFire()).toBe(false);
      me.pos.copy(pos(1.05));
      step(0.06);
    };
    return { ...world, body, breach, step, canFire, open, pairs: arena.stats.portPairs };
  }

  it.each([['shotgun', 1], ['pistol', 2], ['ar', 3], ['smg', 4]] as const)(
    '%s has separate, bounded bursts on the first cut and on entry', (gun, limit) => {
      const { ctx, me, brain, pairs, step, open, canFire, breach, body, pos, stats } = posted(gun);
      step(0.12);
      // The weapon clock and ammunition are exercised by scripts/portpairs.mjs.
      // Here query the decision gate repeatedly to isolate its per-phase cap.
      const burst = () => {
        for (let i = 0; i < limit; i++) {
          expect(canFire()).toBe(true);
          breach.fired(ctx);
        }
        expect(canFire()).toBe(false);
      };
      burst();
      brain.fired(ctx);
      step(0.15);
      expect(canFire()).toBe(false);
      open();
      me.pos.copy(pos(0.6));
      step(0.2);
      const movement = new Vector3();
      breach.move(body, 3, movement);
      expect(movement.length()).toBeCloseTo(0);
      burst();
      expect(pairs).toMatchObject({ guardShots: 2 * limit, cutShots: limit, entryShots: limit, both: 1, bothThrough: 0 });
      expect(stats).toMatchObject({ suppressionShots: 0, breachShots: 2 });
      me.pos.copy(pos(-0.7));
      step(0.1);
      breach.move(body, 3, movement);
      expect(movement.length()).toBeGreaterThan(0);
      body.pos.copy(pos(2.15));
      step(0.4);
      body.pos.copy(pos(-0.7));
      step(0.85);
      expect(pairs).toMatchObject({ through: 1, bothThrough: 1 });
    });

  it('uses a fresh flank report, freezes the burst and drops the stale report on entry', () => {
    const { ctx, c, foe, pos, breach, canFire, open, step } = posted();
    const report = pos(-4, 6);
    c.pos.copy(report);
    c.t = ctx.time;
    step(0.1);
    expect(canFire()).toBe(true);
    expect(breach.aim).toEqual(report.clone().setY(1.15));
    breach.fired(ctx);
    foe.pos.copy(pos(-2, -3));
    c.pos.copy(pos(-2, 8));
    step(0.15);
    expect(breach.aim).toEqual(report.clone().setY(1.15));
    c.t -= 2;
    open();
    expect(canFire()).toBe(true);
    expect(breach.aim.x).toBeGreaterThan(1.65);
    expect(breach.aim).not.toEqual(c.pos.clone().setY(1.15));
  });

  it.each(['friend', 'past aim', 'obstruction', 'budget', 'pushed', 'timeout', 'cancel', 'classic', 'damage'])(
    'withholds a pending shot for %s', reason => {
      const { ctx, arena, brain, helper, breach, canFire, step, col, body, pairs } = posted();
      step(0.12);
      expect(canFire()).toBe(true);
      const along = (meters: number) => breach.aim.clone().sub(body.pos).setY(0).setLength(meters).add(body.pos);
      if (reason === 'friend' || reason === 'past aim') {
        const ally = helper().body;
        ally.pos.copy(along(reason === 'friend' ? 3 : 15));
        ctx.friends = [...ctx.friends!, ally];
      }
      if (reason === 'obstruction') {
        const p = along(1.5);
        col.add(p.x - 0.2, 0, p.z - 0.2, p.x + 0.2, 2, p.z + 0.2);
      }
      if (reason === 'budget') arena.sched.spend(arena.sched.rayBudget - arena.sched.rays);
      if (reason === 'pushed') body.pos.x += 1;
      if (reason === 'timeout') step(1);
      if (reason === 'cancel') brain.reset();
      if (reason === 'classic') arena.tactical = false;
      if (reason === 'damage') { body.pressureT = ctx.time; step(0.03); }
      expect(canFire()).toBe(false);
      expect(pairs.guardShots).toBe(0);
    });

  it('reserves ammunition and stops the moment the leader clears the threshold', () => {
    const { ctx, me, pos, step, open, canFire, breach } = posted();
    step(0.1);
    expect(canFire(2)).toBe(false);
    expect(canFire(3)).toBe(true);
    breach.fired(ctx);
    open();
    expect(canFire(1)).toBe(false);
    expect(canFire(2)).toBe(true);
    me.pos.copy(pos(-0.65));
    expect(canFire(2)).toBe(false);
    step(0.03);
    expect(canFire(2)).toBe(false);
  });

  it('checks for a teammate between rounds and never restarts an expired burst', () => {
    const { ctx, body, breach, brain, step, canFire, helper, pairs, open } = posted();
    step(0.12);
    expect(canFire()).toBe(true);
    breach.fired(ctx);
    const ally = helper().body;
    ally.pos.copy(breach.aim).sub(body.pos).setY(0).setLength(4).add(body.pos);
    ctx.friends = [...ctx.friends!, ally];
    step(0.12);
    expect(canFire()).toBe(false);
    ally.pos.copy(body.pos).add(new Vector3(-3, 0, 1.5));
    step(0.1);
    expect(canFire()).toBe(true);
    breach.fired(ctx);
    step(0.85);
    brain.fired(ctx);
    step(0.12);
    expect(canFire()).toBe(false);
    expect(pairs.cutShots).toBe(2);
    open();
    expect(canFire()).toBe(true);
  });
});

describe('Cardboard and tactical port gunmen', () => {
  it('aims a single short burst at a frozen report, even as the target and board change', () => {
    const { ctx, brain, tick, c, me, foe, pos, stats } = setup();
    brain.decide(ctx, me, null, c, 10);
    expect(brain.active).toBe(true);
    expect(brain.canFire(ctx, me)).toBe(false);
    foe.pos.copy(pos(-5, 6));
    c.pos.copy(foe.pos);
    for (let i = 0; i < 3; i++) {
      tick(0.18);
      expect(brain.aim).toEqual(pos(-3).setY(1.12));
      expect(brain.canFire(ctx, me)).toBe(true);
      brain.fired(ctx);
    }
    expect(brain.active).toBe(false);
    c.pos.copy(pos(-3));
    brain.decide(ctx, me, null, c, 7);
    expect(brain.active).toBe(false);
    expect(stats).toMatchObject({ bursts: 1, suppressionShots: 3, breachShots: 0 });
  });

  it.each(['stale', 'before', 'behind', 'classic', 'budget', 'empty', 'callout'])('skips blind fire for %s', reason => {
    const { ctx, brain, c, me, col, arena } = setup();
    if (reason === 'stale') c.t -= 2;
    if (reason === 'before') col.add(-1, 0, 9, 1, 2, 9.5, 'concrete');
    if (reason === 'behind') col.add(-1, 0, 6, 1, 2, 6.5, 'concrete');
    if (reason === 'classic') arena.tactical = false;
    if (reason === 'budget') arena.sched.spend(arena.sched.rayBudget);
    if (reason === 'callout') c.src = 'callout';
    brain.decide(ctx, me, null, c, reason === 'empty' ? 0 : 20);
    expect(brain.active).toBe(false);
  });

  it('drops a lost contact and stops when the shot window expires', () => {
    for (const lost of [true, false]) {
      const { ctx, brain, tick, c, me } = setup();
      brain.decide(ctx, me, null, c, 10);
      expect(brain.active).toBe(true);
      if (lost) brain.update(ctx, me, -1);
      else tick(1.5);
      expect(brain.active).toBe(false);
    }
  });

  it.each(['x', 'z'] as const)('uses the surviving feet and only walks a physical opening along %s', axis => {
    const { ctx, brain, me, pos, tick, stats, col } = setup(axis);
    me.pos.copy(pos(2.15));
    brain.decide(ctx, me, pos(-3), null, 20);
    tick(0.4);
    expect(brain.active).toBe(true);
    const velocity = new Vector3();
    expect(brain.move(me, 3, velocity)).toBeGreaterThan(0.6);
    expect(velocity.length()).toBe(0);
    expect(col.blocked(pos(0), 0.4)).toBe(true);
    // Stand in for flight here. The browser check runs the same sequence via real projectiles.
    for (let i = 0; i < 12 && col.blocked(pos(0), 0.4); ++i) {
      expect(brain.canFire(ctx, me)).toBe(true);
      const from = me.pos.clone().setY(me.chestY), dir = brain.aim.clone().sub(from).normalize();
      const hit = col.raycast(from, dir, 4)!;
      expect(hit.point.y).toBeLessThan(0.3);
      hit.collider!.wreck!(hit, dir, 10 * me.arm.damage);
      brain.fired(ctx);
      tick(0.1);
    }
    expect(stats).toMatchObject({ opened: 1, crossed: 0 });
    expect(col.blocked(pos(0), 0.4)).toBe(false);
    expect(col.blocked(pos(0, 1.2), 0.4)).toBe(true);
    expect(brain.canFire(ctx, me)).toBe(false);
    brain.move(me, 3, velocity);
    expect(velocity.dot(pos(-1).sub(pos(1)))).toBeGreaterThan(0);
    me.pos.copy(pos(-0.65));
    tick(0.1);
    tick(0.1);
    expect(stats.crossed).toBe(1);
    expect(brain.active).toBe(true);
    tick(1);
    expect(brain.active).toBe(false);
  });

  it('reserves the run, releases it on timeout and abandons a cut when hit', () => {
    const { ctx, me, brain, arena, pos, tick, stats } = setup();
    brain.decide(ctx, me, pos(-2), null, 20);
    expect(brain.active).toBe(true);
    me.pressureT = ctx.time;
    tick(0.1);
    expect(brain.active).toBe(false);
    tick(3);
    expect(arena.panels.shortcut(ctx, me.pos, pos(-3, 0.9))).toBeNull();
    tick(7);
    expect(arena.panels.shortcut(ctx, me.pos, pos(-3))).not.toBeNull();
    expect(stats).toMatchObject({ attempts: 1, breachShots: 0, opened: 0 });
  });

  it('only a new hit interrupts a burst in reply to an earlier one', () => {
    const { ctx, me, brain, c, tick } = setup();
    me.pressureT = ctx.time - 0.05;
    brain.decide(ctx, me, null, c, 10);
    tick(0.2);
    expect(brain.canFire(ctx, me)).toBe(true);
    me.pressureT = ctx.time;
    tick(0.01);
    expect(brain.active).toBe(false);
  });

  it.each(['early opening', 'hit at collapse', 'hit while crossing'])('returns to normal steering on %s', reason => {
    const { ctx, me, brain, pos, tick, walls, stats } = setup();
    const early = reason === 'early opening';
    me.pos.copy(early ? pos(4, 3) : pos(2.15));
    brain.decide(ctx, me, pos(-4, early ? -3 : 0), null, 20);
    tick(0.4);
    expect(brain.active).toBe(true);
    if (!early) brain.fired(ctx);
    const w = walls.pieces.find(s => s.min.x < 0 && s.max.x > 0 && s.min.z > 0)!;
    for (const x of [-0.45, -0.15, 0.15]) walls.roundHit(w, pos(0, x).setY(0.15), 25);
    expect(w.cols).toHaveLength(0);
    if (reason === 'hit while crossing') {
      tick(0.1);
      expect(brain.active).toBe(true);
    }
    if (!early) me.pressureT = ctx.time;
    tick(0.05);
    expect(brain.active).toBe(false);
    expect(stats.crossed).toBe(0);
  });

  it.each(['parallel', 'elsewhere', 'floor', 'ammo', 'obstacle', 'exit', 'restricted'])('leaves the intact panel alone for %s', reason => {
    const { ctx, me, brain, pos, col } = setup();
    let goal = pos(-4);
    if (reason === 'parallel') goal = pos(4, 6);
    if (reason === 'elsewhere') goal = pos(1);
    if (reason === 'floor') goal.y += 4;
    if (reason === 'obstacle') col.add(-2, 0, 10.9, 2, 2.2, 11.1);
    if (reason === 'exit') col.add(-2, 0, 7, 2, 2.2, 7.3);
    if (reason === 'restricted') ctx.avoid = () => true;
    brain.decide(ctx, me, goal, null, reason === 'ammo' ? 3 : 20);
    expect(brain.active).toBe(false);
  });
});
