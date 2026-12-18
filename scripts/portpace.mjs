/*
  Run npm run dev, then GPU=1 node scripts/portpace.mjs (URL, PORT and CHROME optional).
  Compare the two pace settings with the same scripted player and initial seeds.
  Each case is a fresh page, a live match and 60 seconds of simulation at 30 Hz.
  This measures the match as a whole. Projectiles include individual pellets.
  PAIRS=1 runs five 90-second Tactical trials per map and team mode instead.
*/
import { openChrome, page } from './lib/cdp.mjs';

const { open, ev, done } = await openChrome({ port: Number(process.env.PORT ?? 9685) });
const base = process.env.URL ?? 'http://localhost:5173/';
const runs = [];
const pairsOnly = process.env.PAIRS === '1';
for (const map of ['docks', 'oldport']) {
  for (const seed of pairsOnly ? [811, 321, 477, 1407, 217] : [811, 321, 477]) {
    for (const [mode, tactical] of pairsOnly ? [['deathmatch', true], ['breakthrough', true]] : [['deathmatch', false], ['deathmatch', true]]) {
      await open(base + '?setting=' + map + '&mode=tdm&bodycam=1');
      const run = await ev(page(`
        const g = __game, dev = __dev;
        g.renderer.renderer.setAnimationLoop(null);
        let s = ${seed};
        Math.random = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
        g.settings.portPace = ${tactical};
        document.querySelector('[data-act="play"]').click();
        document.querySelector('[data-mode="${mode === 'deathmatch' ? 'tdm' : mode}"]').click();
        dev.start('tdm', g.setting);
        if (g.tdm.rules.mode !== '${mode}') throw Error('Wrong mode ' + g.tdm.rules.mode);
        dev.god();
        dev.lock();
        await dev.gun('ar');
        g.renderer.render = () => {};
        g.adaptQuality = () => {};
        g.clock.getDelta = () => 1/30;
        const start = g.projectiles.stats.fired;
        let first = null, speed = 0, samples = 0, running = 0;
        for (let frame = 0; frame < ${pairsOnly ? 2700 : 1800} && !g.tdm.winner; ++frame) {
          g.frame();
          if (first === null && g.projectiles.stats.fired > start) first = (frame + 1) / 30;
          if (frame % 6) continue;
          for (const bot of g.tdm.bots) {
            if (!bot.alive) continue;
            const v = Math.hypot(bot.vel.x, bot.vel.z);
            speed += v;
            samples++;
            if (v > 4) running++;
          }
        }
        const { portCover: cover, portWalls: walls, portPairs: pairs } = g.tdm.arenaStats;
        if (g.setting !== '${map}' || g.player.tactical !== ${tactical} ||
            !samples || !first || !g.tdm.kills.length || g.tdm.friendlyDamage) throw Error('Invalid run on ${map}');
        if (!g.player.tactical && Object.values({ ...cover, ...walls, ...pairs }).some(Boolean)) throw Error('Port tactics in Classic');
        if (pairs.covering > pairs.formed || pairs.formed > walls.attempts ||
            pairs.through > pairs.covering || pairs.through > walls.crossed) throw Error('Inconsistent pair counters');
        if (pairs.cutShots + pairs.entryShots > pairs.guardShots ||
            pairs.both > Math.min(pairs.covering, pairs.cutShots, pairs.entryShots) ||
            pairs.bothThrough > Math.min(pairs.both, pairs.through) ||
            Math.max(pairs.cutShots, pairs.entryShots) > 4 * pairs.covering) throw Error('Inconsistent guard fire');
        if (cover.returns > cover.peeks || cover.peeks > cover.taken || walls.suppressionShots > walls.bursts * 3 ||
            walls.crossed > walls.attempts || walls.opened > walls.attempts) throw Error('Inconsistent counters');
        return {
          map: g.setting, seed: ${seed}, tactical: g.player.tactical,
          speed: speed / samples, above4: running / samples, first,
          rounds: g.projectiles.stats.fired - start, kills: g.tdm.kills.length,
          cover, walls, pairs, mode: g.tdm.rules.mode, friendlyDamage: g.tdm.friendlyDamage, drops: g.projectiles.stats.dropped,
        };
      `));
      console.log(JSON.stringify(run));
      runs.push(run);
    }
  }
}

for (const map of ['docks', 'oldport', 'combined']) {
  for (const mode of new Set(runs.map(r => r.mode))) for (const tactical of [false, true]) {
    const group = runs.filter(r => (map === 'combined' || r.map === map) && r.tactical === tactical && r.mode === mode);
    if (!group.length) continue;
    const mean = key => +(group.reduce((sum, r) => sum + r[key], 0) / group.length).toFixed(3);
    console.log(map, mode, tactical ? 'tactical' : 'classic',
      JSON.stringify(Object.fromEntries(['speed', 'above4', 'first', 'rounds', 'kills'].map(k => [k, mean(k)]))));
    if (tactical) for (const key of ['cover', 'walls', 'pairs']) {
      const sums = Object.keys(group[0][key]).map(k => [k, group.reduce((s, r) => s + r[key][k], 0)]);
      console.log(map, mode, key, JSON.stringify(Object.fromEntries(sums)));
    }
  }
}
done(0);
