import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../../core/math';
import type { WeaponBuild, WeaponSpec } from '../types';
import { portFinish } from './PortFinish';

// Coordinates below are in millimetres in the GLBs' gun space (+Y up, +Z
// towards the eye). Keep the moving parts in this same space until assembly.
const black = 0x141718, rubber = 0x242625, phosphate = 0x353a3c, blue = 0x444c50;
const steel = 0x636866, edge = 0x92928a, paint = 0xe9e5cd, orange = 0xea7237;
const brass = 0xc49953, hull = 0x932e23;

// A single sheet across the armoury. The labels are opaque inlaid plates,
// drawn by the same material as the metal. Blank UVs sample the white cell.
const stamps = [
  'JACKAL  AR', 'HORNET', 'KITSUNE-9', 'BOAR  M12',
  'J4-07913', 'H9-30208', 'K9-87206', 'B12-0717',
  'S   1   A', 'M-2   /   1x', 'H-7   /   1x', 'RAM',
  'R-9   214', '12  GA', '30', '40',
  '12', 'T-4', 'T-6', 'T-8',
  '1 2 3 4 5', '12 / 70', '9x19', '5.56',
] as const;
type Stamp = typeof stamps[number];
const cellW = 256, cellH = 64, cols = 4, rows = 8;
let atlas: THREE.CanvasTexture | undefined;
let stipple: THREE.DataTexture | undefined;

/** Moulded polymer. The Blender UVs repeat at 60 mm. Combine fine stippling
 * with broader marbling so the finish survives minification on a reload. */
function polymerGrain() {
  if (stipple) return stipple;
  const random = mulberry32(2028);
  const bytes = new Uint8Array(128 * 128 * 4);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const u = x * Math.PI / 64, v = y * Math.PI / 64;
    const variation = 15 * Math.sin(2 * u + Math.sin(3 * v)) + 9 * Math.sin(6 * v + 3 * u);
    const fleck = random() < .045 ? 44 : 128 + 86 * random();
    const i = (128 * y + x) * 4;
    bytes[i] = bytes[i + 1] = bytes[i + 2] = fleck + variation;
    bytes[i + 3] = 255;
  }
  stipple = new THREE.DataTexture(bytes, 128, 128);
  stipple.magFilter = THREE.LinearFilter;
  stipple.minFilter = THREE.LinearMipmapLinearFilter;
  stipple.wrapS = stipple.wrapT = THREE.RepeatWrapping;
  stipple.generateMipmaps = true;
  stipple.userData.shared = true;
  stipple.needsUpdate = true;
  return stipple;
}

/** Use the bend of the normals over each short edge as a wear mask. The
 * convex chamfers catch bare steel while the recesses retain dark oxide.
 * dressGun clones these indexed geometries for this build only. */
