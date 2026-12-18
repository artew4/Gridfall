import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeScene } from '../core/dispose';
import { StaticBuilder } from '../world/Builder';
import { Collapse } from '../world/Collapse';
import { CollisionWorld } from '../world/Collision';
import { Destruction } from '../world/Destruction';
import { Glows } from '../world/Glows';
import { Props } from '../world/Props';
import { buildDocks } from './docks/Docks';
import { buildOldPort } from './oldport/OldPort';
import { PORT_TERRAIN } from './oldport/OldPortLayout';
import { addPortDetails } from './PortDetails';

// Node has no canvas. Keep the actual map builders, including partitions, racks and openings.
function stubPainting() {
  const pixels = (w: number, h: number) => ({ data: new Uint8ClampedArray(4 * w * h) });
  const gradient = () => ({ addColorStop() {} });
  const context = {
    createImageData: pixels,
    getImageData: (_x: number, _y: number, w: number, h: number) => pixels(w, h),
    measureText: (s: string) => ({ width: s.length * 16 }),
    createLinearGradient: gradient, createRadialGradient: gradient,
  };
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => new Proxy(context, {
    get: (o, k) => Reflect.get(o, k) ?? (() => {}),
  }) }) });
}

afterEach(() => {
  StaticBuilder.registry = null;
  vi.unstubAllGlobals();
});

describe('Warehouse fittings', () => {
  it.each(['docks', 'oldport'] as const)('%s keeps paint on solid floors and hardware clear of breakable surfaces', (port) => {
    stubPainting();
    const scene = new THREE.Scene(), col = new CollisionWorld();
    const hooks = { broke() {}, changed() {}, landed() {}, shed() {}, falling() {} };
    const wreck = new Destruction(scene, col, hooks), towers = new Collapse(scene, col, hooks);
    const props = new Props(scene, col, hooks);
    if (port === 'oldport') {
      col.terrain = PORT_TERRAIN;
      buildOldPort(scene, col, new THREE.Vector3(0.58, 0.74, 0.34).normalize(), wreck, towers);
    } else {
      const docks = buildDocks(scene, col, new Glows(), { value: 0 }, new THREE.FogExp2(0x0b0d17, 0.016), { wreck, towers, props });
      docks.spill.dispose();
    }
    const breakable = [...wreck.pieces, ...props.props, ...towers.towers].map(p => new THREE.Box3(p.min, p.max));
    const solids = col.colliders.filter(c => c.solid).map(c => new THREE.Box3(c.min, c.max));
    expect(wreck.pieces.some(w => w.kind === 'cardboard')).toBe(true);

    StaticBuilder.registry = [];
    addPortDetails(scene, port);
    const fittings = scene.getObjectByName('PortDetails')!;
    const meshes = fittings.children as THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[];
    expect(meshes).toHaveLength(2);
    let tris = 0;
    for (const mesh of meshes) {
      const { uv, position } = mesh.geometry.attributes;
      tris += position.count / 3;
      expect(position.array.every(Number.isFinite)).toBe(true);
      expect(uv.array.every(v => v >= 0 && v <= 1)).toBe(true);
      expect(mesh.receiveShadow).toBe(port === 'oldport');
      expect(mesh.material.userData.noShadow).toBe(true);
    }
    expect(tris).toBeLessThan(10000);

    const pieces = StaticBuilder.registry;
    const marks = pieces.filter(p => p.mat.transparent);
    expect(pieces.filter(p => breakable.some(w => w.intersectsBox(p.box))).map(p => p.box)).toEqual([]);
    expect(marks.filter(p => solids.some(w => w.intersectsBox(p.box))).map(p => p.box)).toEqual([]);
    expect(marks.some(p => p.box.min.y > 4)).toBe(true);
    for (const { box: { min, max } } of marks) {
      expect(max.y).toBe(min.y);
      // A long stripe can cross several slabs. Sample its centre and both sides along the entire run.
      const supported = (x: number, z: number) => Math.abs(col.groundHeightAt(x, z, 0.01, min.y, 0.1) - min.y) < 0.005;
      for (let i = 0; i <= 12; i++) {
        const x = THREE.MathUtils.lerp(min.x, max.x, i / 12), z = THREE.MathUtils.lerp(min.z, max.z, i / 12);
        expect(supported(x, min.z) && supported(x, max.z) && supported(min.x, z) && supported(max.x, z) && supported(x, z)).toBe(true);
      }
    }
    expect(disposeScene(fittings)).toEqual({ geometries: 2, materials: 2, textures: 1 });
    scene.remove(fittings);
    disposeScene(scene);
  });
});
