import { Box2, Scene, Vector2, Vector3 } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { PORT_PACE } from '../../combat/PortPace';
import { operatorFor } from '../../entities/enemies/operators';
import { CollisionWorld } from '../../world/Collision';
import type { EnemyCtx } from '../Enemy';
import { ThinkScheduler } from '../tactics/Scheduler';
import { ArenaGunner } from './ArenaBots';
import { ARENA, newArenaStats } from './ArenaCtx';
import { ArenaDirector } from './ArenaDirector';
import { hardCover, PortCover } from './PortCover';
import { Sensing } from './Sensing';

const v = (x: number, z: number) => new Vector3(x, 0, z);

function setup(height = 2.4, oldPort = false) {
  const scene = new Scene(), col = new CollisionWorld();
  const wall = col.add(-1, 0, 1, 1, height, 1.15);
  const spot = v(0.65, 0.38);
  const me = new ArenaGunner(v(2.5, 0.38), 1, scene, operatorFor('docks', 'alpha', 0));
  me.team = 'alpha';
  const enemy = new ArenaGunner(v(0.65, 16), 1, scene, operatorFor('oldport', 'omega', 0));
  const sched = new ThinkScheduler();
  const director = new ArenaDirector('alpha', v(0, -30), v(0, 30), []);
  const arena = { tactical: true, oldPort, director, sched, stats: newArenaStats() };
  const ctx = {
    arena, time: 0, col, coverPoints: [spot], friends: [me], enemies: [me], player: enemy,
    bounds: new Box2(new Vector2(-30, -30), new Vector2(30, 30)), audio: { enemyStep() {} },
  } as unknown as EnemyCtx;
  const cover = new PortCover();
  const visible = () => col.lineOfSight(me.pos.clone().setY(1.55 - 0.55 * me.crouch), enemy.pos.clone().setY(enemy.chestY));
  // For isolated manoeuvres keep the real gunner's acceleration, collision, pose and hitboxes.
  const tick = (reloading = false, alert = -Infinity, reach = me.arm.maxRange) => {
    if (ctx.time > 6) throw Error('Cover exchange did not end');
    me.brain.act = (_dt, _ctx, desired) => cover.move(me, me.speed * ARENA.run * me.arm.agility.run * PORT_PACE.patrol, desired);
    sched.pick([], ctx.time);
    if (!cover.decide(ctx, me, enemy, visible(), reloading, alert, reach)) return false;
    for (let i = 0; i < 4; i++) {
      ctx.time += 1 / 60;
      me.update(1 / 60, ctx);
    }
    return true;
  };
  return { ctx, col, arena, sched, wall, spot, me, enemy, cover, stats: arena.stats.portCover, tick, visible };
}