function wearEdges({ gun, slide, mag, mats }: WeaponBuild) {
  for (const group of [gun, slide, mag]) for (const m of group.children) {
    if (!(m instanceof THREE.Mesh) || !m.userData.gunModel) continue;
    if (m.material !== mats.frame && m.material !== mats.steel && m.material !== mats.trim) continue;
    const g: THREE.BufferGeometry = m.geometry;
    if (!g.index) continue;
    const p = g.getAttribute('position'), n = g.getAttribute('normal');
    const bend = new Float32Array(p.count);
    const sample = (a: number, b: number) => {
      const x = p.getX(a) - p.getX(b), y = p.getY(a) - p.getY(b), z = p.getZ(a) - p.getZ(b);
      const len2 = x * x + y * y + z * z;
      if (len2 > .004 ** 2 || len2 < 1e-12) return;
      const k = (x * (n.getX(a) - n.getX(b)) + y * (n.getY(a) - n.getY(b)) + z * (n.getZ(a) - n.getZ(b))) / len2;
      if (Math.abs(k) > Math.abs(bend[a])) bend[a] = k;
      if (Math.abs(k) > Math.abs(bend[b])) bend[b] = k;
    };
    const indices = g.index.array;
    for (let i = 0; i < indices.length; i += 3) {
      const a = indices[i], b = indices[i + 1], c = indices[i + 2];
      sample(a, b);
      sample(b, c);
      sample(c, a);
    }
    const colors = new Float32Array(p.count * 3);
    for (let i = 0; i < p.count; i++) {
      const axis = Math.max(Math.abs(n.getX(i)), Math.abs(n.getY(i)), Math.abs(n.getZ(i)));
      const bevel = Math.min(1, (1 - axis) * 14);
      const wear = THREE.MathUtils.clamp(bend[i] * .00068, -.52, m.material === mats.trim ? .35 : 1.65);
      const value = 1 + bevel * wear;
      colors[i * 3] = colors[i * 3 + 1] = colors[i * 3 + 2] = value;
    }
    m.material.vertexColors = true;
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
}

function markings() {
  if (atlas) return atlas;
  if (typeof document === 'undefined' || !document.createElement) return null;
  const c = document.createElement('canvas');
  c.width = cols * cellW;
  c.height = rows * cellH;
  const g = c.getContext?.('2d');
  if (!g?.fillText || !g.fillRect) return null;
  g.fillStyle = '#fff';
  g.fillRect(0, 0, c.width, c.height);
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const [i, text] of stamps.entries()) {
    const x = i % cols * cellW, y = Math.floor(i / cols) * cellH;
    g.fillStyle = '#26292a';
    g.fillRect(x, y, cellW, cellH);
    g.fillStyle = '#d7d4be';
    g.font = 'bold 46px monospace';
    g.fillText(text, x + cellW / 2, y + 34, 228);
  }
  atlas = new THREE.CanvasTexture(c);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 4;
  atlas.userData.shared = true;
  return atlas;
}

type Face = 'rear' | 'top' | 'left' | 'right';

/** Orient a +Z-facing part. Left-side lettering reads from muzzle to stock. */
function face(g: THREE.BufferGeometry, side: Face) {
  if (side === 'top') g.rotateX(-Math.PI / 2);
  if (side === 'left') g.rotateY(-Math.PI / 2);
  if (side === 'right') g.rotateY(Math.PI / 2);
}

/** The only retained resources are one geometry per pivot, one material per
 * build and the shared atlas. Weapon's cache owns and frees the first two. */
class Parts {
  private pieces: THREE.BufferGeometry[] = [];

  private add(g: THREE.BufferGeometry, color: number, x: number, y: number, z: number, label?: Stamp) {
    g.translate(x, y, z);
    const n = g.getAttribute('position').count;
    if (!g.index) g.setIndex(Array.from({ length: n }, (_, i) => i));
    const rgb = new THREE.Color(color);
    const colors = new Float32Array(n * 3);
    const uv = g.getAttribute('uv');
    const cell = label ? stamps.indexOf(label) : -1;
    for (let i = 0; i < n; i++) {
      rgb.toArray(colors, i * 3);
      if (cell < 0) uv.setXY(i, .5, .125);
      else uv.setXY(i, (cell % cols + .02 + uv.getX(i) * .96) / cols,
        1 - (Math.floor(cell / cols) + .05 + (1 - uv.getY(i)) * .9) / rows);
    }
    g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.pieces.push(g);
  }

  box(color: number, x: number, y: number, z: number, w: number, h: number, d: number, bevel = 0, rx = 0, rz = 0) {
    const g = bevel ? new RoundedBoxGeometry(w, h, d, 1, bevel) : new THREE.BoxGeometry(w, h, d);
    if (rx) g.rotateX(rx);
    if (rz) g.rotateZ(rz);
    this.add(g, color, x, y, z);
  }

  disc(side: Face, color: number, x: number, y: number, z: number, radius: number, length: number, steps = 16) {
    const g = new THREE.CylinderGeometry(radius, radius, length, steps).rotateX(Math.PI / 2);
    face(g, side);
    this.add(g, color, x, y, z);
  }

