import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../audio/AudioEngine';
import { Game } from '../core/Game';
import { portPace } from '../combat/PortPace';
import { Input } from '../core/Input';
import { Renderer } from '../core/Renderer';
import { ARMORY } from '../entities/weapons/armory';
import { RAM_LAUNCHER } from '../entities/weapons/rpg';
import { loadSettings, saveSettings } from '../ui/Settings';
import { CollisionWorld } from '../world/Collision';
import { projectMarker } from './BodyCam';
import { Player } from './Player';
import { viewBasis } from './Recoil';
import { Weapon } from './Weapon';

// The level registry eagerly builds canvas textures. This range has just a floor.
vi.mock('../levels/registry', () => ({}));
vi.mock('../world/Textures', async (original) => ({
  ...await original<typeof import('../world/Textures')>(),
  makeAmmoDisplay: () => ({ texture: new THREE.Texture(), draw() {} }),
  flashTexture: () => new THREE.Texture(),
}));

const noop = () => {};
const audio = {
  footstep: noop, land: noop, slide: noop, gunshot: noop, dryFire: noop, reload: noop, pump: noop,
  updateListener: noop, update: noop, hitSurface: noop,
} as unknown as AudioEngine;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function setup(enabled = true, port = false) {
  const col = new CollisionWorld();
  col.add(-50, -1, -50, 50, 0, 50);
  const p = new Player(col, audio);
  p.reset(0, 0, 0);
  p.bodyCam.enabled = enabled;
  p.bodyCam.port = port;
  const cam = new THREE.PerspectiveCamera(74, 16 / 9, 0.05, 500);
  const input: Input = Object.assign(Object.create(Input.prototype), {
    locked: true, keys: new Set<string>(), pressed: new Set<string>(), mouseDX: 0, mouseDY: 0,
  });
  const renderer: Renderer = Object.assign(Object.create(Renderer.prototype), {
    pipeline: 'v4', look: { grade: { port } },
    camera: cam, grade: { uniforms: { uBarrel: { value: 0 }, uSweep: { value: new THREE.Vector2() } } }, render: noop,
  });
  let t = 0;
  const step = (dt = 1 / 60) => {
    t += dt;
    p.update(dt, input, true, t);
    p.applyCamera(cam, t, dt, 0.72);
    renderer.setBodyCam(p.bodyCam.lensWeight);
    input.endFrame();
  };
  return { col, p, cam, input, renderer, step };
}

