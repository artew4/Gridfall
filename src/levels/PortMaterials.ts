import * as THREE from 'three';
import { mulberry32 } from '../core/math';
import { applyWet, type WetOptions } from '../world/Ground';
import { applyWear } from '../world/Wear';

/*
 * Bake relief, pigment and roughness together so a chipped edge still reads when the
 * light moves. Keep one set of maps per finish per scene.
 * The standard material slots let disposeScene collect them, including after a map change.
 */

const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => x * x * (3 - 2 * x);
const ramp = (a: number, b: number, x: number) => smooth(clamp((x - a) / (b - a)));
/** Distance from a repeating seam, in texels. */
const edge = (x: number, period: number) => Math.abs(x - period * Math.round(x / period));

function texture(size: number, data: Uint8Array, format: THREE.PixelFormat) {
  const t = new THREE.DataTexture(data, size, size, format);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.anisotropy = 4;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Wrapped value noise in [-1,1]. Unequal lattice spacing gives runs of water and wood fibres. */
function field(size: number, rnd: () => number, cols: number, rows = cols) {
  const grid = new Float32Array(cols * rows);
  for (let i = 0; i < grid.length; i++) grid[i] = rnd() * 2 - 1;
  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const v = (y * rows) / size, row = Math.floor(v), fy = smooth(v - row);
    const a = row * cols, b = ((row + 1) % rows) * cols;
    for (let x = 0; x < size; x++) {
      const u = (x * cols) / size, l = Math.floor(u), r = (l + 1) % cols, fx = smooth(u - l);
      const lo = grid[a + l] + (grid[a + r] - grid[a + l]) * fx;
      const hi = grid[b + l] + (grid[b + r] - grid[b + l]) * fx;
      out[y * size + x] = lo + (hi - lo) * fy;
    }
  }
  return out;
}

class Tile {
  private colour: Uint8ClampedArray;
  private finish: Uint8ClampedArray;
  private height: Float32Array;

  constructor(private size: number) {
    this.colour = new Uint8ClampedArray(4 * size * size);
    this.finish = new Uint8ClampedArray(2 * size * size);
    this.height = new Float32Array(size * size);
  }

  /** Pigment in sRGB bytes, height in texels. The spare red channel carries weathering. */
  put(i: number, r: number, g: number, b: number, height: number, roughness: number, stain: number) {
    this.colour[4 * i] = r;
    this.colour[4 * i + 1] = g;
    this.colour[4 * i + 2] = b;
    this.colour[4 * i + 3] = 255;
    this.height[i] = height;
    this.finish[2 * i] = 255 * stain;
    this.finish[2 * i + 1] = 255 * roughness;
  }

  maps(finish: 'brick' | 'concrete' | 'wood' | 'steel') {
    const s = this.size, h = this.height;
    // Central differences across the tile edges too. Three reconstructs Z for RG normal maps.
    const n = new Uint8Array(2 * s * s);
    for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
      const i = y * s + x;
      const dx = (h[y * s + (x + s - 1) % s] - h[y * s + (x + 1) % s]) * 0.5;
      const dy = (h[((y + s - 1) % s) * s + x] - h[((y + 1) % s) * s + x]) * 0.5;
      const k = 127.5 / Math.sqrt(1 + dx * dx + dy * dy);
      n[2 * i] = Math.round(127.5 + dx * k);
      n[2 * i + 1] = Math.round(127.5 + dy * k);
    }
    const map = texture(s, new Uint8Array(this.colour.buffer), THREE.RGBAFormat);
    map.colorSpace = THREE.SRGBColorSpace;
    return {
      finish,
      map,
      normalMap: texture(s, n, THREE.RGFormat),
      roughnessMap: texture(s, new Uint8Array(this.finish.buffer), THREE.RGFormat),
    };
  }
}

/** Fired clay with occasional header courses. Lime mortar is recessed and stained by the
 * surrounding clay. Absolute colour is authored in sRGB, including the mortar. */