  /** Turn a hollow section on the bore axis. The little chamfer takes the rim light. */
  ring(color: number, x: number, y: number, z: number, inner: number, outer: number, depth: number, steps = 32) {
    const b = Math.min(.55, depth * .3, (outer - inner) * .35), d = depth / 2;
    const path = [[inner, -d], [outer, -d], [outer, d - b], [outer - b, d], [inner + b, d], [inner, d - b], [inner, -d]];
    const g = new THREE.LatheGeometry(path.map(([r, h]) => new THREE.Vector2(r, h)), steps);
    this.add(g.rotateX(Math.PI / 2), color, x, y, z);
  }

  screw(side: Face, x: number, y: number, z: number, radius = 2.4) {
    // Recess, turned head and a dark six-sided drive. Centres refer to the
    // surface of the part, so a screw sits equally proud on any face.
    const dx = side === 'left' ? -1 : side === 'right' ? 1 : 0;
    const dy = side === 'top' ? 1 : 0, dz = side === 'rear' ? 1 : 0;
    const layer = (offset: number, color: number, r: number, depth: number, n: number) =>
      this.disc(side, color, x + dx * offset, y + dy * offset, z + dz * offset, r * radius, depth, n);
    layer(.02, black, 1.16, .32, 12);
    layer(.22, steel, .9, .42, 12);
    layer(.45, black, .48, .1, 6);
  }

  label(side: Face, text: Stamp, x: number, y: number, z: number, w: number, h: number) {
    if (!atlas) return;
    const g = new THREE.PlaneGeometry(w, h);
    face(g, side);
    this.add(g, 0xffffff, x, y, z, text);
  }

  attach(parent: THREE.Group, mat: THREE.Material, pivot = false) {
    if (!this.pieces.length) return;
    const g = mergeGeometries(this.pieces)!;
    for (const piece of this.pieces) piece.dispose();
    g.scale(.001, .001, .001);
    if (pivot) {
      parent.updateMatrix();
      g.applyMatrix4(parent.matrix.clone().invert());
    }
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = 'Port gun details';
    parent.add(mesh);
  }
}

export function addPortGunDetails(spec: WeaponSpec, build: WeaponBuild): void {
  const { gun, slide, mag } = build;
  const model = gun.children.some(o => o.userData.gunModel);
  if (model) {
    wearEdges(build);
    const polymer = build.mats.furniture;
    polymer.map = polymer.bumpMap = polymerGrain();
    polymer.bumpScale = .00036;
  }
  const mat = new THREE.MeshStandardMaterial({
    map: markings(), vertexColors: true, metalness: .48, roughness: .46, envMapIntensity: .85,
  });
  portFinish(mat);
  const body = new Parts(), action = new Parts(), magazine = new Parts();
  switch (spec.id) {
    case 'jackal': jackal(body, action, magazine, model); break;
    case 'hornet': hornet(body, action, magazine, model); break;
    case 'kitsune9': kitsune(body, action, magazine, model); break;
    case 'boar': boar(body, action, magazine, model); break;
    case 'ram': ram(body, magazine, mag); break;
    default: mat.dispose(); return;
  }
  // The gun itself is animated by the outer pose. Only undo the independent
  // pivots' rest transforms, never a recoil offset carried over from a swap.
  body.attach(gun, mat);
  action.attach(slide, mat, true);
  magazine.attach(mag, mat, true);
}

/** Capped elevation drum, battery cover and paired clamping jaws. */
function mount(p: Parts, rifle: boolean) {
  const y = rifle ? 104 : 97.5, z = rifle ? -50 : -61;
  const rail = rifle ? 49 : 47.5;
  p.box(black, 0, rail + 3.2, z, 27, 8, 48, 1);
  for (const s of [-1, 1]) {
    p.box(phosphate, s * 14, rail + 2.8, z, 5, 11, 45, 1);
    for (const offset of [-14, 14]) p.screw(s < 0 ? 'left' : 'right', s * 16.5, rail + 3, z + offset, 3.1);
  }
  p.disc('top', rubber, 0, y + 1, -50, 9.5, 4, 24);
  p.disc('top', blue, 0, y + 4, -50, 8, 4, 24);
  p.disc('top', steel, 0, y + 6.1, -50, 6, .5);
  p.box(black, 0, y + 6.4, -50, 9, .18, 1.65);
  p.box(paint, 0, y + 4, -42, 1.3, 3, .2);
  for (let i = -3; i <= 3; i++) p.box(i === 0 ? paint : steel, i * 2.2, y + .09, -38, .75, .24, i === 0 ? 4 : 2);

  const cy = rifle ? 86 : 74;
  p.disc('left', black, -18.5, cy, z, 11, 5, 24);
  p.disc('left', blue, -23.5, cy, z, 9.5, 6.5, 24);
  p.disc('left', phosphate, -27, cy, z, 8.3, 1, 24);
  p.box(black, -27.54, cy, z, .24, 2.3, 13, 0, .35);
  for (let i = 0; i < 16; i++) {
    const a = i * Math.PI / 8;
    p.box(steel, -23.4, cy + 9.5 * Math.cos(a), z + 9.5 * Math.sin(a), 5, .76, 1.15, 0, a);
  }
}