describe('body camera', () => {
  it('is opt-in, keeps old settings, persists and rejects malformed flags', () => {
    let raw = '{"music":34}';
    vi.stubGlobal('localStorage', {
      getItem: () => raw,
      setItem: (key: string, value: string) => {
        expect(key).toBe('gridfall.settings');
        raw = value;
      },
    });
    expect(loadSettings()).toMatchObject({ bodyCam: false, portPace: true, music: 34 });
    saveSettings({ ...loadSettings(), bodyCam: true, portPace: false });
    expect(loadSettings()).toMatchObject({ bodyCam: true, portPace: false, music: 34 });
    raw = '{"bodyCam":"false","portPace":0}';
    expect(loadSettings()).toMatchObject({ bodyCam: false, portPace: true });
  });

  it.each([false, true])('starts on the intro eye, eases lower and wider, and clears on toggle, death or reset (port = %s)', (port) => {
    const { p, cam, step } = setup(true, port);
    step(0);
    expect(cam.position.y).toBe(p.eyeY);
    expect(cam.fov).toBe(74);
    for (let i = 0; i < 30; i++) step();
    expect(cam.position.y).toBeCloseTo(1.43, 2);
    expect(cam.fov).toBe(90);
    expect(cam.userData.barrel).toBe(port ? 0.32 : 0.24);
    p.bodyCam.enabled = false;
    for (let i = 0; i < 30; i++) step();
    expect(cam.position.y).toBe(p.eyeY);
    expect(cam.fov).toBe(74);
    expect(cam.userData.barrel).toBe(0);
    p.bodyCam.enabled = true;
    for (let i = 0; i < 30; i++) step();
    p.alive = false;
    step();
    expect(p.bodyCam.blend).toBe(0);
    p.reset(7, 9, 1, 4);
    expect(p.bodyCam.port).toBe(port);
    p.applyCamera(cam, 10, 0);
    expect(cam.position.toArray()).toEqual([7, 5.65, 9]);
    expect(cam.rotation.z).toBe(0);
  });

  it('leans into a turn the same at 30, 60 and 144 FPS without delaying mouse look', () => {
    const rolls = [30, 60, 144].map((fps) => {
      const { p, cam, input, step } = setup();
      for (let i = 0; i < fps / 2; i++) {
        input.mouseDX = 1000 / fps;
        step(1 / fps);
      }
      expect(cam.rotation.y).toBeCloseTo(-1.1, 9);
      expect(cam.rotation.z).toBeLessThan(-0.01);
      const roll = cam.rotation.z;
      for (let i = 0; i < fps / 2; i++) step(1 / fps);
      expect(Math.abs(cam.rotation.z)).toBeLessThan(0.0001);
      expect(p.yaw).toBe(cam.rotation.y);
      return roll;
    });
    for (const roll of rolls) expect(roll).toBeCloseTo(rolls[0], 9);
  });

  it.each([false, true])('leaves the body and window traversal unchanged and the lens below the lintel (port = %s)', (port) => {
    const walk = (enabled: boolean) => {
      const { p, cam, input, step, col } = setup(enabled, port);
      col.add(-3, 0, -1.1, 3, 1, -0.8);
      col.add(-3, 1.9, -1.1, 3, 3, -0.8);
      for (let i = 0; i < 30; i++) step();
      input.keys.add('KeyW');
      input.pressed.add('Space');
      let through = 0;
      for (let i = 0; i < 100; i++) {
        step();
        if (p.mantling && p.pos.z < -0.75 && p.pos.z > -1.15) {
          expect(cam.position.y).toBeLessThan(1.9);
          expect(cam.position.y).toBeGreaterThan(1);
          through++;
        }
      }
      expect(through).toBeGreaterThan(0);
      return p.pos;
    };
    expect(walk(true)).toEqual(walk(false));
  });

  it.each([false, true])('inverts the lens at all aspects and skips raw output (port = %s)', (port) => {
    const { renderer, cam } = setup(true, port);
    renderer.setBodyCam(1);
    const k = renderer.grade.uniforms.uBarrel.value;
    for (const a of [9 / 16, 1, 16 / 9, 21 / 9]) {
      cam.aspect = a;
      cam.updateProjectionMatrix();
      for (const [x, y] of [[0, 0], [1, -1], [0.8, 0.45], [-0.5, 0.9]]) {
        const r2 = (x * x * a * a + y * y) / (1 + a * a);
        const f = 1 / Math.sqrt(1 + k * (1 - r2));
        const world = new THREE.Vector3(x * f, y * f, 0.8).unproject(cam);
        const screen = projectMarker(world, cam);
        expect(screen.distanceTo(new THREE.Vector3(x, y, 0.8))).toBeLessThan(1e-9);
      }
    }
    renderer.pipeline = 'raw';
    renderer.setBodyCam(1);
    expect(cam.userData.barrel).toBe(0);
  });

  it.each([false, true])('steadies every sight on the shot axis while moving mid-kick (port = %s)', (port) => {
    for (const spec of [...Object.values(ARMORY).map((w) => w.spec), RAM_LAUNCHER]) {
      const { p, cam, input, step } = setup(true, port);
      const gun = new Weapon(new THREE.Scene(), new THREE.PerspectiveCamera(58, cam.aspect, 0.01, 10), audio, spec);
      gun.raiseTarget = 1;
      p.gun = spec.handling;
      input.keys.add('KeyD');
      for (let i = 0; i < 70; i++) {
        p.aimWant = i > 40;
        input.mouseDX = 6;
        step();
        gun.update(1 / 60, p, 6, 8, i / 60);
      }
      expect(gun.tryFire()).toBe(true);
      p.recoil.fire(spec.recoil, 0.45);
      step();
      gun.update(1 / 60, p, 6, 8, 1.2);
      expect(p.ads).toBe(1);
      expect(cam.userData.barrel).toBeCloseTo(port ? 0.1216 : 0, 9);
      expect(Math.abs(cam.rotation.z)).toBeLessThan(port ? 0.025 : 1e-9);
      expect(cam.position.y).toBe(p.eyeY);
      const sight = gun.gun.localToWorld(new THREE.Vector3(...spec.ads.sight)).project(gun.camera);
      const ray = new THREE.Vector3();
      viewBasis(p.viewPitch(1.2), p.viewYaw(1.2), ray);
      const target = ray.multiplyScalar(20).add(cam.position).project(cam);
      expect(Math.hypot(target.x - sight.x, target.y - sight.y)).toBeLessThan(1e-9);
      expect(Math.hypot(sight.x, sight.y)).toBeLessThan(port ? 0.09 : 1e-9);
      if (port) expect(sight.x).toBeGreaterThan(0.001);
    }
  });
});