export function portBrick() {
  const s = 720, tile = new Tile(s), rnd = mulberry32(1701);
  const clouds = field(s, rnd, 6), salts = field(s, rnd, 22), grit = field(s, rnd, 126);
  const rain = field(s, rnd, 83, 4), chips = field(s, rnd, 260);
  const rows = 36, h = s / rows;
  for (let row = 0; row < rows; row++) {
    const count = row % 6 === 0 ? 24 : 12, w = s / count;
    const offset = (row % 2) * w / 2;
    for (let col = 0; col < count; col++) {
      const firing = (rnd() - 0.5) * 0.19 - (rnd() < 0.06 ? 0.09 : 0);
      const hue = 12 * (rnd() - 0.5), depth = 0.78 + rnd() * 0.54;
      const burn = rnd() < 0.22 ? 0.14 : 0;
      for (let v = 0; v < h; v++) for (let u = 0; u < w; u++) {
        const i = (row * h + v) * s + (col * w + u + offset) % s;
        const grain = rnd() * 2 - 1;
        const dx = Math.min(u, w - u - 1), dy = Math.min(v, h - v - 1);
        const bevel = Math.min(dx, dy, (dx + dy) * 0.66 - 0.48) + grit[i] * 0.61 + chips[i] * 0.63;
        const face = ramp(0.32, 1.94, bevel), lift = ramp(-0.45, 2.45, bevel);
        const clay = 1 + firing - burn * (1 - u / w) + 0.08 * salts[i] + 0.07 * grit[i];
        const chalk = ramp(0.55, 1, clouds[i] * 0.65 + salts[i] * 0.45 + chips[i] * 0.23);
        const wear = 0.98 + clouds[i] * 0.065 - rain[i] * 0.04;
        const gritTone = chips[i] * 9 + grain * 10 + chalk * 27 - 10 * (1 - lift);
        tile.put(i,
          (156 * (1 - face) + (128 * clay + hue) * face) * wear + gritTone,
          (147 * (1 - face) + 89 * clay * face) * wear + gritTone,
          (134 * (1 - face) + (70 * clay - hue * 0.55) * face) * wear + gritTone,
          lift * depth + grit[i] * 0.22 + chips[i] * 0.13 + grain * 0.09,
          0.95 - face * (0.12 + 0.08 * salts[i]) + 0.06 * chips[i] + 0.04 * grain,
          0.5 + 0.4 * clouds[i] + 0.18 * salts[i] + 0.15 * rain[i] + 0.09 * grit[i]);
      }
    }
  }
  return tile.maps('brick');
}

/** Fine fractures running out of the expansion joints and shorter pallet gouges. */
function scuffs(s: number, rnd: () => number) {
  const out = new Float32Array(s * s);
  for (let j = 0; j < 108; j++) {
    const crack = j < 10;
    let x = crack ? Math.round(rnd() * 2) * s / 2 : rnd() * s, y = rnd() * s;
    let angle = rnd() * Math.PI * 2;
    const length = 8 + rnd() * (crack ? 130 : 50);
    for (let k = 0; k < length; k++) {
      if (crack) angle += (rnd() - 0.5) * 1.3;
      x += Math.cos(angle);
      y += Math.sin(angle);
      const amount = (1 - k / length) * (crack ? 1 : 0.52);
      const x0 = Math.floor(x), y0 = Math.floor(y);
      for (let b = y0; b <= y0 + 1; b++) for (let a = x0; a <= x0 + 1; a++) {
        const i = ((b + s) % s) * s + ((a + s) % s);
        out[i] = Math.max(out[i], amount * (1 - Math.abs(a - x)) * (1 - Math.abs(b - y)));
      }
    }
  }
  return out;
}