function selector(p: Parts, x: number, y: number, z: number) {
  p.disc('left', black, x, y, z, 6, 2.4);
  p.disc('left', blue, x - 1.6, y, z, 4.7, 2);
  p.box(phosphate, x - 1, y - 1, z + 10, 4.5, 5.8, 17, 1, .1);
  for (let i = 0; i < 4; i++) p.box(steel, x - 3.4, y - 1.2, z + 7 + 3 * i, .6, 4.8, 1, 0, .22);
  p.box(orange, x - 2.7, y, z - 2.5, .38, 1.4, 3.6);
  p.label('left', 'S   1   A', x + .8, y, z - 19, 20, 5);
}

function foreSight(p: Parts, y: number, z: number) {
  p.box(phosphate, 0, y - 17, z, 24, 6, 18, 1.2);
  for (const s of [-1, 1]) {
    p.box(blue, s * 8.8, y - 6, z, 2.4, 19, 10, .7, 0, -s * .17);
    p.screw(s < 0 ? 'left' : 'right', s * 12, y - 17, z);
  }
  p.box(edge, 0, y - 2.8, z + 5, 2, 4.8, 6);
}

/** Moulded grip insert with an exposed fastener and raised diagonal ribs. */
function grip(p: Parts, x: number, z: number, rake: number) {
  p.box(0x3c3932, x, -72, z, 4.5, 65, 29, 1.9, rake);
  for (let i = -3; i <= 3; i++) {
    p.box(rubber, x - 2.4, -71 + i * 6.4, z + i * 6.4 * rake, 1, 2.8, 23, 0, .26);
  }
  p.screw('left', x - 2.25, -97, z - 25 * rake, 2.8);
  p.box(rubber, 0, -110, z - 38 * rake, -2 * x + 3, 7, 43, 2, .07);
}

function cheekRest(p: Parts, rifle: boolean) {
  // Rubber comb, a reinforced sling socket, moulded track and thumb latch.
  const x = rifle ? -21.5 : -20.5;
  const z = rifle ? 222 : 203;
  p.box(0x373532, 0, rifle ? 26 : 21.5, z, 46, 12, 137, 4, rifle ? -.016 : .024);
  p.box(0x554937, x, 11, z, 4, 10.5, 114, 1.6, rifle ? -.023 : .022);
  p.box(black, x - 2, 11, z, .6, 3.8, 106);
  const socketZ = rifle ? 154 : 123;
  p.disc('left', rubber, x - 1, -3, socketZ, 10.5, 4, 18);
  p.disc('left', steel, x - 3.2, -3, socketZ, 8.3, 1.6, 18);
  p.disc('left', black, x - 4.1, -3, socketZ, 5.7, .8);
  if (rifle) {
    p.label('left', '1 2 3 4 5', x - .12, -3.4, 202, 64, 10);
    p.box(orange, x - .2, 1.6, 214, .65, 3.5, 2.7);
    p.box(phosphate, -18.5, -30, 190, 9, 10, 65, 2.4, .26);
    for (let i = 0; i < 7; i++) p.box(steel, -23.2, -26 - i * 1.3, 175 + i * 5, .9, 6, 2, 0, -.2);
  }
}

