// @ts-ignore the app's tsconfig excludes Node types, Vitest reads the shipped GLBs.
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { disposeScene } from '../../core/dispose';
import type { WeaponBuild, WeaponSpec } from '../types';
import { KITSUNE_9 } from './kitsune9';
import { HORNET_SMG } from './hornet';
import { JACKAL_AR } from './jackal';
import { BOAR_SHOTGUN } from './shotgun';
import { RAM_LAUNCHER } from './rpg';
import { gunMats } from './theme';
import { loadGunModels, gunModelStats } from './models';
import { addPortGunDetails } from './PortGunDetails';

const specs = [KITSUNE_9, HORNET_SMG, JACKAL_AR, BOAR_SHOTGUN, RAM_LAUNCHER];

function assemble(spec: WeaponSpec) {
  const b: WeaponBuild = {
    gun: new THREE.Group(), slide: new THREE.Group(), mag: new THREE.Group(),
    display: new THREE.Texture(), mats: gunMats('port'),
  };
  spec.build(b);
  const old = new Set<THREE.Object3D>();
  b.gun.traverse(o => old.add(o));
  const rest = b.mag.position.clone();
  addPortGunDetails(spec, b);
  expect(b.mag.position).toEqual(rest);
  const parts: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  b.gun.traverse(o => {
    if (!old.has(o) && o instanceof THREE.Mesh) parts.push(o);
  });
  expect(parts).toHaveLength(spec.launcher ? 2 : 3);
  expect(new Set(parts.map(m => m.parent))).toEqual(new Set(spec.launcher ? [b.gun, b.mag] : [b.gun, b.mag, b.slide]));
  expect(new Set(parts.map(m => m.material)).size).toBe(1);
  return { ...b, parts };
}

describe('port weapon detail', () => {
  it('can build the fallback guns before the models or a canvas are available', () => {
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => null }) });
    try {
      for (const spec of specs) {
        const { parts, gun } = assemble(spec);
        expect(parts[0].material.map).toBeNull();
        disposeScene(gun);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the sight line open through the real GLBs and the full action travel', async () => {
    const loader = new GLTFLoader();
    const local = vi.spyOn(GLTFLoader.prototype, 'loadAsync').mockImplementation(async path => {
      const file = readFileSync(new URL(`../../../public/${path}`, import.meta.url));
      return loader.parseAsync(new Uint8Array(file).buffer, '');
    });
    try {
      await loadGunModels('');
      expect(gunModelStats.failed).toEqual([]);
    } finally {
      local.mockRestore();
    }
    const fillText = vi.fn();
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ({ fillText, fillRect() {} }) }) });
    let atlas: THREE.Texture | null = null, grain: THREE.Texture | null = null;
    const freed = vi.fn();
    try {
      for (const spec of specs) {
        const { gun, slide, mag, parts, mats } = assemble(spec);
        let triangles = 0;
        gun.traverse(m => {
          if (m instanceof THREE.Mesh && (m.userData.gunModel || parts.includes(m))) {
            triangles += m.geometry.index.count / 3;
          }
        });
        expect(triangles).toBeLessThan(40000);
        if (!spec.launcher) {
          expect(gun.children.some(m => m.userData.gunModel)).toBe(true);
          expect(mats.frame.vertexColors).toBe(true);
          if (!grain) {
            grain = mats.furniture.bumpMap;
            expect(grain?.userData.shared).toBe(true);
            grain!.addEventListener('dispose', freed);
          }
          expect(mats.furniture.map).toBe(grain);
        }
        const [x, y] = spec.ads.sight;
        const ray = new THREE.Raycaster(new THREE.Vector3(x, y, -spec.ads.z), new THREE.Vector3(0, 0, -1));
        for (const t of [0, .5, 1]) {
          slide.position.z = t * (spec.cycle?.travel ?? spec.kick.slide);
          mag.position.y -= .1 * t;
          gun.updateMatrixWorld(true);
          expect(ray.intersectObjects(parts, false), spec.name).toHaveLength(0);
        }
        const mat = parts[0].material;
        if (!atlas) {
          atlas = mat.map;
          expect(atlas?.userData.shared).toBe(true);
          atlas!.addEventListener('dispose', freed);
        }
        expect(mat.map).toBe(atlas);
        const onDispose = vi.fn();
        mat.addEventListener('dispose', onDispose);
        for (const m of parts) {
          expect(m.geometry.attributes.position.array.every(Number.isFinite)).toBe(true);
          m.geometry.addEventListener('dispose', onDispose);
        }
        disposeScene(gun);
        expect(onDispose).toHaveBeenCalledTimes(parts.length + 1);
      }
      expect(fillText).toHaveBeenCalled();
      expect(freed).not.toHaveBeenCalled();
    } finally {
      atlas?.removeEventListener('dispose', freed);
      grain?.removeEventListener('dispose', freed);
      vi.unstubAllGlobals();
    }
  });
});
