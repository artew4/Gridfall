import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { AudioEngine } from '../../audio/AudioEngine';
import { PlayerUnit } from '../../combat/PlayerUnit';
import { newUid } from '../../combat/Team';
import { Player } from '../../player/Player';
import { CollisionWorld } from '../../world/Collision';
import { ARENA } from './ArenaCtx';
import { PlayerSense } from './PlayerSense';
import { Sensing, type SenseAgent } from './Sensing';

function setup(enabled = true) {
  const col = new CollisionWorld();
  const player = new Player(col, {} as AudioEngine);
  player.reset(0, 0, 0);
  player.bodyCam.enabled = enabled;
  const unit = new PlayerUnit(player);
  const camera = new Vector3(0, 1.43, 0);
  const human = new PlayerSense(unit, camera);
  const bot: SenseAgent = {
    self: {
      uid: newUid(), team: 'omega', name: 'Guard', isPlayer: false, pos: new Vector3(0, 0, -20), vel: new Vector3(),
      yaw: 0, crouch: 0, alive: true, radius: 0.45, headY: 1.7, chestY: 1.3, hpFrac: 1,
      reloading: false, pressureT: -Infinity, facing: (v) => v.set(0, 1), hurt: () => false,
    },
    seen: new Map(), alert: new Map(), target: unit, onSight() {},
  };
  const sensing = new Sensing((a, b) => col.lineOfSight(a, b));
  const update = (now: number, viewers: SenseAgent[] = [bot, human]) =>
    sensing.update(now, viewers, (viewer) => viewer === human ? [bot.self] : [unit], () => false);
  return { col, unit, human, bot, sensing, camera, update };
}

describe('human spotting from the chest camera', () => {
  it('a low wall hides the target until the player lifts the sights, without exposing a taller body', () => {
    const { col, unit, human, bot, camera, update } = setup();
    col.add(-2, 0, -1.2, 2, 1.5, -1);
    update(0, [human]);
    expect(human.seen.get(bot.self.uid)?.vis).toBe(false);
    camera.y = 1.65;
    update(ARENA.spot.every);
    expect(human.seen.get(bot.self.uid)?.vis).toBe(true);
    expect(bot.seen.get(unit.uid)?.vis).toBe(false);
    expect(unit.headY).toBe(1.4);
  });

  it.each([true, false])('keeps the two sight lines separate at a corner (bot first = %s)', (botFirst) => {
    const { col, unit, human, bot, camera, sensing, update } = setup();
    camera.x = 0.03;
    col.add(0.01, 0, -1.2, 2, 3, -1);
    update(0, [botFirst ? bot : human]);
    update(0.01, [botFirst ? human : bot]);
    expect(bot.seen.get(unit.uid)?.vis).toBe(true);
    expect(human.seen.get(bot.self.uid)?.vis).toBe(false);
    expect(sensing.stats.cacheHits).toBe(0);
    expect(sensing.stats.rays).toBe(3);
  });

  it('uses the moving lens for fog and concealment, within the shared ray budget', () => {
    const { human, bot, sensing, camera, update } = setup();
    const fog: Vector3[] = [], foliage: Vector3[] = [];
    sensing.fog = (eye) => { fog.push(eye.clone()); return 0; };
    sensing.hidden = (eye) => { foliage.push(eye.clone()); return false; };
    sensing.rays = 1;
    update(0);
    expect(human.seen.get(bot.self.uid)?.at).toBe(-Infinity);
    expect(sensing.stats.deferred).toBe(1);
    camera.set(-0.02, 0.93, 0.015);
    update(0.016);
    expect(fog.at(-1)).toEqual(camera);
    expect(foliage.at(-1)).toEqual(camera);
    expect(human.seen.get(bot.self.uid)?.vis).toBe(true);
    expect(sensing.stats.maxRays).toBe(1);
  });

  it('keeps the single symmetric ray for the standard camera', () => {
    const { sensing, update } = setup(false);
    update(0);
    expect(sensing.stats.rays).toBe(1);
    expect(sensing.stats.cacheHits).toBe(1);
  });
});
