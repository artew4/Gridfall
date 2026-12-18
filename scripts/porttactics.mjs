/*
  With the Vite dev server running: GPU=1 node scripts/porttactics.mjs
  Isolate a rifleman on a live map. Report a shot behind the screen, then move the
  source away. No injected goal, calls to fireRound, damage or navigation edits.
*/
import { openChrome, page } from './lib/cdp.mjs';

const { open, ev, done } = await openChrome({ port: Number(process.env.PORT ?? 9686) });
const base = process.env.URL ?? 'http://localhost:5173/';
for (const [map, x, z] of [['docks', -36.1, 4], ['oldport', -10.35, 26.9]]) {
  await open(base + '?setting=' + map + '&mode=tdm&bodycam=1');
  const result = await ev(page(`
    const g = __game, dev = __dev, x = ${x}, z = ${z};
    const check = (v, msg) => { if (!v) throw Error(g.setting + ' ' + msg) };
    g.renderer.renderer.setAnimationLoop(null);
    let s = 811;
    Math.random = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
    g.settings.portPace = true;
    dev.start('tdm', g.setting);
    dev.lock(); dev.god();
    const t = g.tdm;
    const b = t.bots.find(b => b.kind === 'gunner' && b.arm.id === 'ar' && b.brain.role === 'frontliner');
    check(b, 'no rifleman');
    const foe = t.bots.find(f => f.team !== b.team);
    const ctx = t.ctxs[b.team], A = ctx.arena;
    const sheet = g.destruction.pieces.find(w => w.kind === 'cardboard' && w.min.x < x && w.max.x > x && w.min.z < z && w.max.z > z);
    check(sheet, 'missing divider');
    const stats = A.stats.portWalls;
    const from = b.pos.clone().set(x, 0, z + 4), report = b.pos.clone().set(x, 0, z - 2.4);
    check(!g.col.blocked(from, 0.4) && !g.col.blocked(report, 0.4), 'start position');
    b.pos.copy(from);
    b.yaw = Math.PI;
    const start = b.brain.ammo;
    ctx.hostiles = [foe];
    ctx.friends = [b];
    g.renderer.render = () => {};
    g.adaptQuality = () => {};
    g.clock.getDelta = () => 1 / 60;
    let known = false, penetrated = false, maxCrouch = 0, crossed = false;
    g.rules.update = dt => {
      A.tactical = g.player.tactical;
      if (known && A.sched.pick([b.brain], ctx.time).length) b.brain.decide(ctx);
      b.update(dt, ctx);
    };
    for (let i = 0; i < 40; ++i) g.frame();
    // Only the report is available to the isolated agent. The opponent is elsewhere.
    check(A.director.heard(report, foe, g.elapsed, [b]), 'gunfire unheard');
    known = true;
    for (let i = 0; i < 360; ++i) {
      g.frame();
      if (stats.suppressionShots && !stats.breachShots) {
        check(Math.abs(b.brain.aimPoint.x - x) < 0.01 || b.brain.aimPoint.y < 0.4, 'tracked a hidden opponent');
        if (g.projectiles.bolts.some(q => q.by === b && q.pierced && q.pos.z < z - 0.03 && q.pos.y > 0.6)) penetrated = true;
      }
      maxCrouch = Math.max(maxCrouch, b.crouch);
      if (b.pos.z < z - 1.5 && Math.abs(b.pos.x - x) < 0.6) { crossed = true; break; }
    }
    const result = { ...stats, penetrated, crouched: maxCrouch > 0.6, crossedOnFoot: crossed,
      ammoSpent: start - b.brain.ammo, z: +b.pos.z.toFixed(2), state: b.brain.state };
    check(!!penetrated && crossed && result.crouched && stats.opened === 1 && stats.crossed === 1 &&
      stats.bursts === 1 && stats.suppressionShots === 3 && stats.breachShots > 0 &&
      result.ammoSpent === stats.breachShots + stats.suppressionShots && !sheet.cols.length, JSON.stringify(result));
    return result;
  `));
  console.log(map, result);
}
done(0);