/** Sawn slabs: unevenly polished wheel paths, oil soaking into the aggregate, crumbling arrises. */
export function portPaving() {
  const s = 768, rnd = mulberry32(1702), tile = new Tile(s);
  const clay = field(s, rnd, 7), clouds = field(s, rnd, 18), aggregate = field(s, rnd, 116);
  const chips = field(s, rnd, 290), wear = field(s, rnd, 42), scratches = scuffs(s, rnd);
  const panels = [0.98, 1.04, 1, 0.955];
  for (let y = 0; y < s; y++) {
    const turn = 2 * Math.PI * y / s;
    const path = s * (0.51 + 0.29 * Math.sin(turn) + 0.045 * Math.cos(2 * turn));
    for (let x = 0; x < s; x++) {
      const i = y * s + x;
      const grain = rnd() * 2 - 1;
      const panel = panels[(x >= s / 2 ? 1 : 0) + (y >= s / 2 ? 2 : 0)];
      const d = Math.min(edge(x, s / 2), edge(y, s / 2));
      const cut = 1 - ramp(0.24, 1.5, d + chips[i] * 0.4);
      const chip = 1 - ramp(0.5, 3.8, d + aggregate[i] * 2.2 + chips[i]);
      const wheel = Math.abs(Math.abs(x - path) - 62);
      const track = (1 - ramp(6, 12, wheel)) * (0.55 + 0.2 * wear[i] + 0.25 * clouds[i]);
      const oil = ramp(0.55, 0.84, clouds[i] * 0.58 - clay[i] * 0.31 + wear[i] * 0.29 + aggregate[i] * 0.12);
      const pit = ramp(0.62, 0.94, chips[i] * 0.65 - grain * 0.4);
      const grit = aggregate[i] * 8 + chips[i] * 11 + grain * 15 - pit * 39;
      const stain = 0.5 + 0.32 * clay[i] + 0.21 * clouds[i] + 0.13 * wear[i] + 0.08 * aggregate[i];
      const base = (167 * panel + (stain - 0.5) * 50 + grit) *
        (1 - 0.42 * cut - 0.11 * chip - 0.18 * track - 0.31 * oil - 0.42 * scratches[i]);
      tile.put(i, base + 3 * clay[i], base - 2, base - 9 - 5 * clay[i],
        -cut * 0.53 - chip * 0.35 - scratches[i] * 0.5 - pit * 0.36 +
          (aggregate[i] * 0.17 + chips[i] * 0.11 + grain * 0.067) * (1 - track * 0.6),
        0.79 + wear[i] * 0.09 + chips[i] * 0.085 + 0.12 * chip - 0.31 * oil - 0.19 * track - 0.09 * clay[i],
        stain);
    }
  }
  return tile.maps('concrete');
}

/** Cast concrete: forms, recessed tie holes, lime specks and dark vertical run-off. */
export function portConcrete() {
  const s = 384, rnd = mulberry32(1720), tile = new Tile(s);
  const clouds = field(s, rnd, 8), grit = field(s, rnd, 90), rain = field(s, rnd, 65, 5);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const i = y * s + x, grain = rnd() * 2 - 1;
    const dx = edge(x, s / 4) - 24, dy = edge(y, s / 4) - 24;
    const tie = 1 - ramp(1, 6, dx * dx + dy * dy);
    const seam = 1 - ramp(0, 1.9, Math.min(edge(x, s / 2), edge(y, s / 4)) + grit[i] * 0.5);
    const stain = 0.5 + clouds[i] * 0.38 + grit[i] * 0.14 - rain[i] * 0.2;
    const base = 154 + 53 * (stain - 0.5) + grain * 18 - 24 * seam - 51 * tie;
    tile.put(i, base, base - 2, base - 7 - clouds[i] * 6,
      -0.5 * seam - 0.88 * tie + grit[i] * 0.23 + grain * 0.12,
      0.86 + grit[i] * 0.08 + grain * 0.055 - rain[i] * 0.07, stain);
  }
  return tile.maps('concrete');
}

