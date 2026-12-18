import * as THREE from 'three';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { disposeScene } from '../core/dispose';
import { StaticBuilder } from '../world/Builder';
import { Dresser } from '../world/Dress';
import { CATCHERS } from '../world/Ground';
import { bakeSpill, Spill } from '../world/Spill';
import { markPortContainers, portBrick, portMaterial, portPaving, portSteel, portTread } from './PortMaterials';

afterEach(() => vi.unstubAllGlobals());

function shader(mat: THREE.Material) {
  const sh = { ...THREE.ShaderLib.standard, uniforms: {} } as THREE.WebGLProgramParametersWithUniforms;
  mat.onBeforeCompile(sh, {} as THREE.WebGLRenderer);
  return sh;
}

describe('Port materials', () => {
  it('bakes reproducible sRGB brick with linear relief, roughness and legible, muted mortar', () => {
    const a = portBrick(), b = portBrick();
    expect(a.map.colorSpace).toBe(THREE.SRGBColorSpace);
    for (const k of ['normalMap', 'roughnessMap'] as const) {
      expect(a[k].format).toBe(THREE.RGFormat);
      expect(a[k].colorSpace).toBe(THREE.NoColorSpace);
    }
    for (const k of ['map', 'normalMap', 'roughnessMap'] as const) {
      expect(a[k].generateMipmaps).toBe(true);
      expect(a[k].minFilter).toBe(THREE.LinearMipmapLinearFilter);
      const data = a[k].image.data as Uint8Array;
      const copy = b[k].image.data as Uint8Array;
      expect(data.every((v, i) => v === copy[i])).toBe(true);
      expect(data.some(v => v !== data[0])).toBe(true);
    }
    // A row of lime mortar should be slightly paler than the average fired face.
    const { width } = a.map.image, data = a.map.image.data as Uint8Array;
    const mean = (row: number) => {
      let sum = 0;
      for (let x = 0; x < width; x++) {
        const i = 4 * (row * width + x);
        sum += 0.21 * data[i] + 0.72 * data[i + 1] + 0.07 * data[i + 2];
      }
      return sum / width;
    };
    expect(mean(0) / mean(10)).toBeGreaterThan(1.05);
    expect(mean(0) / mean(10)).toBeLessThan(1.65);
    const mat = portMaterial(a, { color: 0xffffff, metres: 3.36, bounce: 0x9a8070, envMapIntensity: 0.35 });
    expect(mat.emissiveMap).toBe(a.map);
    expect(shader(mat).vertexShader).toContain('vEmissiveMapUv = vMapUv');
  });

  it('keeps the reflection catchers and neon spill and smooths submerged relief before rain', () => {
    const time = { value: 7 }, maps = portPaving();
    const ground = portMaterial(maps, {
      color: 0x45484e, metres: 8, envMapIntensity: 1.15,
      wet: { time, options: { puddles: true, wet: 0.88, oil: true } },
    });
    const spill = new Spill(bakeSpill([], 0, 0, 1, 1));
    spill.apply(ground);
    const { uniforms, fragmentShader: glsl } = shader(ground);
    expect(uniforms.uCatchPos).toBe(CATCHERS.pos);
    expect(uniforms.uTime).toBe(time);
    expect(uniforms.uSpillTex.value).toBe(spill.tex);
    expect(uniforms.uPortScale.value).toBe(1 / 8);
    expect(glsl).toContain('nonPerturbedNormal, puddle');
    expect(glsl.indexOf('nonPerturbedNormal, puddle')).toBeLessThan(glsl.indexOf('rainRipples(vWetPos'));
    spill.dispose();
  });

  it('keeps the quay joint continuous across the paint and polishes the raised deck tread', () => {
    const maps = portPaving(), opts = { color: 0xffffff, metres: 8, envMapIntensity: 0.4 };
    const concrete = portMaterial(maps, opts), stripe = portMaterial(maps, { ...opts, stripe: true });
    expect(stripe.normalMap).toBe(concrete.normalMap);
    expect(stripe.customProgramCacheKey()).not.toBe(concrete.customProgramCacheKey());
    expect(shader(stripe).uniforms.uPortScale.value).toBe(shader(concrete).uniforms.uPortScale.value);
    const { width, data } = portTread().roughnessMap.image;
    const at = (x: number) => data![2 * (width * 23 + x) + 1];
    expect(at(23)).toBeLessThan(at(16));
  });

  it('puts stencils on the dressed clone only and frees the common atlas and all three maps once', () => {
    const noop = () => {};
    const ctx = { setTransform: noop, fillText: noop, fillRect: noop, strokeRect: noop, save: noop, restore: noop, rotate: noop, translate: noop };
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => ctx }) });
    const scene = new THREE.Scene(), b = new StaticBuilder();
    const geo = new THREE.BoxGeometry(2.44, 2.6, 6.06);
    const d = new Dresser(b, { container: [{ geo, role: 'paint' }] }, {});
    const enamel = portSteel(false);
    for (const color of [0x345f96, 0x984035]) {
      const mat = portMaterial(enamel, { color, metalness: 0.23, envMapIntensity: 0.7 });
      d.rule(mat, 'container', { paint: mat });
      b.add(geo, mat);
      b.add(new THREE.BoxGeometry(), mat);
    }
    d.finish(scene);
    b.build(scene);
    d.afterBuild(scene);
    markPortContainers(scene, enamel.map);
    d.dispose();
    const mats = scene.children.map(o => (o as THREE.Mesh).material).filter(m => m instanceof THREE.MeshStandardMaterial);
    const painted = mats.filter(m => m.userData.noShadow);
    expect(painted).toHaveLength(2);
    expect(mats.filter(m => m.userData.portStencil)).toEqual(painted);
    const { uniforms, fragmentShader } = shader(painted[0]);
    expect(uniforms.uPortStencil.value).toBe(painted[1].userData.portStencil);
    expect(fragmentShader).toContain('float rust = texelRoughness.r');
    expect(fragmentShader).toContain('wearEdge');
    expect(disposeScene(scene).textures).toBe(4);
  });
});