function portRange(fps: number, spec = ARMORY.ar.spec) {
  const { p, cam, col, input, step } = setup(true, true);
  const gun = new Weapon(new THREE.Scene(), new THREE.PerspectiveCamera(58, cam.aspect, 0.01, 10), audio, spec);
  p.gun = spec.handling;
  gun.raiseTarget = 1;
  let time = 0;
  const frame = (dx = 0, dy = 0) => {
    input.mouseDX = dx;
    input.mouseDY = dy;
    step(1 / fps);
    time += 1 / fps;
    gun.update(1 / fps, p, dx, dy, time);
  };
  for (let i = 0; i < fps; i++) frame();
  return { p, cam, col, input, gun, frame };
}

describe('port chest mount', () => {
  it('draws the muzzle in near a wall, leaves the sight usable and extends again in the open', () => {
    const { p, col, gun, frame } = portRange(60);
    const rest = gun.root.rotation.x;
    const wall = col.add(-1, 0, -.49, 1, 2, -.42);
    for (let i = 0; i < 30; i++) frame();
    expect(p.bodyCam.clearance).toBeCloseTo(.42, 4);
    expect(gun.root.rotation.x).toBeLessThan(rest - .2);
    p.aimWant = true;
    for (let i = 0; i < 25; i++) frame();
    const sight = gun.gun.localToWorld(new THREE.Vector3(...gun.spec.ads.sight)).project(gun.camera);
    expect(sight.y).toBeCloseTo(p.bodyCam.aimY, 9);
    p.aimWant = false;
    col.remove(wall);
    for (let i = 0; i < 45; i++) frame();
    expect(gun.root.rotation.x).toBeCloseTo(rest, 2);
  });

  it.each([9/16, 1, 16/9, 21/9])('keeps the dot on the gameplay ray during sudden turns at aspect %f', (aspect) => {
    const { p, gun, cam, frame } = portRange(60);
    gun.camera.aspect = cam.aspect = aspect;
    gun.setSpec(ARMORY.ar.spec, 'port');
    p.aimWant = true;
    for (let i = 0; i < 30; i++) frame();
    for (const [x, y] of [[420, 120], [130, -70], [-980, -850], [520, 2000], [0, 0]]) {
      frame(x, y);
      const axis = new THREE.Vector3();
      viewBasis(p.viewPitch(0), p.viewYaw(0), axis);
      const target = axis.multiplyScalar(10).add(cam.position).project(cam);
      const glass = gun.gun.localToWorld(new THREE.Vector3(...gun.spec.ads.sight)).project(gun.camera);
      expect(Math.hypot(target.x - glass.x, target.y - glass.y)).toBeLessThan(1e-8);
      expect(Math.abs(p.bodyCam.mountYaw)).toBeLessThan(.11);
      expect(Math.abs(p.bodyCam.mountPitch)).toBeLessThan(.08);
    }
  });

  it('seats a partial reload without racking, racks once on empty and restores the cached grip', () => {
    const { gun, frame } = portRange(60);
    const sounds = vi.spyOn(audio, 'reload');
    for (const ammo of [4, 0]) {
      gun.setSpec(ARMORY.ar.spec, 'port');
      gun.ammo = ammo;
      gun.startReload();
      sounds.mockClear();
      for (let i = 0; i < 150; i++) frame();
      expect(sounds.mock.calls.map(c => c[0])).toEqual(ammo ? ['out', 'in'] : ['out', 'in', 'rack']);
      expect(gun.ammo).toBe(gun.spec.mag);
      expect(gun.reloading).toBe(false);
      expect(gun.gun.getObjectsByProperty('name', 'support-hand')).toHaveLength(1);
      gun.setSpec(ARMORY.shotgun.spec);
    }
  });

  it.each([30, 60, 144])('ejects just one spent hull on the pump stroke at %i FPS', (fps) => {
    const { gun, frame } = portRange(fps, ARMORY.shotgun.spec);
    gun.setSpec(ARMORY.shotgun.spec, 'port');
    let time = 0;
    const ejected: number[] = [];
    gun.onPumpEject = () => ejected.push(time);
    gun.ammo = 1;
    expect(gun.tryFire()).toBe(true);
    for (let i = 1; i <= 5 * fps; i++) {
      time = i / fps;
      frame();
    }
    expect(gun.ammo).toBe(gun.spec.mag);
    expect(ejected).toHaveLength(1);
    expect(ejected[0]).toBeGreaterThan(.27);
    expect(ejected[0]).toBeLessThan(.33);
  });

  it('moves aim first and catches the chest up at the same rate at 30, 60 and 144 FPS', () => {
    const turns = [30, 60, 144].map((fps) => {
      const { p, cam, gun, frame } = portRange(fps);
      const rest = gun.root.rotation.clone();
      for (let i = 0; i < fps / 2; i++) frame(1000 / fps, -500 / fps);
      expect(p.yaw).toBeCloseTo(-1.1, 9);
      expect(p.pitch).toBeCloseTo(0.55, 9);
      expect(cam.rotation.y - p.yaw).toBeGreaterThan(0.15);
      expect(cam.rotation.y - p.yaw).toBeLessThan(0.29);
      expect(p.pitch - cam.rotation.x).toBeGreaterThan(0.075);
      expect(p.pitch - cam.rotation.x).toBeLessThan(0.2);
      expect(gun.root.rotation.y - rest.y).toBeLessThan(-0.05);
      expect(gun.root.rotation.x - rest.x).toBeGreaterThan(0.025);
      const pose = [cam.rotation.y, cam.rotation.x, cam.rotation.z, gun.root.rotation.x, gun.root.rotation.y, ...gun.root.position.toArray()];
      for (let i = 0; i < fps; i++) frame();
      expect(cam.rotation.y).toBeCloseTo(p.yaw, 4);
      expect(cam.rotation.x).toBeCloseTo(p.pitch, 2);
      expect(gun.root.rotation.x).toBeCloseTo(rest.x, 2);
      expect(gun.root.rotation.y).toBeCloseTo(rest.y, 4);
      return pose;
    });
    for (const pose of turns) pose.forEach((v, i) => expect(v).toBeCloseTo(turns[0][i], 9));
  });

  it.each([30, 60, 144])('loads the grip at launch, reverses on braking and damps out against a wall at %i FPS', (fps) => {
    const { cam, p, col, input, frame } = portRange(fps);
    input.keys.add('KeyW').add('ShiftLeft');
    let start = 0, stop = 0, low = Infinity, high = -Infinity, roll = 0;
    for (let i = 0; i < fps; i++) {
      frame();
      start = Math.max(start, p.bodyCam.handZ);
      low = Math.min(low, cam.position.y);
      high = Math.max(high, cam.position.y);
      roll = Math.max(roll, Math.abs(cam.rotation.z));
    }
    expect(start).toBeGreaterThan(0.02);
    expect(high - low).toBeGreaterThan(0.055);
    expect(high - low).toBeLessThan(0.085);
    expect(roll).toBeGreaterThan(0.02);
    expect(roll).toBeLessThan(0.032);
    input.keys.clear();
    for (let i = 0; i < fps; i++) {
      frame();
      stop = Math.min(stop, p.bodyCam.handZ);
    }
    expect(stop).toBeLessThan(-0.02);
    expect(p.bodyCam.handZ).toBeCloseTo(0, 4);
    col.add(-2, 0, p.pos.z - 1.1, 2, 3, p.pos.z - 1);
    input.keys.add('KeyW');
    for (let i = 0; i < fps; i++) frame();
    expect(p.moveAmount).toBeGreaterThan(0.8);
    expect(p.bodyCam.stride).toBeCloseTo(0, 4);
    expect(p.bodyCam.handZ).toBeCloseTo(0, 4);
  });

  it.each([30, 60, 144])('changes grip with stance, dips on touchdown and returns to a breathing rest at %i FPS', (fps) => {
    const { cam, p, input, frame } = portRange(fps);
    input.keys.add('KeyC');
    for (let i = 0; i < Math.round(0.1 * fps); i++) frame();
    expect(p.bodyCam.handPitch).toBeGreaterThan(0.02);
    for (let i = 0; i < fps; i++) frame();
    expect(cam.position.y).toBeCloseTo(1.08 - 0.22 * 2 / 3, 2);
    input.keys.clear();
    for (let i = 0; i < Math.round(0.1 * fps); i++) frame();
    expect(p.bodyCam.handPitch).toBeLessThan(-0.02);
    for (let i = 0; i < fps; i++) frame();
    input.pressed.add('Space');
    let drop = 0, pitch = 0;
    for (let i = 0; i < fps; i++) {
      frame();
      if (!p.onGround) continue;
      drop = Math.max(drop, p.eyeY - cam.position.y - 0.22);
      pitch = Math.min(pitch, p.bodyCam.handPitch);
    }
    expect(drop).toBeGreaterThan(0.015);
    expect(drop).toBeLessThan(0.04);
    expect(pitch).toBeLessThan(-0.04);
    for (let i = 0; i < fps; i++) frame();
    expect(p.bodyCam.handPitch).toBeCloseTo(0, 6);
    expect(cam.position.y).toBeCloseTo(1.43, 2);
    expect(cam.fov).toBe(90);
  });

  it('gives the rifle a bounded rearward kick, then a smaller rebound and full recovery', () => {
    const shots = [30, 60, 144].map((fps) => {
      const { gun, frame } = portRange(fps);
      expect(gun.tryFire()).toBe(true);
      let peak = 0, rebound = 0;
      for (let i = 0; i < fps / 2; i++) {
        frame();
        peak = Math.max(peak, gun.gun.position.z);
        if (i + 1 === fps / 6) rebound = gun.gun.position.z;
      }
      expect(peak).toBeGreaterThan(0.027);
      expect(peak).toBeLessThan(0.034);
      expect(rebound).toBeLessThan(0);
      expect(gun.gun.position.z).toBeCloseTo(0, 5);
      return { peak, rebound };
    });
    for (const { peak, rebound } of shots) {
      expect(Math.abs(peak - shots[0].peak)).toBeLessThan(0.001);
      expect(rebound).toBeCloseTo(shots[0].rebound, 9);
    }
  });

  it('keeps the muzzle in frame and the sights beyond the near plane through a running turn', () => {
    for (const spec of [...Object.values(ARMORY).map((w) => w.spec), RAM_LAUNCHER]) {
      const { gun, input, frame } = portRange(60, spec);
      input.keys.add('KeyW').add('ShiftLeft');
      let outer = 0, nearest = Infinity;
      for (let i = 0; i < 120; i++) {
        frame(30 * Math.sin(i / 10), 20 * Math.cos(i / 6));
        const muzzle = gun.gun.localToWorld(new THREE.Vector3(...spec.flash.at)).project(gun.camera);
        const sight = gun.gun.localToWorld(new THREE.Vector3(...spec.ads.sight));
        nearest = Math.min(nearest, -sight.z);
        outer = Math.max(outer, Math.abs(muzzle.x), Math.abs(muzzle.y));
      }
      expect(nearest).toBeGreaterThan(gun.camera.near + 0.1);
      expect(outer).toBeLessThan(0.95);
    }
  });

  it('updates the two weapon lights in camera space and restores their authored directions on a map change', () => {
    const { gun } = portRange(60);
    const [key, rim] = gun.scene.children.filter((o) => o instanceof THREE.DirectionalLight);
    const a = key.position.clone(), b = rim.position.clone();
    const sun = new THREE.Vector3(3, -4, 0), bounce = new THREE.Vector3(0, 0, 2);
    gun.setLightDirections(sun, bounce);
    expect(key.position).toEqual(sun.clone().normalize());
    expect(rim.position).toEqual(bounce.clone().normalize());
    expect(sun.length()).toBe(5);
    expect(bounce.length()).toBe(2);
    gun.setLights(null);
    expect(key.position).toEqual(a);
    expect(rim.position).toEqual(b);
  });
});

