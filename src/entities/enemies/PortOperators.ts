import * as THREE from 'three';
import { mulberry32 } from '../../core/math';

/**
 * Port uniforms, drawn directly into indexed buffers in the merc's joint spaces.
 * The body faces +Z. Dimensions below are millimetres. A section describes a
 * cross-section of a limb or piece of equipment from bottom to top. Changing
 * the slope and shade at a crease gives the fabric folds depth at a distance.
 */
type Section = [y: number, radiusX: number, radiusZ: number, z?: number, shade?: number, slopeX?: number, x?: number, slopeZ?: number];
type Point = [x: number, y: number, z: number];
type Layer = 'body' | 'glow' | 'visor';
export type OperatorTemplate = Map<string, Partial<Record<Layer, THREE.BufferGeometry>>>;
type Colours = { armor: number; cloth: number; boots: number; webbing: number; team: number };

const box = new THREE.BoxGeometry();
const up = new THREE.Vector3(0, 1, 0);
const v = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler(), colour = new THREE.Color();
const power = (x: number, p: number) => Math.abs(x) < 1e-8 ? 0 : Math.sign(x) * Math.pow(Math.abs(x), p);

const printSize = 128;
let camo: THREE.DataTexture | undefined;
/** A seamless, mipmapped olive print shared by both teams. The cotton weave
 * comes from the same material finish as the player's sleeves. */
export function portCamo() {
  if (camo) return camo;
  const random = mulberry32(5717), size = printSize, wrap = size - 1;
  const data = new Uint8Array(size * size * 4).fill(255);
  // Overlapping runs of ink break up the contours of the large patches.
  for (const [red, green, blue, count, radius] of [
    [177, 185, 164, 23, 12], [147, 133, 111, 21, 8], [91, 103, 94, 25, 5], [217, 210, 192, 36, 3],
  ]) {
    for (let i = 0; i < count; ++i) {
      let x = random() * size, y = random() * size;
      const slope = random() - .5;
      for (let n = 0; n < 7; ++n) {
        const r = radius * (.26 + .75 * random());
        for (let dy = -Math.ceil(r); dy <= r; ++dy) for (let dx = -Math.ceil(r); dx <= r; ++dx) {
          if (dx * dx + dy * dy > r * r) continue;
          const j = 4 * (((x + dx) & wrap) + size * ((y + dy) & wrap));
          data[j] = red;
          data[j + 1] = green;
          data[j + 2] = blue;
        }
        x += .74 * r;
        y += r * (slope + random() - .5);
      }
    }
  }
  // Solid parts sample the centre of this white texel in the same draw as the cloth.
  data.fill(255, 0, 4);
  camo = new THREE.DataTexture(data, size, size);
  camo.wrapS = camo.wrapT = THREE.RepeatWrapping;
  camo.magFilter = THREE.LinearFilter;
  camo.minFilter = THREE.LinearMipmapLinearFilter;
  camo.generateMipmaps = true;
  camo.userData.shared = true;
  camo.needsUpdate = true;
  return camo;
}

/** One buffer per pivot and surface. Only used when a template is first made. */
class Surface {
  private xyz: number[] = [];
  private rgb: number[] = [];
  private triangles: number[] = [];
  private fabric: [number, number][] = [];
  constructor(private cloth: number, private printOffset: number) {}

  private vertex(x: number, y: number, z: number, shade: number) {
    this.xyz.push(x * .001, y * .001, z * .001);
    this.rgb.push(colour.r * shade, colour.g * shade, colour.b * shade);
  }