/** Diamond plate used on the catwalks. Boots polish the raised tread and leave oxide in the seams. */
export function portTread() {
  const s = 320, tile = new Tile(s), rnd = mulberry32(1712);
  const stain = field(s, rnd, 7), grit = field(s, rnd, 83);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const i = y * s + x, grain = rnd() * 2 - 1;
    const u = x % 16 - 7.5, v = (y % 16 - 7.5) * (((x >> 4) + (y >> 4)) % 2 ? 1 : -1);
    const lug = 1 - ramp(0.6, 1.2, Math.abs(u + v) / 10 + Math.abs(u - v) / 3.8);
    const d = Math.min(edge(x, s), edge(y, s));
    const joint = 1 - ramp(0.2, 1.9, d);
    const rust = ramp(0.48, 0.86, 0.43 * stain[i] + 0.33 * grit[i] + 0.14 * grain + 0.36 * (1 - ramp(1, 8, d)));
    const l = 161 + 28 * lug + 15 * stain[i] + 11 * grit[i] + 8 * grain - 70 * joint;
    tile.put(i, l, l + 3, l + 6, 0.71 * lug + 0.05 * grain - 0.58 * joint,
      0.63 - 0.19 * lug + 0.11 * stain[i] + 0.04 * grain + 0.23 * rust, rust);
  }
  return tile.maps('steel');
}

/** Rolled sheet. The GLB containers already have 278 mm ribs in their mesh. Only flat
 * warehouse panels and the fallback boxes need the folded profile in their normal map. */
export function portSteel(folded: boolean) {
  const s = 512, tile = new Tile(s), rnd = mulberry32(folded ? 1710 : 1711);
  const cloud = field(s, rnd, 7), rain = field(s, rnd, 104, 7), dust = field(s, rnd, 37);
  const flake = field(s, rnd, 185), dents = field(s, rnd, 14);
  for (let y = 0; y < s; y++) for (let x = 0; x < s; x++) {
    const i = y * s + x, grain = rnd() * 2 - 1;
    const fold = folded ? ramp(4.2, 11.8, edge(x, 32)) : 0;
    const lap = folded ? 1 - ramp(0, 1.9, Math.min(edge(x, 128), edge(y, 512))) : 0;
    const screw = folded ? 1 - ramp(0.8, 2.2, Math.hypot(edge(x - 16, 64), edge(y - 12, 128))) : 0;
    // Container V starts a metre above the base in the exported kit. Oxide collects at its rails.
    const lip = folded ? lap : 1 - ramp(0.015, 0.085, edge(y / s - 1 / 2.6, 1));
    const streak = ramp(0.3, 0.88, rain[i] + flake[i] * 0.23);
    const rust = ramp(0.48, 0.81,
      0.33 * cloud[i] + 0.26 * dust[i] + 0.28 * flake[i] + 0.13 * grain + 0.31 * streak + lip * 0.43);
    const shade = 229 + 11 * cloud[i] - 25 * streak + 10 * dust[i] + flake[i] * 9 + grain * 6 +
      (folded ? 15 * fold - 13 : 0) - 38 * lap - 20 * lip - 26 * screw;
    const dent = ramp(0.58, 1, dents[i]);
    tile.put(i, shade, shade, shade - 2,
      3 * fold - 0.55 * lap + 0.7 * screw - 0.6 * dent + dust[i] * 0.1 + flake[i] * 0.05 + grain * 0.027 - rust * 0.22,
      0.61 + 0.13 * cloud[i] + 0.08 * dust[i] + 0.055 * flake[i] + 0.36 * rust - 0.085 * streak, rust);
  }
  return tile.maps('steel');
}