describe('port pace', () => {
  it('restricts the default change to team matches on the ports', () => {
    for (const map of ['docks', 'oldport', 'desert', 'jungle', 'tokyo', 'maglev', 'neonblock', 'crashsite', 'favelas']) {
      expect(portPace(map, 'tdm', true)).toBe(map === 'docks' || map === 'oldport');
      expect(portPace(map, 'tdm', false)).toBe(false);
      expect(portPace(map, 'story', true)).toBe(false);
      expect(portPace(map, 'arcade', true)).toBe(false);
    }
  });

  it.each([30, 60, 144])('keeps sprint, stamina and slide usable at the slower pace at %i FPS', (fps) => {
    const { p, input, step } = setup(false, true);
    p.tactical = true;
    input.keys.add('KeyW');
    for (let i = 0; i < fps; i++) step(1 / fps);
    expect(-p.vel.z).toBeCloseTo(3.3 * p.gun.move, 3);
    input.keys.add('ShiftLeft');
    for (let i = 0; i < fps; i++) step(1 / fps);
    expect(-p.vel.z).toBeCloseTo(5.616 * p.gun.move, 3);
    expect(p.stamina.frac).toBeLessThan(1);
    input.pressed.add('KeyC');
    step(1 / fps);
    expect(p.sliding).toBe(true);
    input.keys.clear();
    for (let i = 0; i < 2 * fps; i++) step(1 / fps);
    expect(p.sliding).toBe(false);
    p.tactical = false;
    input.pressed.add('KeyC'); // The slide ends in a crouch.
    input.keys.add('KeyW');
    for (let i = 0; i < fps; i++) step(1 / fps);
    expect(-p.vel.z).toBeCloseTo(5 * p.gun.move, 3);
  });
});

