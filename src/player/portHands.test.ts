import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { WeaponSpec } from '../entities/types';
import { ARMORY, ARMORY_ORDER } from '../entities/weapons/armory';
import { hit, readGlb } from '../entities/weapons/glbRead';
import { RAM_LAUNCHER } from '../entities/weapons/rpg';
import { gunMats } from '../entities/weapons/theme';
import { PortHands } from './PortHands';

const guns = ARMORY_ORDER.map(id => ARMORY[id].spec);
const magazines = guns.filter(spec => !spec.perRound);

function build(spec: WeaponSpec) {
  const root = new THREE.Group(), gun = new THREE.Group(), slide = new THREE.Group(), mag = new THREE.Group();
  root.add(gun);
  const mats = gunMats('port');
  spec.build({ gun, slide, mag, display: new THREE.Texture(), mats });
  const rig = new PortHands(spec, gun, slide, mag, mats);
  const part = (name: string) => gun.getObjectByName(name) as THREE.Mesh;
  const left = part('support-hand'), right = part('trigger-hand');
  const step = (t: number, empty = true) => rig.update(1 / 120, t * spec.reloadTime / 1.35,
    empty, Infinity, t < .82 && empty ? 0 : spec.mag);
  const relative = () => {
    mag.updateMatrix();
    left.updateMatrix();
    return mag.matrix.clone().invert().multiply(left.matrix);
  };
  return { root, gun, slide, mag, rig, left, right, part, step, relative };
}

describe('port viewmodel grips', () => {
  it.each(guns)('$id wraps all three fingers against the front strap of the shipped model', (spec) => {
    const { right, step } = build(spec);
    const body = readGlb('guns/' + (spec.perRound ? 'shotgun' : spec.id)).nodes.body.flatMap(p => p.tris);
    // Look along the fingers' centre line. The inside of the glove should be
    // within a few millimetres of the handle, even while the index comes off.
    (right.material as THREE.Material).side = THREE.DoubleSide;
    for (const t of [0, .45]) {
      step(t);
      for (const y of [.005, -.016, -.035]) {
        const origin = right.localToWorld(new THREE.Vector3(0, y, -.055));
        const dir = new THREE.Vector3(0, 0, 1).applyQuaternion(right.quaternion);
        const o = origin.toArray(), d = dir.toArray();
        const strap = body.reduce((near, tri) => Math.min(near, hit(o, d, tri) ?? Infinity), Infinity);
        const glove = new THREE.Raycaster(origin, dir, 0, .05).intersectObject(right);
        expect(glove.length).toBeGreaterThanOrEqual(2);
        expect(Math.abs(glove.at(-1)!.distance - strap)).toBeLessThan(.002);
      }
    }
  });

  it.each([...guns, RAM_LAUNCHER])('$id keeps the wrists inside their cuffs, the sleeve ends out of frame and the ADS ray clear', (spec) => {
    const { root, rig, part, left, right, step } = build(spec);
    const camera = new THREE.PerspectiveCamera(65, 16 / 9, .01, 10);
    for (const t of [-1, 0, .17, .24, .33, .515, .71, .82, .98, 1.12, 1.34]) {
      const pose = step(t);
      if (t < 0) root.position.set(-spec.ads.sight[0], -spec.ads.sight[1], spec.ads.z);
      else {
        const [x, y, z] = spec.rest;
        root.position.set(x + pose.x, y + pose.y, z + pose.z);
        root.rotation.set(pose.pitch, .07 + pose.yaw, pose.roll);
      }
      rig.fitSleeves();
      root.updateMatrixWorld(true);
      for (const [hand, sleeve] of [[left, part('support-sleeve')], [right, part('trigger-sleeve')]]) {
        const cuff = hand.worldToLocal(sleeve.localToWorld(new THREE.Vector3()));
        const mesh = hand.geometry;
        let closest = Infinity;
        const v = new THREE.Vector3();
        for (let i = 0; i < mesh.attributes.position.count; i++) closest = Math.min(closest, hand.getVertexPosition(i, v).distanceTo(cuff));
        expect(closest).toBeLessThan(.026);
        const end = sleeve.localToWorld(new THREE.Vector3(0, 0, .478));
        expect(end.z >= 0 || end.project(camera).y < -1).toBe(true);
        if (t < 0) {
          const ray = new THREE.Raycaster(new THREE.Vector3(), new THREE.Vector3(0, 0, -1));
          expect(ray.intersectObjects([hand, sleeve])).toHaveLength(0);
        }
      }
    }
  });
});

