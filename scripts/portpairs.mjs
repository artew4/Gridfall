/*
  With the Vite dev server running: GPU=1 node scripts/portpairs.mjs
  Run each pair with and without a stationary flank target. Only the guard can
  initially see it. The normal brains, weapons and collisions do the rest.
*/
import { openChrome, page } from './lib/cdp.mjs';

const { open, ev, done } = await openChrome({ port: Number(process.env.PORT ?? 9687) });
const base = process.env.URL ?? 'http://localhost:5173/';
let errors = 0;
for (const [map, x, z] of [['docks', 0, 35], ['oldport', -10.35, 26.9]]) for (const withFlank of [true, false]) {
  await open(base + '?setting=' + map + '&mode=tdm&bodycam=1');
  const result = await ev(page(`
    const g = __game, dev = __dev, x = ${x}, z = ${z};
    const withFlank = ${withFlank};
    const check = (v, msg) => { if (!v) throw Error(g.setting + (withFlank ? ' flank ' : ' suppression ') + msg) };
    g.renderer.renderer.setAnimationLoop(null);
    let s = 811;
    Math.random = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
    g.settings.portPace = true;
    dev.start('tdm', g.setting);
    dev.lock(); dev.god();
    const t = g.tdm;
    const lead = t.bots.find(b => b.kind === 'gunner' && b.arm.id === 'ar' && b.brain.role === 'frontliner');
    const gun = g.setting === 'docks' ? 'shotgun' : 'pistol';
    const guard = t.bots.find(f => f.team === lead.team && f.kind === 'gunner' && f.arm.id === gun && f.brain.role === 'frontliner');
    const source = t.bots.find(f => f.team !== lead.team);
    const threat = t.bots.find(f => f !== source && f.team !== lead.team && f.kind === 'gunner');
    check(lead && guard && source && threat, 'missing actors');
    const ctx = t.ctxs[lead.team], A = ctx.arena, enemyCtx = t.ctxs[threat.team];
    const sheet = g.destruction.pieces.find(w => w.kind === 'cardboard' && w.min.x < x && w.max.x > x && w.min.z < z && w.max.z > z);
    check(sheet?.cols.length, 'missing divider');
    const { portPairs: pairs, portWalls: walls } = A.stats;
    const mates = [lead, guard], brains = mates.map(b => b.brain);
    lead.pos.set(x, 0, z + 4);
    guard.pos.set(x - 1.95, 0, z + 4.7);
    for (const b of mates) {
      b.brain.state = 'advance';
      b.yaw = Math.PI;
      check(!g.col.blocked(b.pos, b.radius), 'blocked start');
    }
    const report = lead.pos.clone().set(x, 0, z - 2.4);
    const flank = g.setting === 'docks' ? report.clone().set(x - 5.8, 0, z - 0.6) : report.clone().set(x - 3.15, 0, z - 3.15);
    const sight = m => g.col.lineOfSight(m.pos.clone().setY(1.6), flank.clone().setY(1.3));
    ctx.hostiles = enemyCtx.friends = withFlank ? [source, threat] : [source];
    ctx.friends = enemyCtx.hostiles = mates;
    threat.yaw = 0;
    threat.held = true;
    g.renderer.render = () => {};
    g.adaptQuality = () => {};
    g.clock.getDelta = () => 1 / 60;
    let known = false, presented = false, hit = false, first = null, second = null;
    let started = false, cut = 0, entry = 0, direct = 0, hpAtSight = null, lastShot = -Infinity;
    g.rules.update = dt => {
      A.tactical = g.player.tactical;
      if (withFlank && !presented && pairs.covering) {
        check(!g.col.blocked(flank, threat.radius) && !sight(lead) && sight(guard), 'flank sightlines');
        threat.pos.copy(flank);
        presented = true;
      }
      if (presented) {
        A.sensing.update(ctx.time, brains, () => [threat], () => false);
        for (const v of brains) {
          const seen = v.seen.get(threat.uid);
          if (seen?.vis && seen.last === ctx.time) A.director.sighting(threat, ctx.time, 'sight', v.self);
        }
        threat.update(dt, enemyCtx);
      }
      if (known) for (const br of A.sched.pick(brains, ctx.time)) br.decide(ctx);
      const before = lead.brain.ammo;
      lead.update(dt, ctx);
      if (before > lead.brain.ammo && lead.brain.aimPoint.y < 0.4) started = true;
      // Observe new projectiles before physics advances them. One shell costs one round.
      const ammo = guard.brain.ammo;
      guard.update(dt, ctx);
      if (started && first === null) check(guard.pos.z > z + 0.55 && guard.pos.x < x - 1, 'guard left post early');
      // Old Port's guard can also fire at the report independently before joining.
      if (!guard.brain.breach.supporting) return;
      const shots = g.projectiles.bolts.filter(q => q.active && q.by === guard && q.travel === 0);
      if (!shots.length && guard.brain.ammo >= ammo) return;
      check(shots.length === guard.arm.pellets && ammo - guard.brain.ammo === 1, 'guard projectile/ammo mismatch');
      if (gun === 'shotgun') check(ctx.time - lastShot >= guard.arm.burstRest, 'shotgun fired during pump');
      lastShot = ctx.time;
      if (presented && guard.brain.target === threat && guard.brain.seen.get(threat.uid)?.vis) {
        hpAtSight ??= threat.hp;
        direct++;
        return;
      }
      check(started && first === null && shots.every(q => q.vel.x < 0), 'suppression mistimed or aimed away from flank');
      if (sheet.cols.length) cut++;
      else {
        check(lead.pos.z <= z + 1.15 && lead.pos.z >= z - 0.55, 'fired outside entry');
        entry++;
      }
    };
    for (let i = 0; i < 40; ++i) g.frame();
    known = A.director.heard(report, source, g.elapsed, mates);
    check(known, 'missing report');
    for (let i = 0; i < 420; ++i) {
      g.frame();
      if (walls.breachShots) check(pairs.covering === 1, 'fired before partner reached post');
      if (sheet.cols.length && started && direct && threat.hp < hpAtSight && threat.lastAttacker === guard) hit = true;
      for (const b of mates) {
        if (b === lead ? first !== null : second !== null) continue;
        if (b.pos.z >= z - 0.55) continue;
        check(!sheet.cols.length && Math.abs(b.pos.x - x) < 0.6, 'went around the divider');
        if (b === lead) first ??= i;
        else second ??= i;
      }
      if (pairs.through) break;
    }
    for (let i = 0; i < 38; ++i) g.frame();
    const spread = Math.abs(lead.pos.x - guard.pos.x);
    const crossed = pairs.formed === 1 && pairs.through === 1 && walls.crossed === 1 &&
      first !== null && second > first && (second - first) / 60 < 2.4 && spread > 1 && !t.friendlyDamage;
    const statsMatch = pairs.guardShots === cut + entry + direct && pairs.cutShots === cut && pairs.entryShots === entry &&
      pairs.both === Number(cut > 0 && entry > 0) && pairs.bothThrough === pairs.both;
    return { crossed, statsMatch, gun, hit, cut, entry, direct, pairs, breachShots: walls.breachShots,
      first, second, gap: (second - first) / 60, spread };
  `));
  console.log(map, withFlank ? 'flank' : 'suppression', result);
  const burst = result.gun === 'shotgun' ? 1 : 2;
  const covered = withFlank ? result.hit : result.cut === burst && result.entry === burst;
  if (!result.crossed || !result.statsMatch || !covered) errors++;
}
console.log(errors, 'errors');
done(errors ? 1 : 0);