  /** Exponent 1 is round. Lower values square the profile for sewn pockets and moulded shells. */
  shape(c: number, rows: Section[], segments = 12, exponent = 1, x = 0, y = 0, z = 0, rotation?: THREE.Quaternion) {
    colour.setHex(c);
    const start = this.xyz.length / 3;
    for (const [height, rx, rz, dz = 0, shade = 1, slopeX = 0, dx = 0, slopeZ = 0] of rows) {
      const base = this.xyz.length / 3;
      for (let i = 0; i < segments; ++i) {
        const a = i * Math.PI * 2 / segments;
        const sx = power(Math.sin(a), exponent), sz = power(Math.cos(a), exponent);
        v.set(dx + rx * sx, height + sx * slopeX + sz * slopeZ, dz + rz * sz);
        if (rotation) v.applyQuaternion(rotation);
        this.vertex(v.x + x, v.y + y, v.z + z, shade);
        if (base > start) {
          const b = base + i, n = base + (i + 1) % segments;
          this.triangles.push(b - segments, n - segments, b, b, n - segments, n);
        }
      }
    }
    // Split the edge normals so a flat end doesn't pinch a round surface.
    for (const top of [false, true]) {
      const ring = top ? start + segments * (rows.length - 1) : start;
      const cap = this.xyz.length / 3;
      for (let i = 0; i < segments; ++i) {
        const j = (ring + i) * 3;
        this.xyz.push(this.xyz[j], this.xyz[j + 1], this.xyz[j + 2]);
        this.rgb.push(this.rgb[j], this.rgb[j + 1], this.rgb[j + 2]);
        if (i >= 2) this.triangles.push(cap, cap + i - (top ? 1 : 0), cap + i - (top ? 0 : 1));
      }
    }
    if (c === this.cloth) this.fabric.push([start, this.xyz.length / 3]);
  }

  strip(c: number, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) {
    const start = this.xyz.length / 3;
    colour.setHex(c);
    q.setFromEuler(e.set(rx, ry, rz));
    const p = box.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.set(p.getX(i) * w, p.getY(i) * h, p.getZ(i) * d).applyQuaternion(q);
      this.vertex(v.x + x, v.y + y, v.z + z, p.getY(i) > 0 ? 1.1 : .78);
    }
    for (const i of box.index!.array) this.triangles.push(start + i);
  }

  rod(c: number, r: number, [x, y, z]: Point, [tx, ty, tz]: Point, r2 = r) {
    v.set(tx - x, ty - y, tz - z);
    const length = v.length();
    q.setFromUnitVectors(up, v.normalize());
    this.shape(c, [[0, r, r], [length, r2, r2]], 6, 1, x, y, z, q);
  }

  finish(body: boolean) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.xyz, 3));
    if (body) {
      g.setAttribute('color', new THREE.Float32BufferAttribute(this.rgb, 3));
      const uv = new Float32Array(this.xyz.length / 3 * 2).fill(.5 / printSize);
      for (const [first, end] of this.fabric) for (let i = first; i < end; i++) {
        const j = 3 * i;
        uv[2 * i] = 2.45 * (this.xyz[j] + .86 * this.xyz[j + 2]) + this.printOffset;
        uv[2 * i + 1] = 2.45 * (this.xyz[j + 1] + .26 * this.xyz[j] - .15 * this.xyz[j + 2]);
      }
      g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    }
    g.setIndex(this.triangles);
    g.computeVertexNormals();
    g.userData.shared = true;
    return g;
  }
}

const rubber = 0x202323, binding = 0x30332e, buckle = 0x797769, trim = 0x84806d, seam = 0x666653;