/** Weathered long boards. Fibre bends around a knot and breaks at the staggered end grain. */
export function portBoards() {
  const s = 512, tile = new Tile(s), rnd = mulberry32(1730);
  const wash = field(s, rnd, 10), fibre = field(s, rnd, 11, 222), grain = field(s, rnd, 8, 65);
  const h = 32;
  for (let row = 0; row < s / h; row++) {
    const cut = rnd() * s, knot = rnd() * s, ky = h * (0.32 + rnd() * 0.36), base = 0.87 + rnd() * 0.23;
    for (let v = 0; v < h; v++) for (let x = 0; x < s; x++) {
      const i = (row * h + v) * s + x;
      const y = v - ky, dx = edge(x - knot, s) * 0.5;
      const swirl = 1 - ramp(5, 23, dx * dx / 19 + y * y / 9);
      const seed = 1 - ramp(4, 27, dx * dx + y * y);
      const rings = Math.sin(v * 1.72 + grain[i] + 3.5 * swirl * Math.sign(y));
      const seam = 1 - ramp(0, 1.3, Math.min(edge(v, h), edge(x - cut, s)));
      const nail = 1 - ramp(0.5, 1.55, Math.hypot(edge(x - cut - 5, s), edge(v, h) - 6));
      const dust = rnd() * 2 - 1;
      const value = base - 0.37 * seam - 0.29 * nail - 0.24 * seed + 0.09 * wash[i] + 0.1 * fibre[i] +
        0.045 * rings + grain[i] * 0.06 + dust * 0.04;
      tile.put(i, 143 * value, 111 * value, 82 * value + 5 * wash[i],
        -seam * 0.62 - nail * 0.25 + 0.11 * fibre[i] + 0.046 * rings + 0.042 * dust - 0.15 * seed,
        0.74 + 0.15 * wash[i] + fibre[i] * 0.08 + seam * 0.12 - 0.25 * nail,
        0.5 + 0.35 * wash[i] + 0.14 * grain[i] + 0.08 * fibre[i]);
    }
  }
  return tile.maps('wood');
}

interface PortFinish {
  color: number;
  envMapIntensity: number;
  metalness?: number;
  /** Metres per tile for a static surface. Omit for a dressed model with its own UVs. */
  metres?: number;
  bounce?: number;
  stripe?: boolean;
  wet?: { time: { value: number }; options: WetOptions };
}

const OXIDE = `
  float rust = texelRoughness.r;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.206, 0.062, 0.024), rust * 0.86);
  metalnessFactor *= 1.0 - rust;`;