function jackal(body: Parts, action: Parts, mag: Parts, model: boolean) {
  // Rear eyepiece with a rubber focus band, a worn metal lip and an inner
  // stop. Leave the entire projected aperture and the original red dot clear.
  body.ring(black, 0, 86, -17.5, 13.7, 20.8, 11);
  body.ring(steel, 0, 86, -12, 14.4, 18.5, 1.5);
  body.ring(phosphate, 0, 86, -11.2, 13.3, 15.6, 2.3);
  body.ring(0x1b2628, 0, 86, -79.2, 12.85, 17, 2);
  for (let i = -5; i <= 5; i++) {
    const a = i * Math.PI / 14;
    body.box(i ? rubber : orange, -16.9 * Math.sin(a), 86 + 16.9 * Math.cos(a), -11.2, .68, i % 2 ? 1.2 : 2, .32, 0, 0, a);
  }
  for (let i = 0; i < 28; i++) {
    const a = i * Math.PI / 14;
    body.box(rubber, -20.6 * Math.sin(a), 86 + 20.6 * Math.cos(a), -17.6, 2.6, 1.65, 8.8, 0, 0, a);
  }
  body.box(paint, 0, 106.3, -12, 1.6, 2.6, 1);
  mount(body, true);
  body.label('left', 'M-2   /   1x', -17.2, 86, -70, 16, 5);
  body.box(blue, 0, 61.5, -24, 29, 11.5, 7, 1);
  body.label('rear', 'M-2   /   1x', 0, 61.5, -20.38, 17, 6);
  for (const s of [-1, 1]) body.screw('rear', s * 11, 61.5, -20.5, 1.35);

  // Folded rear leaf with a hinge and an indexed top rail.
  if (model) {
    grip(body, -15.8, 40, -.19);
    cheekRest(body, true);
    body.box(phosphate, 0, 50.8, 45, 25, 6.5, 37, 1);
    body.disc('left', black, 0, 53, 56, 4, 31);
    body.screw('left', -15.5, 53, 56);
    body.box(steel, 0, 54.5, 39, 9, 1.8, 23, .6);
    for (let i = 0; i < 5; i++) body.box(black, 0, 55.35, 33 + 3 * i, 8, .4, 1);
    body.label('top', 'T-4', 0, 49.14, 17.5, 12, 4);
    body.label('top', 'T-6', 0, 49.14, -2.5, 12, 4);
    body.label('top', 'T-8', 0, 49.14, -102.5, 12, 4);
    selector(body, -22.6, -8, 30);
    body.label('left', '5.56', -20.9, -38, -131, 31, 9);
    for (let i = 0; i < 4; i++) body.box(steel, -24.4, -13 + i * 3, -88, .75, 1.2, 7);
    for (let i = 0; i < 5; i++) body.box(black, -22.2, 5.5, -232 - i * 40, .65, 12.5, 24);
  }
  body.ring(blue, 0, 0, 84, 12.6, 17, 7, 24);
  body.box(black, -23.15, 20, -14, .7, 4, 130);
  body.box(steel, -23.2, 17.75, -14, .8, .85, 123);
  body.label('left', 'JACKAL  AR', -23.14, 28.5, -113, 62, 10.5);
  body.label('left', 'J4-07913', -23.14, 10, 22, 38, 6.8);
  for (const z of [-174, -84, 57]) body.screw('left', -23, 12, z, 3.1);
  foreSight(body, 67, -410);

  // Reciprocating handle on the right, with a transverse pin and grip cuts.
  action.box(phosphate, 36, 19, 10, 11, 15, 18, 1.8);
  action.screw('right', 41.5, 19, 10, 3.4);
  for (let i = 0; i < 4; i++) action.box(rubber, 32 + i * 2.6, 19, 19.2, 1, 11, .8);
  // Pressed ribs follow the bend of the box magazine.
  for (const z of [-108, -150]) {
    mag.box(blue, -13.6, -85, z, 1.8, 56, 4.5, .7, .07);
    mag.box(blue, -13.6, -142, z - 11.6, 1.8, 64, 4.5, .7, .31);
  }
  mag.label('left', '30', -14.1, -87, -127, 13, 9);
}

