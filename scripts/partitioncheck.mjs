/*
  With npm run dev running, use node scripts/partitioncheck.mjs (Node 22+, Chrome).
  URL overrides the Vite origin, CHROME the executable. GPU=1 uses Metal on macOS.
  Exercise real input, frames, geometry and the saved setting in a temporary profile.
*/
import { openChrome, page } from './lib/cdp.mjs';

const { open, ev, done } = await openChrome({ port: Number(process.env.PORT ?? 9644) });
const base = process.env.URL ?? 'http://localhost:5173/';
const maps = [['oldport', -33.65, 24, 72], ['docks', 0.6, 10.9, 64]];
for (const [id, x, z, count] of maps) {
  await open(`${base}?setting=${id}`);
  const result = await ev(page(`
    const g = __game, d = __dev, x = ${x}, z = ${z};
    const check = (v, msg) => { if (!v) throw new Error(g.setting + ' ' + msg) };
    g.renderer.renderer.setAnimationLoop(null);
    check(g.setting === '${id}' && !g.level.debug().laneProblems, 'map or lanes');
    const sheets = g.destruction.pieces.filter(w => w.kind === 'cardboard');
    check(sheets.length === ${count}, 'sheet count ' + sheets.length);
    const node = p => g.nav.nodes.findIndex(n => n.distanceToSquared(p) < 0.01);
    for (const w of sheets) {
      const p = w.min.clone().lerp(w.max, 0.5).setY(w.min.y);
      check(Math.abs(g.col.groundHeightAt(p.x, p.z, 0.12, p.y, 0.1) - p.y) < 0.05, 'floating foot');
      for (const s of [-1, 1]) {
        const q = p.clone();
        q[w.t] += s * 0.72;
        check(!g.col.blocked(q, 0.5) && node(q.setY(q.y + 1)) >= 0, 'missing approach at ' + q.toArray());
      }
    }

    check(g.settings.bodyCam === ${id === 'docks'}, 'default or persisted setting');
    g.menu.show(true, 'settings');
    const toggle = document.querySelector('[data-act="bodyCam"]');
    if (!g.settings.bodyCam) toggle.click();
    g.menu.show(false);
    d.start('tdm', g.setting);
    d.god();
    await d.gun('ar');
    const p = g.player, input = g.input, cam = g.camera;
    const draw = g.renderer.render.bind(g.renderer);
    g.renderer.render = () => {};
    g.clock.getDelta = () => 1 / 60;
    const tick = n => { for (let i = 0; i < n; i++) g.frame() };
    check(g.weapon.theme === 'port' && p.bodyCam.port, 'port finish or camera');
    tick(30);
    check(p.tactical && g.tdm.ctxs.alpha.arena.tactical && g.tdm.ctxs.omega.arena.tactical, 'port pace');
    check(g.tdm.portShadows.mesh.count > 0 && g.tdm.bots.some(b => b.rig.feet), 'operator feet and shadows');
    const pace = document.querySelector('[data-act="portPace"]');
    pace.click();
    tick(1);
    check(!p.tactical && !g.tdm.ctxs.alpha.arena.tactical && !g.tdm.ctxs.omega.arena.tactical, 'classic pace');
    pace.click();
    tick(1);
    check(g.tdmHud.root.classList.contains('port-camera'), 'compact HUD');
    input.keys.add('Tab');
    tick(1);
    check(!g.tdmHud.root.classList.contains('port-camera'), 'scoreboard');
    input.keys.delete('Tab');
    for (const q of ['power', 'high', 'balanced']) {
      document.querySelector('[data-quality="' + q + '"]').click();
      tick(1);
      draw(g.elapsed);
      const r = g.renderer;
      check(g.settings.quality === q && r.contacts.enabled === (q !== 'power'), 'contact shading ' + q);
      check(!r.renderer.getContext().getError(), 'WebGL quality ' + q);
    }
    const at = (u, y, v) => p.pos.clone().set(x + u, y, z + v);
    const a = node(at(0, 1, -0.72)), b = node(at(0, 1, 0.72));
    const probe = (sight, pass) => {
      check(g.col.lineOfSight(at(-0.15, 1.65, 1), at(-0.15, 1.65, -1)) === sight, 'sight line');
      check(g.col.blocked(at(0, 0, 0), 0.35) !== pass, 'body clearance');
      check(g.nav.edges[a].includes(b) === pass, 'walking link');
      draw(g.elapsed);
      check(!g.renderer.renderer.getContext().getError(), 'WebGL error');
    };
    const shoot = (u, y) => {
      d.look(x + u, y, z);
      input.mouseDown = true;
      tick(1);
      input.mouseDown = false;
      tick(20);
    };
    d.tp(x, 0, z + 3.75, 0);
    // Keep bots from shooting the test sheet during the controlled sequence.
    g.rules.update = () => {};
    tick(45);
    check(cam.fov === 90 && Math.abs(cam.position.y - 1.43) < 0.01, 'chest pose');
    toggle.click();
    tick(26);
    check(cam.fov === 74 && Math.abs(cam.position.y - 1.65) < 0.01, 'standard pose');
    toggle.click();
    input.aimDown = true;
    tick(26);
    check(p.ads === 1 && Math.abs(cam.userData.barrel - .1216) < 1e-5 && cam.fov < 74, 'sights');
    const before = [p.yaw, p.pitch];
    input.mouseDX = 170;
    input.mouseDY = -50;
    tick(1);
    const target = cam.position.clone().set(...g.weapon.spec.ads.sight);
    g.weapon.gun.localToWorld(target).project(g.weapon.camera);
    check(Math.hypot(target.x - p.bodyCam.aimX, target.y - p.bodyCam.aimY) < 1e-6 && target.x > .02, 'off-axis red dot');
    [p.yaw, p.pitch] = before;
    tick(35);
    const backstop = g.col.add(x - 0.6, 0, z - 0.9, x + 0.6, 2.1, z - 0.8, 'concrete');
    let damage = 0;
    backstop.wreck = (_, dir, dmg) => { damage = dmg };
    shoot(-0.15, 1.65);
    g.col.remove(backstop);
    check(Math.abs(damage - 0.7 * g.weapon.spec.damage) < 0.001, 'damage behind the sheet');
    probe(false, false);
    const marks = () => g.fx.marks.some(m => m.holds && Math.abs(m.at.z - z) < 0.12);
    check(marks(), 'missing puncture');
    shoot(-0.15, 1.65);
    probe(true, false);
    check(!marks(), 'floating puncture');
    for (const u of [-0.45, -0.15, 0.15]) {
      shoot(u, 0.15);
      shoot(u, 0.15);
    }
    input.aimDown = false;
    p.yaw = p.pitch = 0;
    tick(40);
    probe(true, true);
    input.keys.add('KeyW');
    tick(90);
    input.keys.clear();
    check(p.pos.z < z - 0.35, 'walk through');
    const shots = g.stats.shots;
    check(shots === 8, 'trigger count');
    g.restart(false);
    d.lock();
    tick(32);
    probe(false, false);
    // Exhaustively check the paired navigation nodes, including upstairs and the barges.
    // Use the ordinary support/collision update after the real player-input case above.
    const links = sheets.map(w => {
      const p = w.min.clone().lerp(w.max, 0.5).setY(w.min.y);
      const indices = [-1, 1].map(s => {
        const q = p.clone(); q[w.t] += s * 0.72;
        return node(q.setY(q.y + 1));
      });
      return { w, p, a: indices[0], b: indices[1] };
    });
    const checkDoors = (open) => {
      for (const { p, a, b } of links) {
        check(g.nav.edges[a].includes(b) === open && g.nav.edges[b].includes(a) === open,
          'link ' + open + ' at ' + p.toArray());
        check(g.col.blocked(p, 0.45) !== open, 'opening ' + open + ' at ' + p.toArray());
      }
    };
    checkDoors(false);
    for (const { w, p } of links) {
      const q = p.clone().setY(p.y + 0.15);
      for (let i = 0; i < 3; ++i) {
        q[w.ua] = w.min[w.ua] + w.cu * (i + 0.5);
        g.destruction.roundHit(w, q, 25);
      }
    }
    tick(34);
    checkDoors(true);
    g.restart(false);
    d.lock();
    tick(32);
    checkDoors(false);
    return { sheets: sheets.length, shots, damage, walkedThrough: true, allLinks: true, reset: true };
  `));
  console.log(id, result);
}
done(0);