export function portMaterial(maps: ReturnType<Tile['maps']>, opts: PortFinish) {
  const { finish, ...textures } = maps;
  const { metres = finish === 'steel' ? undefined : 4, bounce, stripe, wet, ...params } = opts;
  const mat = new THREE.MeshStandardMaterial({ ...textures, ...params });
  if (bounce !== undefined) {
    mat.emissive.setHex(bounce);
    mat.emissiveMap = mat.map;
    mat.emissiveIntensity = 0.45;
  }
  if (wet) applyWet(mat, wet.time, wet.options);

  // The paint's red mask is exposed oxide. On masonry, wood and paving it's a stain
  // field, sampled again on a different bearing over several tiles. This holds up across
  // long walls even where every vertex comes from a different destructible piece.
  const paint = finish === 'steel';
  const prior = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => key + '|port-' + finish + (metres ? '-world' : '-uv') + (stripe ? '-stripe' : '');
  mat.onBeforeCompile = (sh, renderer) => {
    prior.call(mat, sh, renderer);
    if (metres) {
      sh.uniforms.uPortScale = { value: 1 / metres };
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nuniform float uPortScale;\nvarying vec2 vPortWall;')
        .replace('#include <uv_vertex>', `#include <uv_vertex>
          mat4 portWorld = modelMatrix;
          #ifdef USE_INSTANCING
            portWorld *= instanceMatrix;
          #endif
          vec3 portP = (portWorld * vec4(position, 1.0)).xyz;
          vec3 portN = abs(normalize(mat3(portWorld) * normal));
          bool portTop = portN.y > 0.5;
          vec2 portUV = portTop ? portP.xz : (portN.x > portN.z ? portP.zy : portP.xy);
          vPortWall = vec2(portP.y, portTop ? 0.0 : 1.0);
          vMapUv = portUV * uPortScale;
          vNormalMapUv = vRoughnessMapUv = vMapUv;
          #ifdef USE_EMISSIVEMAP
            vEmissiveMapUv = vMapUv;
          #endif`);
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vPortWall;');
    }
    const pigment = paint ? OXIDE : `
        float stain = texture2D(roughnessMap, mat2(0.213, -0.085, 0.085, 0.213) * vMapUv).r - 0.5;
        float dampFoot = vPortWall.y * (1.0 - smoothstep(0.0, 0.72, vPortWall.x + stain * 0.57));
        vec3 patina = vec3(1.0 + 0.73 * stain) * mix(vec3(1.0), vec3(0.50, 0.53, 0.46), dampFoot);
        ${finish === 'brick' ? 'patina *= 1.0 - 0.41 * smoothstep(3.2, 9.0, vPortWall.x + stain);' : ''}
        ${stripe ? `
        // Let the same joints, scuffs and rough aggregate show through the traffic paint.
        float paint = smoothstep(0.18, 0.51, texelRoughness.r + 1.6 * (sampledDiffuseColor.r - 0.35));
        patina *= mix(vec3(1.0), vec3(1.54, 1.08, 0.26), paint);` : ''}
        diffuseColor.rgb *= patina;
        totalEmissiveRadiance *= patina;
        ${wet ? `
        // Ground's rain model owns the mirror. Vary only the aggregate left above it.
        float grit = (texelRoughness.g - 0.79) * uWet4 + 0.15 * stain;
        roughnessFactor = mix(roughnessFactor, clamp(roughnessFactor + grit, 0.16, 1.0), 1.0 - puddle);` : `
        roughnessFactor = clamp(roughnessFactor + 0.14 * stain - 0.12 * dampFoot, 0.18, 1.0);`}`;
    sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_begin>', `{
      ${pigment}
    }
    #include <normal_fragment_begin>`);
    if (wet) {
      // Smooth the solid's relief under standing water before Ground adds its rain rings.
      sh.fragmentShader = sh.fragmentShader.replace('#include <normal_fragment_maps>',
        '#include <normal_fragment_maps>\nnormal = normalize(mix(normal, nonPerturbedNormal, puddle));');
    }
  };
  return mat;
}

const OWNERS = ['KSTU', 'DNKU', 'RHKU', 'YMKU', 'NGPU', 'TKRU'];

