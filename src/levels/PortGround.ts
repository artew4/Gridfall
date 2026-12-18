import * as THREE from 'three';
import type { Collider } from '../world/Collision';

/**
 * Broad contact shadows on the paving, even under objects outside the view.
 * 16 cm per texel. Keep the two floors independent. Breachable walls, props
 * and moving objects get only the live occlusion and light shadows.
 */
export function shadePortFloor(materials: THREE.MeshStandardMaterial[], colliders: Collider[], y = 0) {
  const size = 1024, span = 168;
  const pixels = new Uint8Array(size ** 2).fill(255);
  const texel = (v: number) => size * (.5 + v / span);
  const world = (t: number) => span * ((t + .5) / size - .5);
  for (const c of colliders) {
    if (!c.solid || c.dynamic || c.wreck || c.onHit || c.fragment || c.kind !== 'box') continue;
    const h = c.max.y - y;
    if (h < .22 || c.min.y > y + .09) continue;
    const penumbra = Math.min(1.95, .53 + h * .33);
    const x0 = Math.max(0, Math.floor(texel(c.min.x - penumbra)));
    const x1 = Math.min(size, Math.ceil(texel(c.max.x + penumbra)));
    const z0 = Math.max(0, Math.floor(texel(c.min.z - penumbra)));
    const z1 = Math.min(size, Math.ceil(texel(c.max.z + penumbra)));
    for (let z = z0; z < z1; z++) {
      const dz = Math.max(0, c.min.z - world(z), world(z) - c.max.z);
      for (let x = x0; x < x1; x++) {
        const dx = Math.max(0, c.min.x - world(x), world(x) - c.max.x);
        const t = Math.max(0, 1 - Math.sqrt(dx * dx + dz * dz) / penumbra);
        const i = z * size + x;
        pixels[i] = Math.min(pixels[i], 255 - 158 * t * t * t);
      }
    }
  }

  const map = new THREE.DataTexture(pixels, size, size, THREE.RedFormat);
  map.magFilter = THREE.LinearFilter;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  for (const mat of materials) {
    const prior = mat.onBeforeCompile, key = mat.customProgramCacheKey();
    mat.aoMap = map;
    mat.customProgramCacheKey = () => key + '|floor-ao';
    mat.onBeforeCompile = (shader, renderer) => {
      prior.call(mat, shader, renderer);
      // The static builder merges the floor slabs in world coordinates.
      shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `
        vAoMapUv = position.xz / ${span.toFixed(1)} + .5;
        #include <project_vertex>`);
      // A little grime along the foot of the wall stays visible in direct light.
      shader.fragmentShader = shader.fragmentShader.replace('#include <aomap_fragment>', `
        #include <aomap_fragment>
        reflectedLight.directDiffuse *= mix(.64, 1., ambientOcclusion);`);
    };
  }
}