// Run Game.frame with real camera, collision, player and weapon. No WebGL or DOM.
function firingRange(bodyCam: boolean, port = false) {
  const { p, input, cam, renderer, col } = setup(bodyCam, port);
  const gun = new Weapon(new THREE.Scene(), new THREE.PerspectiveCamera(58, cam.aspect, 0.01, 10), audio, ARMORY.smg.spec);
  p.gun = gun.spec.handling;
  gun.raiseTarget = 1;
  const shot = vi.fn<(p: THREE.Vector3) => void>();
  const tracer = vi.fn<(p: THREE.Vector3, end: THREE.Vector3) => void>();
  const dt = 1 / 60;
  const game: { frame(): void } = Object.assign(Object.create(Game.prototype), {
    state: 'play', settings: { bodyCam }, audio, input, renderer, col, camera: cam, player: p, weapon: gun,
    clock: { update: noop, getDelta: () => dt }, timeScale: 1, elapsed: 0, time: {}, ctx: { enemies: [] },
    stats: { shots: 0 }, waves: { squad: { player: { facing: new THREE.Vector2() } } },
    rules: { onGunshot: shot, update: noop }, muzzleLight: new THREE.PointLight(),
    fx: { tracer, muzzleSmoke: noop, ejectShell: noop, impact: noop },
    safety: { update: noop }, projectiles: { update: noop }, interactives: { update: noop }, barkView: { update: noop },
    updateZone: noop, updateWorld: noop, updateMusic: noop, adaptQuality: noop,
    hud: {
      root: { classList: { toggle: noop } }, setHealth: noop, setStamina: noop, setAmmo: noop, setGrenades: noop,
      setArmed: noop, setWave: noop, setSpread: noop, setAim: noop, update: noop,
    },
  });
  for (let i = 0; i < 30; i++) game.frame();
  return { game, gun, cam, input, p, shot, tracer, dt };
}