/** Six rows of faded shipping marks. Only the centre 2 m appear on the short ends. */
function stencilAtlas() {
  const c = document.createElement('canvas'), rnd = mulberry32(1707);
  c.width = 640;
  c.height = 280 * OWNERS.length;
  const g = c.getContext('2d')!;
  const white = '#ede9d6', black = '#1c2123', gold = '#e7aa3e';
  const label = (s: string, x: number, y: number, size: number, ink = white) => {
    g.fillStyle = ink;
    g.font = 'bold ' + size + 'px monospace';
    g.fillText(s, x, y);
  };
  for (const [j, owner] of OWNERS.entries()) {
    g.setTransform(1, 0, 0, 1, 0, j * 280);
    const serial = Math.floor(rnd() * 900000 + 100000);
    // The box code and plate, lifting arrows and a striped handling warning.
    label(owner + ' ' + serial, 224, 52, 18);
    g.strokeStyle = white;
    g.lineWidth = 2;
    g.strokeRect(349, 36, 16, 20);
    label(String(j + 2), 352, 52, 18);
    label('22G1', 224, 73, 15);
    for (const x of [70, 542]) {
      label('↑↑', x, 232, 21);
      g.fillRect(x, 234, 25, 2);
    }
    g.save();
    g.translate(383, j % 2 ? 153 : 105);
    g.rotate(Math.PI / 4);
    g.fillStyle = white;
    g.fillRect(-18, -18, 36, 36);
    g.fillStyle = j % 3 === 0 ? '#b34330' : gold;
    g.fillRect(-15, -15, 30, 30);
    g.restore();
    label('!', 377, j % 2 ? 162 : 114, 24, black);
    g.fillStyle = black;
    g.fillRect(229, 185, 56, 32);
    label('MAX GROSS', 233, 195, 8);
    label('30 480 KG', 233, 205, 8);
    label('67 200 LB', 233, 214, 8);
    // A fleet stencil on the long side and the small inspection plate at the other end.
    const x = j % 2 ? 461 : 53;
    g.globalAlpha = 0.77;
    label(owner.slice(0, 3), x, 149, 64);
    g.fillRect(x, 156, 115, 5);
    g.fillRect(x + 24, 164, 91, 2);
    g.globalAlpha = 1;
    g.fillStyle = gold;
    g.fillRect(575 - x, 54, 59, 18);
    label('CAUTION', 579 - x, 67, 12, black);
    g.globalCompositeOperation = 'destination-out';
    g.fillStyle = 'rgba(0,0,0,0.65)';
    for (let k = 0; k < 1000; k++) g.fillRect(rnd() * 640, rnd() * 280, 1 + rnd() * 2, 1 + rnd() * 4);
    g.globalCompositeOperation = 'source-over';
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/**
 * Dresser batches the containers into shadowless clones. Three's clone drops the
 * source material's onBeforeCompile, so apply oxide and stamps on the actual batches.
 * The authored UVs span 2.6 m, with U centred on each face and V = (1 - height) / 2.6.
 */
export function markPortContainers(scene: THREE.Scene, paint: THREE.Texture) {
  let atlas: THREE.Texture | undefined;
  scene.traverse((o) => {
    const mat = (o as THREE.Mesh).material;
    if (!(mat instanceof THREE.MeshStandardMaterial) || !mat.userData.noShadow || mat.map !== paint || mat.userData.portStencil) return;
    applyWear(mat, 'paint');
    mat.userData.portStencil = atlas ??= stencilAtlas();
    const prior = mat.onBeforeCompile, key = mat.customProgramCacheKey();
    mat.customProgramCacheKey = () => key + '|port-stencil';
    mat.onBeforeCompile = (sh, renderer) => {
      prior.call(mat, sh, renderer);
      sh.uniforms.uPortStencil = { value: mat.userData.portStencil };
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uPortStencil;')
        .replace('#include <normal_fragment_begin>', `{
          ${OXIDE}
          // Correct the mirrored UVs on opposite faces. Use the projected centre of
          // each box to select a stable row without splitting the merged mesh.
          vec2 dx = dFdx(vMapUv), dy = dFdy(vMapUv);
          float facing = sign(dx.y * dy.x - dx.x * dy.y);
          vec2 local = vec2(2.6 * vMapUv.x * facing, 1.0 - 2.6 * vMapUv.y);
          vec2 axis = abs(vWearN.x) > abs(vWearN.z) ? vec2(0., -sign(vWearN.x)) : vec2(sign(vWearN.z), 0.);
          float origin = floor(dot(axis, vWearP.xz) - local.x + 0.17);
          float layer = floor(vWearP.y - local.y + 0.17);
          float row = floor(fract(origin * 0.327 + layer * 0.213) * ${OWNERS.length}.0);
          vec2 coord = clamp(local / vec2(5.8, 2.6) + vec2(0.5, 0.0), 0.0, 1.0);
          coord.y = (coord.y + row) / ${OWNERS.length}.0;
          vec4 ink = texture2D(uPortStencil, coord);
          float coverage = ink.a * (1.0 - step(0.5, abs(vWearN.y))) * (0.66 + 0.30 * wearN.g) * (1.0 - rust);
          diffuseColor.rgb = mix(diffuseColor.rgb, ink.rgb, coverage);
          roughnessFactor = mix(roughnessFactor, 0.75, coverage);
          metalnessFactor *= 1.0 - coverage;
        }
        #include <normal_fragment_begin>`);
    };
  });
}