/** A cloth hood under a high-cut helmet, eye protection and a wired headset. */
function helmet(h: Surface, lens: Surface, p: Colours, radio: boolean) {
  h.shape(0x323532, [
    [-142, 91, 80, -10], [-100, 103, 99, -10, .71, -9], [-80, 96, 93, -8, .98, 5],
    [-66, 82, 85, -6, .65, -6], [-47, 84, 89, 4, .94, 6], [-32, 79, 81, 5, .63, 8],
    [-15, 72, 81, 16, .94, -4], [-3, 70, 87, 16, .62, -5], [12, 81, 98, 13, .92, 0],
    [35, 91, 107, 9, 1, 6], [48, 92, 104, 7, .66, 4], [65, 94, 114, 7, 1.12, -3],
    [84, 94, 111, 6, .76], [107, 95, 106, 1, .67], [146, 92, 98, 0, .48],
  ], 16);
  // The nose pushes the fabric out between the two lenses.
  h.shape(0x373a35, [[44, 35, 18, 88], [65, 25, 16, 108], [92, 16, 15, 107], [115, 10, 10, 96]], 8);
  for (const s of [-1, 1]) {
    const angle = q.setFromEuler(e.set(-.09, s * .36, s * .045));
    h.shape(rubber, [[-34, 30, 7], [-28, 45, 14], [20, 49, 18], [31, 39, 12]], 12, .55, s * 51, 112, 99, angle);
    lens.shape(0xffffff, [[-26, 29, 7], [-22, 40, 11], [14, 43, 14], [24, 34, 9]], 12, .52, s * 55, 112, 110, angle);
    h.strip(binding, 13, 30, 106, s * 96, 114, 28, -.1, -s * .15);
  }
  h.strip(rubber, 32, 15, 19, 0, 122, 117);
  h.strip(binding, 35, 18, 19, 0, -16, 94);
  // Reinforced mouth panel, ribbing following the curve of the jaw.
  h.shape(0x282e2c, [[1, 23, 8, 98], [15, 47, 21, 96], [42, 51, 24, 93], [53, 24, 13, 101]], 12);
  for (const x of [-24, -12, 0, 12, 24]) h.strip(rubber, 4, 17, 4, x, 29, 117 - Math.abs(x) * .16);
  // Rolled rim, cloth cover, accessory rails, front bracket and rear counterweight.
  h.shape(rubber, [[107, 115, 140, -8, .67, 0, 0, 42], [120, 122, 147, -8, 1, 0, 0, 41]], 16, .86);
  h.shape(p.team, [
    [118, 121, 145, -8, .73, 0, 0, 42], [128, 123, 146, -8, 1, 0, 0, 40],
    [157, 121, 139, -10, 1, 0, 0, 26], [195, 110, 125, -12, .88, 0, 0, 10],
    [219, 89, 103, -10, 1.09], [238, 56, 68, -9], [246, 21, 32, -9],
  ], 16, .91);
  h.strip(binding, 55, 44, 13, 0, 189, 124, -.44);
  h.strip(buckle, 32, 24, 11, 0, 191, 131, -.44);
  h.strip(rubber, 24, 15, 12, 0, 191, 132, -.44);
  h.strip(p.webbing, 88, 43, 22, 0, 131, -144, .12);
  h.strip(rubber, 52, 16, 7, 0, 134, -157);
  h.strip(trim, 33, 7, 4, 0, 134, -161);
  if (radio) {
    h.strip(binding, 40, 18, 68, 0, 244, -32, .14);
    h.strip(trim, 24, 5, 28, 0, 255, -30, .14);
  }
  for (const s of [-1, 1]) {
    h.strip(p.armor, 12, 26, 74, s * 108, 187, -16, -.16, 0, s * .47);
    h.strip(binding, 10, 21, 28, s * 114, 191, -13, -.16, 0, s * .47);
    h.rod(binding, 3, [s * 24, 202, 111], [s * 44, 224, 77]);
    h.rod(binding, 3, [s * 44, 224, 77], [s * 48, 239, 30]);
    h.rod(binding, 3, [s * 48, 239, 30], [s * 49, 239, -61]);
    h.rod(binding, 3, [s * 49, 239, -61], [s * 45, 217, -104]);
    h.strip(p.webbing, 10, 17, 130, s * 116, 150, -15, -.23);
    h.strip(rubber, 6, 7, 82, s * 122, 148, -17, -.23);
    h.rod(binding, 8, [s * 98, 82, 44], [s * 50, -9, 78]);
    h.rod(binding, 7, [s * 100, 103, -24], [s * 58, 0, 65]);
    h.rod(binding, 9, [s * 50, -9, 78], [s * 14, -17, 97]);
    h.strip(p.armor, 19, 13, 14, s * 61, 10, 73, 0, .35 * s, -.5 * s);
    // Ear seals, oval shells, hinges.
    h.shape(rubber, [[-23, 45, 34], [0, 57, 48], [16, 51, 39]], 12, .82,
      s * 108, 81, -4, q.setFromEuler(e.set(0, 0, -s * Math.PI / 2)));
    h.shape(p.armor, [[0, 49, 37, 0, .7], [14, 47, 36], [21, 37, 27]], 12, .72,
      s * 117, 81, -4, q);
    h.rod(binding, 5, [s * 121, 152, -38], [s * 142, 85, -18]);
    h.rod(binding, 5, [s * 123, 153, 18], [s * 142, 85, 11]);
    h.strip(rubber, 8, 16, 37, s * 141, 82, -4);
  }
  h.rod(rubber, 4, [132, 74, 26], [94, 30, 109]);
  h.rod(rubber, 4, [94, 30, 109], [44, 27, 128]);
  h.rod(0x161b1a, 11, [54, 27, 126], [21, 28, 131], 10);
}