function hornet(body: Parts, action: Parts, mag: Parts, model: boolean) {
  // A square shock hood with a stepped seal and a rear brightness keypad.
  mount(body, false);
  for (const s of [-1, 1]) {
    body.box(blue, s * 17.3, 75.5, -60, 4.2, 39, 54, 1.4);
    body.box(black, s * 14.45, 78, -34, 2.65, 30.8, 4.5, .6);
    body.screw('rear', s * 16.6, 88, -32.9, 1.5);
    body.screw('left', -19.4, 60, -61 + s * 17);
  }
  body.box(phosphate, 0, 95, -60, 36.5, 5, 53, 1.4);
  body.box(black, 0, 92.4, -34, 29, 2.4, 4);
  body.box(black, 0, 59.4, -33.2, 36, 11, 7.5, 1.3);
  for (const s of [-1, 1]) {
    body.box(blue, s * 6.8, 59.2, -29.4, 11, 7, 2, .75);
    body.box(paint, s * 6.8, 59.2, -28.35, 5.3, 1, .24);
    body.screw('rear', s * 15, 59.4, -29.45, 1.3);
  }
  body.box(paint, 6.8, 59.2, -28.3, 1, 5.3, .25);
  body.label('rear', 'H-7   /   1x', 0, 95, -33.35, 17, 4.1);
  body.label('left', 'HORNET', -22.15, 14.2, -137, 54, 9);
  body.label('left', 'H9-30208', -22.15, 7, 10, 41, 7);
  // Shoulder behind the muzzle device, across the gap in the shroud model.
  body.disc('rear', blue, 0, 12, -390, 8.9, 22, 20);
  body.disc('rear', black, 0, 12, -387, 9.8, 2.6, 20);
  foreSight(body, 54, -345);
  if (model) {
    selector(body, -21.2, -16, 28);
    grip(body, -15.2, 41, -.18);
    for (const s of [-1, 1]) {
      body.disc('rear', steel, s * 12, 4, 168, 5.4, 3);
      body.disc('rear', phosphate, s * 12, 4, 176, 6.5, 12);
      body.screw(s < 0 ? 'left' : 'right', s * 18, 8, 190, 4.5);
    }
    body.box(rubber, 0, 17, 194, 39, 8, 27, 2, -.09);
    for (let i = 0; i < 6; i++) body.box(steel, -19.3, -33 + i * 8, 208, .85, 2, 6);
    for (let i = 0; i < 4; i++) {
      const z = -232 - 30 * i;
      body.box(black, -16.3, 19, z, 1, 11, 17);
      body.box(black, 0, 29.1, z, 9, .65, 17);
    }
    for (const z of [-188, -90, 37]) body.screw('left', -22, 27.5, z);
    for (const s of [-1, 1]) body.disc('rear', phosphate, s * 12, 4, 60, 6, 9);
  }
  action.box(rubber, 0, 37, 58, 38, 9, 8, 1.4);
  for (const s of [-1, 1]) {
    action.screw('rear', s * 13.8, 37, 62, 1.65);
    for (let i = 0; i < 3; i++) action.box(steel, s * (4 + 2.6 * i), 37, 62, 1.2, 6, .7);
  }
  action.box(orange, 0, 37, 62.1, 1.5, 3, .4);
  for (let i = 0; i < 5; i++) {
    mag.disc('left', black, -11.8, -75 - 18 * i, -100, 2.3, 1, 10);
    mag.disc('left', brass, -12.3, -75 - 18 * i, -100, 1.45, .2, 10);
  }
  mag.label('left', '40', -12.1, -157, -91, 13, 8);
}
function kitsune(body: Parts, action: Parts, mag: Parts, model: boolean) {
  // Iron sights ride on the slide. The amber annulus leaves the original
  // sight point open. Keep the rear plate below the working ammo display.
  const back = model ? 91.5 : 92;
  for (const s of [-1, 1]) {
    action.disc('rear', black, s * 6.1, 43.1, back, 2.25, .6);
    action.disc('rear', paint, s * 6.1, 43.1, back + .33, 1.4, .18);
    action.screw('rear', s * 10.4, 42, back, 1.3);
    action.box(black, s * 13.6, 23.5, 95.1, 1.8, 18, 2.8, .45);
    for (let i = 0; i < 6; i++) action.box(steel, s * 13.6, 17.4 + i * 2.5, 96.6, 1.85, .72, .6);
    action.screw('rear', s * 11.6, 11.7, 95, 1.45);
  }
  action.label('rear', 'K9-87206', 0, 11.65, 95.15, 17, 4.4);
  action.ring(orange, 0, 47.5, model ? -95 : -96.6, .65, 1.55, .65, 18);
  action.label('left', 'KITSUNE-9', model ? -16.12 : -17.12, 25.3, -14, 53, 8);
  if (model) {
    // Darken the actual bottoms of the milled cuts. The polished hood below
    // the ejection port stays on the barrel when the slide travels back.
    for (let i = 0; i < 7; i++) action.box(black, -14.98, 23.5, 58 + 5.2 * i, .35, 21, 1.7, 0, -.18);
    for (let i = 0; i < 3; i++) action.box(black, 0, 33, -86 + i * 11, 8, 1.5, 6.3, 0, .35);
    body.box(steel, 4, 33.6, -18, 7.5, 1, 31, .4);
    body.label('top', '9x19', 4, 34.18, -18, 6.7, 3.2);
    for (const s of [-1, 1]) action.screw('top', s * 8, 37.5, 71, 1.65);
    for (let i = 0; i < 9; i++) action.box(phosphate, 0, 40.52, 48 + i * 3, 9.5, .25, 1.25);
    for (let i = 0; i < 4; i++) body.box(edge, -16.85, 2, 4 + i * 2.6, .65, 3.6, 1, 0, -.18);
  }
  body.screw('left', -15.25, -4.5, -30, 2);
  for (let i = 0; i < 5; i++) mag.disc('left', black, -11, -42 - i * 12, 61, 2.7, 1.5);
  mag.label('left', '12', -11.2, -95, 71, 10, 7);
}

