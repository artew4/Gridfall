import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { Game } from '../core/Game';
import { Renderer } from '../core/Renderer';
import { CollisionWorld } from '../world/Collision';
import { shadePortFloor } from './PortGround';
import { PortGunLight, warehouseSpots } from './PortLighting';

describe('warehouse light', () => {
  it('only bakes fixed supports on the current floor into the ambient map', () => {
    const col = new CollisionWorld();
    col.add(0, 0, 0, 2, 2, 2);
    col.add(8, 0, 0, 10, 2, 2).wreck = () => {};
    col.add(15, 0, 0, 17, 2, 2).dynamic = true;
    col.add(24, 4.4, 0, 26, 6, 2);
    const sample = (y: number) => {
      const mat = new THREE.MeshStandardMaterial();
      shadePortFloor([mat], col.colliders, y);
      const { width, data } = mat.aoMap!.image as { width: number; data: Uint8Array };
      const at = (x: number) => Math.floor(width * (.5 + x/168));
      return [2.05, 2.45, 10.05, 17.05, 26.05].map(x => data[at(1) * width + at(x)]);
    };
    const lower = sample(0);
    expect(lower[0]).toBeLessThan(lower[1]);
    expect(lower[1]).toBeLessThan(255);
    expect(lower.slice(2)).toEqual([255, 255, 255]);
    const upper = sample(4.4);
    expect(upper[0]).toBe(255);
    expect(upper[4]).toBeLessThan(255);
  });

  it('keeps simplified casters and only two shadow maps in the night warehouse', () => {
    const scene = new THREE.Scene();
    const rack = new THREE.Mesh(), dressed = new THREE.Mesh(undefined, new THREE.MeshStandardMaterial());
    rack.userData.staticMerged = dressed.userData.staticMerged = true;
    dressed.material.userData.noShadow = true;
    scene.add(rack, dressed);
    const spots = warehouseSpots(scene);
    expect(spots.map(s => s.position.z)).toEqual([-16, 16]);
    expect(spots.every(s => s.castShadow && s.shadow.mapSize.x === 1024)).toBe(true);
    expect(rack.castShadow && rack.receiveShadow).toBe(true);
    expect(dressed.receiveShadow && !dressed.castShadow).toBe(true);
  });

  it('follows camera yaw and responds to a fresh breach between the rifle and sun', () => {
    const camera = new THREE.PerspectiveCamera();
    const col = new CollisionWorld();
    const light = new PortGunLight({ col, camera } as Game, new THREE.Vector3(1, 1, 0).normalize());
    const p = new THREE.Vector3(0, 1.4, 0);
    const wall = col.add(1, 0, -2, 1.2, 5, 2);
    let power = 0;
    const dir = new THREE.Vector3();
    const weapon = {
      setLightDirections(key: THREE.Vector3) { dir.copy(key); },
      setKey(n: number) { power = n; },
      fillLight: new THREE.PointLight(),
    };
    light.update(p, 1);
    light.apply(weapon);
    const shade = power;
    expect(dir.x).toBeGreaterThan(.6);
    camera.rotation.y = Math.PI / 2;
    camera.updateMatrixWorld();
    col.remove(wall);
    light.update(p, 1);
    light.apply(weapon);
    expect(dir.x).toBeCloseTo(0, 5);
    expect(power).toBeGreaterThan(shade * 2);
  });

  it('adapts gradually across frame rates, with the old pipeline unaffected', () => {
    const meter = (fps: number, pipeline: string) => {
      const r: Renderer = Object.assign(Object.create(Renderer.prototype), {
        pipeline, look: { exposure: 1, grade: { port: true } }, renderer: { toneMappingExposure: 1 },
      });
      for (let i = 0; i < fps; i++) r.adaptExposure(1.34, 1 / fps);
      return r.renderer.toneMappingExposure;
    };
    expect(meter(30, 'v4')).toBeCloseTo(meter(144, 'v4'), 9);
    expect(meter(60, 'v4')).toBeGreaterThan(1.25);
    expect(meter(60, 'v4')).toBeLessThan(1.34);
    expect(meter(60, 'v37')).toBe(1);
  });
});