describe('firing frame', () => {
  it('leaves the ordinary view, weapon pose and shot timing identical on a port map with the mode disabled', () => {
    const plain = firingRange(false, false), port = firingRange(false, true);
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    for (let i = 0; i < 60; i++) {
      for (const { input, game } of [plain, port]) {
        input.mouseDX = 12;
        input.mouseDY = -3;
        input.mouseDown = i % 10 === 0;
        input.keys.add('KeyW');
        if (i === 8) input.pressed.add('Space');
        game.frame();
      }
      expect(port.cam.matrixWorld.elements).toEqual(plain.cam.matrixWorld.elements);
      expect(port.cam.fov).toBe(plain.cam.fov);
      port.gun.root.updateMatrixWorld();
      plain.gun.root.updateMatrixWorld();
      expect(port.gun.gun.matrixWorld.elements).toEqual(plain.gun.gun.matrixWorld.elements);
      expect(port.gun.ammo).toBe(plain.gun.ammo);
    }
  });

  it.each([[false, false], [true, false], [false, true], [true, true]])('takes the current origin and flash after a large mouse turn (bodyCam = %s, port = %s)', (enabled, port) => {
    const { game, gun, cam, input, shot, tracer, p } = firingRange(enabled, port);
    vi.spyOn(Math, 'random').mockReturnValue(0); // zero spread
    const old = cam.position.clone();
    input.keys.add('KeyW');
    input.mouseDown = true;
    input.mouseDX = 144;
    input.mouseDY = -40;
    const axis = new THREE.Vector3();
    shot.mockImplementationOnce(() => viewBasis(p.viewPitch(0), p.viewYaw(0), axis));
    game.frame();
    const origin = shot.mock.calls[0][0];
    expect(origin.distanceTo(old)).toBeGreaterThan(0.01);
    expect(origin.distanceTo(cam.position)).toBeLessThan(1e-9);
    const [muzzle, end] = tracer.mock.calls[0];
    const dir = end.clone().sub(origin).normalize();
    expect(dir.distanceTo(axis)).toBeLessThan(1e-9);
    const offset = dir.distanceTo(cam.getWorldDirection(new THREE.Vector3()));
    if (enabled && port) expect(offset).toBeGreaterThan(0.15);
    else expect(offset).toBeLessThan(1e-9);
    const flash = gun.gun.localToWorld(new THREE.Vector3(...gun.spec.flash.at)).project(gun.camera);
    const effect = muzzle.clone().project(cam);
    expect(Math.hypot(effect.x - flash.x, effect.y - flash.y)).toBeLessThan(1e-9);
    expect(cam.fov).toBeCloseTo((enabled ? 90 : 74) + (enabled && port ? 0 : gun.spec.recoil.fov), 9);
    expect(p.recoil.pitch).toBe(0);
    game.frame();
    expect(p.recoil.pitch).toBeGreaterThan(0);
  });

  it('keeps the original trigger, cooldown, bloom and automatic reload cadence', () => {
    const { game, gun, input, p, dt, shot } = firingRange(true, true);
    const reference = new Weapon(new THREE.Scene(), new THREE.PerspectiveCamera(), audio, gun.spec);
    reference.raiseTarget = 1;
    for (let i = 0; i < 30; i++) reference.update(dt, p, 0, 0, i * dt);
    input.mouseDown = true;
    let shots = 0;
    for (let i = 0; i < 300; i++) {
      if (reference.tryFire()) shots++;
      reference.update(dt, p, 0, 0, i * dt);
      game.frame();
      expect(shot).toHaveBeenCalledTimes(shots);
      expect(gun.ammo).toBe(reference.ammo);
      expect(gun.bloom).toBe(reference.bloom);
      expect(gun.reloading).toBe(reference.reloading);
    }
    expect(shots).toBeGreaterThan(gun.spec.mag);
  });
});