function boar(body: Parts, action: Parts, mag: Parts, model: boolean) {
  // Four spare shells are fixed to the side saddle. Only the single round
  // in the loader inherits the tube reload's motion and visibility.
  if (!model) body.box(rubber, -29, 4, -50, 9, 26, 72, 1.7);
  for (let i = 0; i < 4; i++) {
    const z = -74 + 16 * i;
    body.disc('top', hull, -36, 0, z, 7.25, 55, 20);
    body.disc('top', brass, -36, 28, z, 7.4, 9, 20);
    body.disc('top', 0xd9b575, -36, 33, z, 7.9, 1.3, 20);
    body.disc('top', 0x68462b, -36, 33.7, z, 3, .25);
    body.disc('top', edge, -36, 33.9, z, 2.35, .45);
    body.disc('top', rubber, -36, -26, z, 7.5, 1.5);
  }
  body.box(rubber, -46.6, 4, -50, 2.8, 21, 68, 1.1);
  body.label('left', '12  GA', -48.1, 4, -50, 34, 9);
  for (const z of [-77, -23]) body.screw('left', -48, 4, z, 2.6);
  body.label('left', 'BOAR  M12', model ? -24.35 : -25.15, 12, 17, 38, 9);
  body.label('left', 'B12-0717', -25.15, 12, -136, 44, 8);
  for (const z of [48, -104, -164]) body.screw('left', -25, 16, z, 3.5);

  // Short ghost ring, serrated top safety and a foot for the brass bead.
  const rail = model ? 44 : 49;
  body.box(phosphate, 0, rail - 1.5, 17, 29, 6, 27, 1);
  body.ring(black, 0, 53, 18, 6.9, 9.5, 5, 32);
  for (const s of [-1, 1]) {
    body.box(blue, s * 10, 51, 17, 3.6, 17, 14, .9, 0, -s * .1);
    body.box(paint, s * 10, 52.8, 24.12, 2.4, .85, .4);
    body.screw('rear', s * 10, rail - 1.3, 30.5, 1.7);
  }
  body.box(black, 0, 46, -654, 9, 7, 11, 1);
  body.box(rubber, 0, 37, 47, 15, 5, 16, 1);
  for (let i = 0; i < 4; i++) body.box(steel, 0, 39.5, 42 + 3.5 * i, 11, .8, 1.4);
  body.box(orange, 0, 37.1, 56.5, 6, .4, 2.8);
  if (model) {
    cheekRest(body, false);
    grip(body, -20.5, 88, -.09);
    body.label('left', '12 / 70', -20.64, -6.5, 144, 25, 7);
    // The heat shield has circular ports on the sides.
    for (let i = 0; i < 7; i++) body.disc('left', black, -11.4, 34, -215 - i * 31, 4.15, 2.6, 12);
    for (let i = 0; i < 6; i++) action.box(rubber, -24.7, -8, -262 - i * 23, 1, 20, 7);
  }
  action.box(steel, -21.6, 13, -214, 2.5, 3.7, 64, .5);
  action.screw('left', -22.85, 13, -239, 1.5);
  mag.disc('rear', brass, 0, -40, -50, 11.35, 1.6, 20);
  mag.disc('rear', rubber, 0, -40, -49.1, 4.15, .55);
  mag.disc('rear', edge, 0, -40, -48.8, 3.45, .6);
}