function waist(b: Surface, p: Colours) {
  b.shape(p.cloth, [
    [-105, 121, 82, -4, .58], [-55, 171, 118, -14, .87, 8], [2, 182, 128, -12, 1.07, -6],
    [35, 177, 115, -11, .65], [61, 177, 115], [104, 162, 108, 0, .66],
  ], 16, .79);
  b.shape(binding, [[52, 183, 132, -3, .65], [100, 177, 131, -3]], 16, .77);
  b.strip(buckle, 68, 38, 17, 0, 76, 131);
  b.strip(rubber, 42, 25, 16, 0, 76, 135);
  b.strip(p.webbing, 154, 89, 62, -6, 54, -144);
  b.strip(p.armor, 152, 40, 65, -6, 80, -149);
  for (const s of [-1, 1]) {
    b.strip(p.armor, 28, 57, 14, s * 70, 77, 123, 0, s * .32);
    for (let i = 0; i < 2; i++) {
      b.strip(p.webbing, 43, 95, 55, s * (108 + i * 36), 54, 121 - i * 26, 0, s * .65);
      b.strip(p.armor, 44, 37, 61, s * (110 + i * 36), 88, 123 - i * 26, 0, s * .65);
    }
  }
}

function carrier(t: Surface, tape: Surface, p: Colours, radio: boolean) {
  t.shape(p.cloth, [
    [73, 158, 111, 0, .67], [107, 175, 118, 0, .82, 4], [138, 161, 106, 0, .58, -13],
    [157, 167, 112, 6, 1.12, -9], [177, 158, 107, 0, .67, 10], [226, 164, 119], [356, 188, 130],
    [482, 204, 130], [555, 217, 125], [591, 210, 115], [616, 179, 110, -5, .82], [651, 101, 90, -7, .74],
  ], 16, .83);
  t.shape(p.webbing, [[212, 184, 133], [238, 195, 141], [369, 206, 148], [396, 192, 138]], 16, .68);
  // The rolled collar sits on the shoulder pivots. Uneven folds tuck under
  // the chin as the head follows the sight, without rotating with the jaw.
  t.shape(p.cloth, [
    [542, 143, 125, 10, .45, -15, 0, -26], [577, 152, 126, 14, .87, 13, 0, -32],
    [598, 137, 124, 11, .59, 9, 0, -17], [614, 145, 128, 9, .92, 3, 0, -22],
    [628, 125, 116, 10, .51, -14, 0, -16], [651, 132, 123, 6, 1, -14, 0, -15],
    [663, 112, 115, 3, .64, -8, 0, -12], [681, 114, 110, 4, .94, 6, 0, -9],
    [687, 92, 98, 1, .53, 8, 0, -4],
  ], 16, .87);
  for (const s of [-1, 1]) {
    // Cut corners leave room for the shoulder and stock.
    t.shape(p.armor, [
      [199, 144, 21, 0, .58], [211, 165, 34], [356, 173, 36, 0, .92],
      [455, 166, 38], [538, 138, 31, -s * 9], [581, 123, 23, -s * 10],
    ], 12, .43, 0, 0, s * 127);
    t.strip(p.armor, 68, 35, 258, s * 125, 602, -9, .06, 0, -s * .21);
    t.strip(p.webbing, 52, 35, 119, s * 127, 607, -15, .12, 0, -s * .21);
    t.strip(p.webbing, 58, 130, 39, s * 118, 552, -133, .44, 0, s * .11);
    t.strip(p.webbing, 58, 114, 35, s * 118, 544, 123, -.53, 0, s * .11);
    t.strip(buckle, 58, 26, 18, s * 114, 507, 163, -.25);
    t.strip(binding, 39, 19, 20, s * 114, 507, 164, -.25);
    t.strip(p.team, 46, 31, 16, s * 116, 539, 150, -.52, 0, s * .09);
    t.strip(binding, 62, 9, 18, s * 117, 562, 138, -.52, 0, s * .09);
    // Elastic cummerbund.
    for (let i = 0; i < 3; i++) t.strip(p.armor, 15, 17, 162, s * 193, 250 + i * 45, -1);
  }
  // Webbing channels, ID tape and three quick-pull magazine pouches.
  for (let i = 0; i < 3; i++) {
    const y = 394 + i * 37;
    t.strip(p.armor, 271, 20, 12, 0, y, 165);
    for (let x = -2; x <= 2; x++) t.strip(p.webbing, 9, 21, 13, x * 46, y, 166);
  }
  t.strip(binding, 147, 54, 14, -8, 460, 181);
  tape.strip(0xffffff, 120, 32, 5, -8, 460, 189);
  for (const s of [-1, 1]) t.strip(p.webbing, 29, 9, 6, s * 11 - 8, 460, 193, 0, 0, -.54 * s);
  for (const s of [-1, 0, 1]) {
    const x = s * 94, z = 187 - Math.abs(s) * 8;
    t.shape(p.armor, [[213, 38, 27, 0, .64], [221, 45, 37], [323, 45, 33], [335, 42, 30]], 8, .33, x, 0, z);
    t.strip(rubber, 68, 53, 32, x, 337, z, .04);
    t.strip(binding, 73, 11, 37, x, 362, z);
    t.strip(p.webbing, 85, 24, 10, x, 295, z + 33);
    t.strip(p.webbing, 85, 19, 10, x, 251, z + 36);
    t.strip(p.team, 20, 82, 9, x, 323, z + 32, -.18);
    t.strip(p.team, 20, 8, 53, x, 366, z + 2);
  }
  // PTT with the line routed over the left shoulder.
  t.strip(rubber, 47, 74, 30, 106, 455, 186, 0, .1, -.17);
  for (let i = 0; i < 4; i++) t.strip(seam, 26, 3, 5, 107 + i, 451 + i * 6, 201, 0, .1, -.17);
  t.rod(rubber, 5, [122, 481, 191], [151, 565, 140]);
  t.rod(rubber, 5, [151, 565, 140], [135, 615, 47]);
  t.rod(rubber, 5, [135, 615, 47], [141, 611, -95]);
  // The two rigs share the same plate and straps. A radio pack has an aerial
  // on the back corner, the flatter hydration pack has a rolled rain cover.
  const back = radio ? -221 : -195;
  t.shape(p.armor, [
    [209, 94, 38, 0, .63], [230, 129, 58], [348, 139, 61], [497, 123, 59],
    [538, 106, 48, 0, .87], [554, 72, 24],
  ], 12, .47, 0, 0, back);
  t.strip(p.team, 180, 90, 27, 0, 431, back - 57);
  t.strip(p.webbing, 161, 67, 10, 0, 434, back - 75);
  tape.strip(0xffffff, 142, 41, 5, 0, 434, back - 82);
  for (const s of [-1, 1]) t.strip(p.webbing, 41, 12, 6, s * 16, 434, back - 86, 0, 0, -.54 * s);
  for (const s of [-1, 1]) {
    t.strip(p.webbing, 22, 303, 11, s * 99, 367, back - 49, 0, s * -.4);
    t.strip(buckle, 31, 21, 11, s * 98, 345, back - 59, 0, s * -.4);
  }
  for (let i = 0; i < 4; i++) t.strip(p.webbing, 173, 17, 14, 0, 264 + i * 33, back - 61);
  if (radio) {
    t.strip(binding, 57, 178, 76, 146, 382, back + 22);
    t.rod(rubber, 10, [144, 462, -213], [144, 511, -213]);
    t.rod(rubber, 4, [144, 510, -213], [156, 741, -253], 3);
  } else {
    t.rod(p.webbing, 51, [-130, 228, -238], [130, 228, -238]);
    for (const s of [-1, 1]) t.rod(p.armor, 56, [s * 66, 228, -238], [s * 88, 228, -238]);
  }
}