describe('Port gunner cover', () => {
  it('clears the far edge of an Old Port container at a slant, then ducks back under fire', () => {
    const { ctx, col, wall, enemy, me, tick, stats, sched, visible } = setup(2.6, true);
    ctx.coverPoints.length = 0;
    col.remove(wall);
    col.add(-5.06, 0, 1, 1, 2.6, 3.44, 'metal');
    enemy.pos.x = -2.4;
    // At a fixed 65 cm sidestep the far corner still blocks the shot.
    expect(col.lineOfSight(v(1.65, 0.35).setY(1.4), enemy.chest)).toBe(false);
    expect(visible()).toBe(true);
    sched.rayBudget = 3;
    while (!stats.taken && tick()) { /* get down */ }
    expect(stats.taken).toBe(1);
    expect(visible()).toBe(false);
    while (!stats.peeks && tick()) { /* clear the actual far edge */ }
    expect(stats.peeks).toBe(1);
    expect(me.pos.x).toBeGreaterThan(1.65);
    expect(visible()).toBe(true);
    while (!stats.returns && tick(false, ctx.time)) { /* incoming rounds */ }
    expect(stats.returns).toBe(1);
    expect(visible()).toBe(false);
    expect(sched.stats.maxRays).toBeLessThanOrEqual(3);
  });

  it('takes a dry dock stand even when there are no authored cover points', () => {
    const { ctx, col, wall, tick, stats, visible } = setup(2.4, true);
    ctx.coverPoints.length = 0;
    col.remove(wall);
    col.addCylinder(0.65, 1.4, 0.35, 0, 2.6, 'metal');
    while (!stats.taken && tick()) { /* get behind the post */ }
    expect(stats.taken).toBe(1);
    expect(visible()).toBe(false);
    while (!stats.peeks && tick()) { /* step clear */ }
    expect(visible()).toBe(true);
    while (tick()) { /* finish the exchange */ }
    expect(stats).toEqual({ taken: 1, peeks: 1, returns: 1 });
  });

  it('uses the gunner’s return-fire reach on Old Port and retains it while hidden', () => {
    const { me, enemy, tick, arena, stats } = setup(2.4, true);
    enemy.pos.z = me.arm.maxRange + 12;
    const reach = me.arm.maxRange * 1.9;
    arena.tactical = false;
    expect(tick(false, -Infinity, reach)).toBe(false);
    arena.tactical = true;
    arena.oldPort = false;
    expect(tick(false, -Infinity, reach)).toBe(false);
    arena.oldPort = true;
    expect(tick()).toBe(false);
    expect(tick(false, -Infinity, reach)).toBe(true);
    while (!stats.taken && tick(false, -Infinity, reach)) { /* long duel */ }
    expect(stats.taken).toBe(1);
    expect(tick()).toBe(true);
  });

  it.each(['reload', 'near miss'])('can shelter behind a wide quay wall with no shot during a %s', reason => {
    const { ctx, col, wall, me, arena, tick, enemy, stats, visible } = setup(2.4, true);
    col.remove(wall);
    col.add(-12, 0, 1, 12, 2.6, 1.2);
    arena.director.sighting(enemy, 0, 'sight', me);
    const reload = reason === 'reload';
    while (ctx.time < 1.5 && tick(reload, reload ? -Infinity : ctx.time)) { /* stay tucked */ }
    expect(stats.taken).toBe(1);
    expect(visible()).toBe(false);
    expect(me.crouch).toBeGreaterThan(0.8);
    while (tick()) { /* pressure lifts */ }
    expect(stats).toEqual({ taken: 1, peeks: 0, returns: 0 });
  });

  it('keeps cloth and armour visible during a hit in Tactical and preserves the Classic flash', () => {
    const { ctx, arena, me } = setup();
    me.held = true;
    const sample = (tactical: boolean) => {
      arena.tactical = tactical;
      Object.assign(me, { flash: 1 });
      me.update(1 / 60, ctx);
      return [me.rig.armorMat.emissive.r, me.rig.clothMat.emissive.r];
    };
    const tactical = sample(true), classic = sample(false);
    expect(tactical.every(k => k > 0 && k < 0.04)).toBe(true);
    expect(classic.every(k => k > 1)).toBe(true);
  });

  it.each([false, true])('fires actual rounds from the corner through sensing and weapon timers (Old Port %s)', oldPort => {
    const { ctx, col, arena, sched, me, enemy, stats } = setup(2.4, oldPort);
    const sensing = new Sensing((a, b) => col.lineOfSight(a, b));
    const rounds: Vector3[] = [];
    Object.assign(ctx, {
      hostiles: [enemy], audio: { enemyStep() {}, enemyShot() {} }, fx: { add: { spawn() {} } },
      projectiles: { fire(origin: Vector3) { if (stats.peeks) rounds.push(origin.clone()); } },
    });
    const brain = me.brain;
    brain.state = 'advance';
    for (let frame = 0; frame < 300 && !stats.returns; frame++) {
      ctx.time = frame / 60;
      sensing.update(ctx.time, [brain], () => [enemy], () => false);
      if (brain.seen.get(enemy.uid)?.vis) arena.director.sighting(enemy, ctx.time, 'sight', me);
      for (const due of sched.pick([brain], ctx.time)) due.decide(ctx);
      me.update(1 / 60, ctx);
    }
    expect(stats).toEqual({ taken: 1, peeks: 1, returns: 1 });
    expect(rounds.length).toBeGreaterThan(0);
    expect(brain.ammo).toBe(me.arm.mag - arena.stats.shots);
    for (const origin of rounds) expect(col.lineOfSight(origin, enemy.chest)).toBe(true);
  });

  it('requires local solid cover at head and chest height that stops rounds', () => {
    const { ctx, col, wall, spot, enemy } = setup();
    const protectedHere = () => hardCover(ctx, spot, enemy.pos);
    expect(protectedHere()).toBe(true);
    for (const material of ['cardboard', 'wood', 'metal', 'glass'] as const) {
      wall.surface = material;
      expect(protectedHere()).toBe(false);
    }
    wall.surface = 'concrete';
    wall.solid = false;
    expect(protectedHere()).toBe(false);
    col.remove(wall);
    col.add(-1, 0.85, 1, 1, 3, 1.5);
    col.add(-1, 0, 6, 1, 3, 7);
    expect(protectedHere()).toBe(false);
  });

  it.each(['burst', 'reload', 'hit', 'near miss'])('ducks, steps round a corner and returns after a %s', reason => {
    const { tick, ctx, cover, stats, me, enemy, visible } = setup();
    expect(tick()).toBe(true);
    expect(stats.taken).toBe(0);
    while (!stats.taken && tick()) { /* run the approach */ }
    expect(stats.taken).toBe(1);
    expect(visible()).toBe(false);
    expect(me.chestY).toBeLessThan(0.7);
    expect(cover.hiding).toBe(true);
    while (!stats.peeks && tick()) { /* wait for sight */ }
    expect(stats.peeks).toBe(1);
    expect(me.pos.x).toBeGreaterThan(1.3);
    expect(visible()).toBe(true);
    expect(cover.hiding).toBe(false);
    if (reason === 'hit') me.pressureT = ctx.time;
    const reload = reason === 'reload';
    tick(reload, reason === 'near miss' ? ctx.time : -Infinity);
    expect(cover.hiding).toBe(reason !== 'burst');
    while (!stats.returns && tick(reload)) { /* wait for the return */ }
    expect(stats).toEqual({ taken: 1, peeks: 1, returns: 1 });
    expect(visible()).toBe(false);
    expect(me.crouch).toBeGreaterThan(0.8);
    while (tick()) { /* the exchange ends */ }
    expect(ctx.time).toBeLessThan(5.5);
    expect(cover.decide(ctx, me, enemy, true, false)).toBe(false);
  });

  it('stays down while reloading and stands over low cover to shoot', () => {
    const { tick, ctx, stats, me, spot, visible } = setup(1.25);
    while (ctx.time < 1.6 && tick(true)) { /* reload */ }
    expect(stats).toEqual({ taken: 1, peeks: 0, returns: 0 });
    expect(visible()).toBe(false);
    while (!stats.peeks && tick()) { /* stand up */ }
    expect(stats.peeks).toBe(1);
    expect(me.pos.distanceTo(spot)).toBeLessThan(0.1);
    expect(visible()).toBe(true);
  });

  it('walks around a solid box when the level skipped its corner, without changing the map list', () => {
    const { ctx, wall, tick, me, sched, stats, visible } = setup();
    ctx.coverPoints.length = 0;
    me.pos.set(1.75, 0, 2.4); // a straight line to the hiding place cuts through the box
    expect(tick()).toBe(true);
    expect(sched.rays).toBeLessThanOrEqual(8);
    let passed = false;
    while (!stats.taken && tick()) {
      if (me.pos.z < wall.min.z && me.pos.x > wall.max.x + me.radius) passed = true;
    }
    expect(passed).toBe(true);
    expect(visible()).toBe(false);
    expect(stats.taken).toBe(1);
    expect(ctx.coverPoints).toEqual([]);
    const paper = setup();
    paper.ctx.coverPoints.length = 0;
    paper.wall.surface = 'cardboard';
    expect(paper.tick()).toBe(false);
  });

  it('keeps an angle against a second visible shooter only while it still works', () => {
    const { ctx, cover, tick, me, enemy } = setup();
    expect(tick()).toBe(true);
    const other = setup().enemy;
    other.pos.x += 1;
    expect(cover.decide(ctx, me, other, true, false)).toBe(true);
    enemy.pos.set(14, 0, 0);
    expect(cover.decide(ctx, me, enemy, true, false)).toBe(false);
    expect(cover.active).toBe(false);
  });

  it('does not count a return if incoming fire interrupted the step before the corner', () => {
    const { tick, ctx, stats, me } = setup();
    while ((!stats.taken || me.crouch > 0.65) && tick()) { /* start to stand */ }
    expect(tick(false, ctx.time)).toBe(true);
    while (tick()) { /* back down */ }
    expect(stats).toEqual({ taken: 1, peeks: 0, returns: 0 });
  });

  it('does not track a hidden target and drops the angle when a teammate spots a flank', () => {
    const { cover, tick, ctx, enemy, me, arena } = setup();
    const known = enemy.pos.clone();
    const hidden = new Proxy(enemy, {
      get(body, key) {
        if (key === 'pos' || key === 'vel') throw Error('Read a hidden target');
        return Reflect.get(body, key);
      },
    });
    arena.director.sighting(enemy, ctx.time);
    expect(cover.decide(ctx, me, hidden, false, false)).toBe(false);
    expect(tick()).toBe(true);
    enemy.pos.set(-12, 0, 0);
    expect(cover.decide(ctx, me, hidden, false, false)).toBe(true);
    expect(cover.threat).toEqual(known);
    ctx.time += 0.4;
    arena.director.sighting(enemy, ctx.time);
    expect(cover.decide(ctx, me, hidden, false, false)).toBe(false);
    expect(cover.active).toBe(false);
  });

  it('can take an angle on a teammate’s fresh sighting before it sees for itself', () => {
    const { cover, ctx, enemy, me, arena } = setup();
    const ally = setup().me;
    arena.director.sighting(enemy, ctx.time, 'sight', me);
    expect(cover.decide(ctx, me, enemy, false, false)).toBe(false);
    arena.director.sighting(enemy, ctx.time - 1, 'sight', ally);
    expect(cover.decide(ctx, me, enemy, false, false)).toBe(false);
    const known = enemy.pos.clone();
    arena.director.sighting(enemy, ctx.time, 'sight', ally);
    enemy.pos.set(14, 0, 0);
    expect(cover.decide(ctx, me, enemy, false, false)).toBe(true);
    expect(cover.threat).toEqual(known);
  });

  it('rejects a blocked walk, a step over a drop and a wall with no accessible end', () => {
    const { col, tick } = setup();
    col.add(1.25, 0, 0.2, 1.5, 1.8, 0.5);
    expect(tick()).toBe(false);
    const drop = setup();
    drop.col.holes.push({ x0: 0.8, x1: 1.9, z0: 0, z1: 1 });
    expect(drop.tick()).toBe(false);
    const blind = setup();
    // Close both ends. With just the right extension the left edge is a valid peek 4.15 m away.
    blind.col.add(-9, 0, 1, -1, 2.5, 1.5);
    blind.col.add(1, 0, 1, 9, 2.5, 1.5);
    expect(blind.cover.decide(blind.ctx, blind.me, blind.enemy, true, false)).toBe(false);
  });

  it('reserves the approach for one teammate and frees it on cancellation', () => {
    const { ctx, me, enemy, cover, sched, tick } = setup();
    const mate = setup().me;
    me.pos.x = 3.75;
    mate.pos.x = 5;
    ctx.friends = [me, mate];
    expect(tick()).toBe(true);
    const partner = new PortCover();
    ctx.time += 0.1;
    sched.pick([], ctx.time);
    expect(partner.decide(ctx, mate, enemy, true, false)).toBe(false);
    cover.reset();
    ctx.time++;
    sched.pick([], ctx.time);
    expect(partner.decide(ctx, mate, enemy, true, false)).toBe(true);
  });

  it('checks time, map mode and the shared ray budget, and never awards a stalled approach', () => {
    const { ctx, arena, sched, me, cover, col, enemy, stats } = setup();
    const rays = vi.spyOn(col, 'raycast');
    const decide = () => cover.decide(ctx, me, enemy, true, false);
    arena.tactical = false;
    expect(decide()).toBe(false);
    arena.tactical = true;
    sched.rayBudget = 2;
    expect(decide()).toBe(false);
    expect(rays).not.toHaveBeenCalled();
    sched.rayBudget = 3;
    expect(decide()).toBe(true);
    expect(sched.rays).toBe(3);
    expect(rays).toHaveBeenCalledTimes(3);
    for (let i = 0; i < 60; i++) cover.move(me, 3, new Vector3());
    expect(rays).toHaveBeenCalledTimes(3);
    ctx.time = 2.5;
    sched.pick([], ctx.time);
    expect(decide()).toBe(false);
    expect(stats.taken).toBe(0);
  });

  it('leaves when the obstacle is destroyed even if the cached candidate still exists', () => {
    const { tick, col, wall, ctx, cover } = setup();
    expect(tick()).toBe(true);
    col.remove(wall);
    ctx.time += 0.31;
    expect(tick()).toBe(false);
    expect(cover.active).toBe(false);
  });
});