function ram(body: Parts, mag: Parts, pivot: THREE.Group) {
  // In the box builder the tapered pieces point back at the eye (Three's
  // top cap is +Y). Turn just these two pieces about their own centres.
  for (const m of pivot.children) {
    if (!(m instanceof THREE.Mesh) || !(m.geometry instanceof THREE.CylinderGeometry)) continue;
    const { radiusTop, radiusBottom } = m.geometry.parameters;
    if (radiusTop < radiusBottom) m.rotation.x = -Math.PI / 2;
  }
  // Hinged sight brackets join the long offset rail to the tube.
  for (const z of [-120, -420]) {
    body.box(blue, -40, 32, z, 46, 22, 24, 3, 0, -.23);
    body.disc('left', phosphate, -64, 43, z, 11, 11, 20);
    body.screw('left', -69.5, 43, z, 6);
  }
  body.box(phosphate, -62, 70, -120, 34, 17, 12, 2);
  for (const s of [-1, 1]) {
    body.box(blue, -62 + s * 11, 81, -120, 6.5, 18, 11, 1, 0, -s * .18);
    body.disc('rear', paint, -62 + s * 11, 84, -114.35, 1.75, .6);
    body.screw('rear', -62 + s * 11, 70, -114, 2.5);
  }
  body.box(steel, -62, 76, -420, 4.5, 13, 8, .6);
  body.box(orange, -62, 79, -416, 3.2, 5.5, .35);
  for (const z of [-517, -431, -278, -175, -148, 112]) {
    const r = z < -170 ? 37 : 44;
    body.disc('rear', phosphate, 0, 0, z, r + 2.5, 12, 32);
    body.disc('rear', steel, 0, 0, z + 4, r + 3, 1.6, 32);
  }
  body.box(blue, -42.6, 0, -37, 6, 36, 118, 2);
  body.label('left', 'RAM', -45.7, 0, -68, 37, 17);
  body.label('left', 'R-9   214', -45.7, 0, -17, 55, 12);
  for (const z of [-87, 13]) body.screw('left', -45.6, 0, z, 4);
  for (const s of [-1, 1]) {
    body.box(blue, s * 20, 39, -23, 8, 5, 200, 1.5, 0, -s * .45);
    body.screw('top', s * 20, 41.5, -86, 2.8);
  }
  body.box(blue, 0, 36, -345, 39, 5, 90, 2);
  body.label('top', 'R-9   214', 0, 38.6, -345, 34, 10);
  mag.disc('rear', 0xb9a043, 0, 0, -634, 60.8, 9, 32);
  mag.disc('rear', rubber, 0, 0, -619, 60.7, 3, 32);
  mag.disc('rear', phosphate, 0, 0, -809, 14.5, 5, 24);
}