function sleeve(a: Surface, tape: Surface, f: Surface, h: Surface, p: Colours, s: number) {
  a.shape(p.cloth, [
    [-338, 42, 43, -3, .65], [-309, 59, 57, -6], [-290, 65, 66, -8, .91, 9],
    [-275, 55, 55, -4, .58, 12], [-246, 69, 65, -2, 1.16, -9], [-230, 60, 60, 0, .73, -12],
    [-213, 67, 69, 0, 1.04, -8], [-161, 67, 72], [-95, 78, 82], [-33, 85, 88],
    [6, 84, 82], [37, 76, 69], [62, 55, 50], [76, 24, 23],
  ]);
  a.shape(p.cloth, [[-143, 74, 80, 0, .72], [-73, 85, 92], [-29, 89, 93], [12, 89, 88], [36, 82, 77], [48, 72, 66]], 12);
  a.strip(p.webbing, 23, 99, 103, s * 74, -64, 0, 0, 0, -s * .12);
  a.strip(p.armor, 23, 47, 104, s * 81, -39, 0, 0, 0, -s * .12);
  a.strip(binding, 9, 59, 84, s * 89, -65, 0, 0, 0, -s * .12);
  a.strip(trim, 10, 11, 42, s * 96, -69, 0);
  // Reflective tape wraps each upper arm, readable from the front and back.
  a.shape(p.team, [[-183, 71, 76, 0, 1, 4], [-131, 77, 82, 0, 1, 4]]);
  tape.shape(0xffffff, [[-173, 74, 78, 0, 1, 4], [-142, 78, 83, 0, 1, 4]]);
  f.shape(p.cloth, [
    [-326, 38, 40, 0, .68], [-296, 46, 46], [-278, 51, 52, 0, 1.05, 7],
    [-263, 45, 46, 0, .56, 9], [-248, 53, 53, 0, 1.12, -3], [-218, 48, 51, 0, .65, -12],
    [-181, 60, 57, 0, 1, 11], [-112, 66, 65, -3], [-78, 57, 55, -6, .69, -11],
    [-63, 67, 59, -9, 1.2, -10], [-43, 61, 55, -5, .76, 10], [-21, 64, 60, -3], [18, 54, 51],
  ]);
  f.shape(p.webbing, [[-327, 43, 42], [-293, 51, 50]], 10, .9);
  f.shape(p.armor, [[-119, 41, 12], [-92, 48, 17], [-31, 51, 24], [8, 41, 18]], 8, .67, 0, 0, -52);
  if (s > 0) {
    f.shape(rubber, [[-294, 52, 54], [-267, 54, 55]], 10);
    f.strip(binding, 14, 50, 42, 53, -283, 0);
    f.strip(0x121918, 8, 34, 31, 61, -283, 0);
  }
  // Trigger hand wraps a vertical grip. Support fingers curl under the fore-end.
  h.shape(p.boots, [[-42, 19, 28], [-34, 24, 41], [20, 25, 43], [39, 17, 26]], 10, .8, s * 20);
  h.shape(binding, [[-24, 12, 27], [-17, 13, 36], [19, 11, 34]], 8, .67, s * 34);
  for (let i = 0; i < 4; i++) {
    const z = 26 - i * 18, y = 31 - i * 18;
    if (s > 0) {
      h.rod(0x363732, 10, [19, -26, z], [-12, -38, z]);
      h.rod(p.boots, 9, [-12, -38, z], [-28, -10, z]);
    } else {
      h.rod(0x363732, 10, [-23, y, 22], [8, y, 31]);
      h.rod(p.boots, 9, [8, y, 31], [22, y, 13]);
    }
  }
  h.rod(p.boots, 13, [s * 19, 21, -22], [-s * 17, 29, -7]);
}

