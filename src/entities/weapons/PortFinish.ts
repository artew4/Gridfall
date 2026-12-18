import * as THREE from 'three';
import { mulberry32 } from '../../core/math';

// One tile for all first-person parts. R = stippling, G = scuffs, B = cotton
// twill, A = broad variations in the oxide on metal.
// The GLBs and fallback primitives do not share UVs. Coordinates in local metres
// keep all three patterns attached to the part as the bolt or magazine moves.
let tile: THREE.DataTexture | undefined;
function finishTile() {
  if (tile) return tile;
  const random = mulberry32(1962);
  const bytes = new Uint8Array(256 * 256 * 4);
  const index = (x: number, y: number) => 4 * (256 * (y & 255) + (x & 255));
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const i = index(x, y);
    bytes[i] = random() * 256;
    bytes[i + 2] = ((x + y) & 7) < 4 ? (x & 3) * 70 : (y & 3) * 70;
  }
  // Repeat a coarser, bilinearly interpolated patch of the seeded noise.
  for (let y = 0; y < 256; y++) for (let x = 0; x < 256; x++) {
    const u = x >> 3, v = y >> 3, a = (x & 7) / 8, b = (y & 7) / 8;
    const top = bytes[index(u, v)] * (1 - a) + bytes[index((u + 1) & 31, v)] * a;
    const bottom = bytes[index(u, (v + 1) & 31)] * (1 - a) + bytes[index((u + 1) & 31, (v + 1) & 31)] * a;
    bytes[index(x, y) + 3] = top * (1 - b) + bottom * b;
  }
  for (let i = 0; i < 145; ++i) {
    const x = random() * 256, y = random() * 256;
    const slope = (random() - .5) * (i % 6 ? .36 : 3.2);
    const length = 3 + random() ** 3 * 44;
    for (let k = 0; k < length; k++) {
      bytes[index(x + k, y + k * slope) + 1] = Math.sin(k / length * Math.PI) * (95 + random() * 160);
    }
  }
  tile = new THREE.DataTexture(bytes, 256, 256);
  tile.wrapS = tile.wrapT = THREE.RepeatWrapping;
  tile.magFilter = THREE.LinearFilter;
  tile.minFilter = THREE.LinearMipmapLinearFilter;
  tile.generateMipmaps = true;
  tile.userData.shared = true;
  tile.needsUpdate = true;
  return tile;
}

export function portFinish(mat: THREE.MeshStandardMaterial, cloth = false) {
  mat.customProgramCacheKey = () => cloth ? 'port-twill' : 'port-steel';
  mat.onBeforeCompile = shader => {
    shader.uniforms.uFinish = { value: finishTile() };
    // The rear bevels face almost exactly along the old projection plane.
    // Blend three local projections on rigid parts to avoid stretched grain.
    const vars = cloth ? 'varying vec2 vPart;\n' : 'varying vec3 vPart, vFinishWeight;\n';
    shader.vertexShader = vars + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      ${cloth ? `
        vPart = vec2(position.z + .68*position.x, position.y - .71*position.x) * 6.25;
      ` : `
        vPart = position * 6.25;
        vec3 w = normal * normal;
        w *= w;
        vFinishWeight = w / max(dot(w, vec3(1.)), .0001);
      `}
    `);
    shader.fragmentShader = 'uniform sampler2D uFinish;\n' + vars + shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
      #include <roughnessmap_fragment>
      ${cloth ? `
        vec3 detail = texture2D(uFinish,vPart).rgb;
        float wear = texture2D(uFinish,vPart*.12).r - .5;
        float grit = detail.r - .5;
        diffuseColor.rgb *= .83 + .4*detail.b + .35*grit + .23*wear;
        roughnessFactor = clamp(roughnessFactor + grit*.16, .6, 1.);
      ` : `
        vec4 detail = texture2D(uFinish, vPart.zy) * vFinishWeight.x
                    + texture2D(uFinish, vPart.zx) * vFinishWeight.y
                    + texture2D(uFinish, vPart.xy) * vFinishWeight.z;
        float wear = detail.a - .5;
        float grit = detail.r - .5;
        float scuff = detail.g * metalness;
        diffuseColor.rgb *= 1. + .24*grit + .14*wear;
        diffuseColor.rgb += vec3(.14,.126,.11)*scuff;
        roughnessFactor = clamp(roughnessFactor + .21*grit + .075*wear - .23*scuff, .26, .95);
      `}
    `);
  };
}