describe('port reload clock', () => {
  it.each(magazines)('$id holds the magazine throughout extraction and seating, and only works the action on empty', (spec) => {
    const { left, right, rig, slide, mag, step, relative } = build(spec);
    const home = left.position.clone(), grip = right.position.clone(), rest = mag.position.clone();
    step(.22);
    const held = relative();
    for (const t of [.22, .31, .42, .513, .64, .75, .82]) {
      step(t);
      expect(right.position).toEqual(grip);
      expect(mag.visible).toBe(t !== .513);
      if (t === .513) expect(mag.position.y).toBeLessThan(-.36);
      const local = relative();
      held.elements.forEach((v, i) => expect(local.elements[i]).toBeCloseTo(v, 7));
    }
    expect(mag.position).toEqual(rest);
    for (const empty of [true, false]) {
      rig.reset();
      step(.993, empty);
      expect(slide.position.z > 0).toBe(empty);
      step(1.11, empty);
      expect(slide.position.z).toBe(0);
      step(1.34, empty);
      expect(left.position.distanceTo(home)).toBeLessThan(1e-6);
    }
    step(.514);
    rig.reset();
    expect(mag.visible).toBe(true);
    expect(mag.position).toEqual(rest);
    expect(mag.quaternion.angleTo(new THREE.Quaternion())).toBe(0);
    expect(left.position).toEqual(home);
  });

  it('keeps shell and palm together up to the sound, then regrips the pump even after interruption', () => {
    const spec = ARMORY.shotgun.spec, { open, each } = spec.perRound!;
    const { rig, slide, mag, left, relative } = build(spec);
    const home = left.position.clone();
    const phase = (p: number) => rig.update(1 / 60, open + p * each, false, Infinity, 2);
    phase(.01);
    const held = relative();
    for (const f of [.12, .59, 1.12, 1.59]) {
      phase(f);
      expect(mag.visible).toBe(true);
      const local = relative();
      held.elements.forEach((v, i) => expect(local.elements[i]).toBeCloseTo(v, 7));
    }
    phase(1.61);
    expect(mag.visible).toBe(false);
    phase(2.23);
    const prev = left.position.clone();
    rig.update(.01, -1, false, .01, 1);
    expect(mag.visible).toBe(false);
    expect(left.position.distanceTo(prev)).toBeLessThan(.012);
    for (let i = 1; i < 20; i++) rig.update(.01, -1, false, .01 * i, 1);
    expect(left.position.distanceTo(home)).toBeLessThan(1e-6);
    slide.position.z = spec.cycle!.travel;
    rig.update(.01, -1, false, .33, 1);
    expect(left.position.z - home.z).toBeCloseTo(slide.position.z, 7);
  });

  it('keeps the launcher tube empty between firing and bringing up a new rocket', () => {
    const { rig, step, mag } = build(RAM_LAUNCHER);
    const rest = mag.position.clone();
    rig.update(.01, -1, false, .1, 0);
    expect(mag.visible).toBe(false);
    step(.42);
    expect(mag.visible).toBe(false);
    step(.75);
    expect(mag.visible).toBe(true);
    expect(mag.position.z).toBeLessThan(rest.z);
    step(.82);
    expect(mag.position).toEqual(rest);
  });
});