function trousers(l: Surface, k: Surface, b: Surface, p: Colours, s: number) {
  l.shape(p.cloth, [
    [-483, 66, 66], [-436, 80, 83, 4, .92, 4], [-410, 77, 74, 0, .6, 13],
    [-382, 87, 89, -4, 1.13, -12], [-367, 77, 72, -3, .7, -13],
    [-322, 85, 92, -7, .97, 14], [-217, 96, 106, -4, 1, 8], [-168, 94, 103, 1, .77, -9],
    [-120, 104, 119], [-82, 98, 118, 0, .77, 10], [-59, 104, 119, -8, .87, 3],
    [-15, 98, 107, -9], [42, 73, 75, -4, .7],
  ]);
  l.shape(p.webbing, [[-283, 94, 105, -4], [-248, 97, 107, -4]], 12);
  // Utility pouch on the free thigh, retention strap and drop holster opposite.
  const c = s < 0 ? rubber : p.armor;
  l.shape(c, [[-316, 20, 51], [-299, 30, 66], [-182, 33, 78], [-163, 26, 69]], 8, .48, s * 94);
  l.strip(p.webbing, 24, 47, 137, s * 119, -182, 0);
  l.strip(binding, 9, 53, 27, s * 128, -204, 0);
  if (s < 0) {
    l.strip(binding, 22, 126, 46, -94, -120, 24);
    l.strip(rubber, 32, 45, 107, -116, -145, -32, .37);
  }
  k.shape(p.cloth, [
    [-397, 59, 61, 0, .71], [-360, 65, 68], [-333, 76, 74, 0, 1.12, -5],
    [-319, 65, 66, 0, .54, -13], [-299, 70, 72, -3, 1.1, 2],
    [-264, 63, 69, -8, .66, 14], [-212, 74, 81, -13], [-150, 76, 77, -11],
    [-101, 69, 72, -4, .75, -8], [-71, 79, 82, 0, 1.15, 13], [-42, 71, 73], [2, 80, 81], [37, 61, 62],
  ]);
  k.shape(binding, [[-92, 82, 86], [-64, 83, 86]], 12);
  k.shape(p.webbing, [[-114, 41, 15], [-74, 68, 23], [2, 70, 31], [54, 55, 16]], 10, .64, 0, 0, 66);
  k.shape(p.armor, [[-86, 34, 7], [-51, 56, 18], [3, 57, 25], [38, 39, 9]], 10, .72, 0, 0, 83);
  for (const x of [-1, 1]) k.strip(buckle, 8, 11, 7, x * 52, -14, 94);
  b.shape(p.boots, [
    [-86, 66, 142, 49], [-47, 66, 138, 50], [-32, 61, 120, 31], [-3, 59, 99, 9],
    [39, 61, 76, -9], [86, 65, 77, -9], [106, 64, 73, -7],
  ], 12, .68);
  b.shape(0x151816, [[-110, 63, 140, 50], [-102, 69, 146, 50], [-78, 68, 146, 50]], 12, .58);
  b.shape(binding, [[79, 68, 80, -7], [113, 69, 79, -8]], 10);
  for (let i = 0; i < 4; i++) {
    const m = i % 2 ? 1 : -1;
    b.strip(seam, 71, 6, 9, 0, -6 + 17 * i, 107 - i * 12, -.48, .09 * m, .17 * m);
  }
}

export function portTemplate(p: Colours, radio: boolean, light: boolean): OperatorTemplate {
  const parts = new Map<string, Partial<Record<Layer, Surface>>>();
  const part = (pivot: string, layer: Layer = 'body') => {
    const surfaces = parts.get(pivot) ?? {};
    parts.set(pivot, surfaces);
    const surface = new Surface(p.cloth, pivot.endsWith('R') ? .46 : 0);
    surfaces[layer] = surface;
    return surface;
  };
  waist(part('body'), p);
  carrier(part('torso'), part('torso', 'glow'), p, radio);
  helmet(part('head'), part('head', 'visor'), p, radio);
  for (const [side, s] of [['L', 1], ['R', -1]] as const) {
    const fore = part('fore' + side);
    sleeve(part('arm' + side), part('arm' + side, 'glow'), fore, part('hand' + side), p, s);
    if (light) fore.strip(buckle, 12, 450, 50, 0, -420, 30);
    trousers(part('leg' + side), part('knee' + side), part('boot' + side), p, s);
  }
  const out: OperatorTemplate = new Map();
  for (const [pivot, layers] of parts) {
    const meshes: Partial<Record<Layer, THREE.BufferGeometry>> = {};
    for (const layer of ['body', 'glow', 'visor'] as const) {
      const geo = layers[layer]?.finish(layer === 'body');
      if (!geo) continue;
      if (light && pivot !== 'head') geo.scale(.88, pivot === 'torso' ? .917 : 1, 1);
      meshes[layer] = geo;
    }
    out.set(pivot, meshes);
  }
  return out;
}
