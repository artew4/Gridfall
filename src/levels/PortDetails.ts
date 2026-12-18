import * as THREE from 'three';
import { mulberry32 } from '../core/math';
import { StaticBuilder } from '../world/Builder';
import { DECK, HALL, WH as SHED } from './docks/DocksLayout';
import { ATRIUM, WH, WHI, WH_STAIR } from './oldport/OldPortLayout';

// One atlas shared by solid fittings and worn floor paint. Leave gutters for the mip chain.
type Patch = readonly [number, number, number, number];
const W = 1024, H = 512;
const tile = (i: number, row = 0): Patch => [i * 128 + 10, row * 128 + 10, 108, 108];
const iron = tile(0), zinc = tile(1), enamel = tile(2), red = tile(3), ivory = tile(4);
const guard: Patch = [685, 10, 36, 108], bumper = tile(6), panel = tile(7);
const fascia: Patch = [16, 414, 992, 68];
const stripe: Patch = [16, 268, 992, 40], chalk: Patch = [16, 332, 992, 40];
const hatch: Patch = [16, 400, 992, 96], tyre: Patch = [522, 138, 492, 108];

function atlas(old: boolean) {
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const g = c.getContext('2d')!;
  const rnd = mulberry32(old ? 1894 : 703);
  const gold = old ? '#c29d4f' : '#e1ab42';
  const base = old ? '#436762' : '#cf862b';
  const cream = '#e5d9bb', dark = '#292e30';
  const fill = (colour: string, x: number, y: number, w: number, h: number) => {
    g.fillStyle = colour;
    g.fillRect(x, y, w, h);
  };
  const diagonal = (x: number, y: number, w: number, h: number, pitch: number) => {
    g.save();
    g.beginPath();
    g.rect(x, y, w, h);
    g.clip();
    g.transform(1, 0, -0.85, 1, x, y);
    for (let u = -pitch; u < w + h; u += pitch) fill(gold, u, 0, pitch / 2, h);
    g.restore();
  };
  const bolts = (x: number, y: number) => {
    for (const u of [18, 110]) for (const v of [18, 110]) {
      fill('#251f1b', x + u - 4, y + v - 4, 8, 9);
      fill('#b4ab96', x + u - 3, y + v - 3, 6, 5);
      fill('#47403b', x + u - 2, y + v - 1, 4, 1);
    }
  };

  [dark, '#959894', base, '#aa4934', cream, dark, base, '#67716c'].forEach((colour, i) => fill(colour, i * 128, 0, 128, 128));
  diagonal(640, 0, 128, 128, 46);
  // A pair of chipped white bands on the cast-iron guards. The service boxes have vent slots.
  for (const y of [26, 82]) fill(cream, 768, y, 128, 20);
  bolts(768, 0);
  for (let y = 31; y < 70; y += 7) {
    fill('#22282a', 918, y, 84, 5);
    fill('#93978d', 920, y, 80, 2);
  }
  fill('#30373a', 938, 83, 44, 18);
  fill(gold, 941, 86, 38, 12);
  bolts(896, 0);

  // Numbered enamel plates. Cut the figures as if through a bridged stencil.
  for (let i = 0; i < 4; i++) {
    const x = i * 128;
    fill(dark, x, 128, 128, 128);
    fill(cream, x + 12, 140, 104, 104);
    fill(base, x + 15, 143, 98, 98);
    g.fillStyle = old ? cream : dark;
    g.textAlign = 'center';
    g.font = 'bold 82px sans-serif';
    g.fillText(old ? '0' + (i + 1) : '07', x + 64, 221, 80);
    for (const dx of [43, 83]) fill(base, x + dx, 157, 3, 65);
    bolts(x, 128);
  }
  // Bright scratches and rust flecks around the edges of fittings.
  for (let i = 0; i < 5700; i++) {
    const y = rnd() * 256, x = rnd() * (y < 128 ? W : 512);
    fill(rnd() < 0.45 ? 'rgba(230,213,181,.24)' : 'rgba(65,35,18,.38)', x, y, 0.4 + rnd() * 3, 0.4 + rnd() * 2);
  }
  for (let i = 0; i < 90; i++) {
    const h = 16 + rnd() * 45;
    fill('rgba(70,36,13,.23)', rnd() * W, 128 - h, 0.5 + rnd() * 2, h);
  }

  // Rubber dragged in an arc by a loaded forklift. Vary pressure across the tread.
  for (let i = 0; i < 64; i++) {
    const y = 140 + i * 0.73;
    g.beginPath();
    g.moveTo(522 + rnd() * 65, y);
    g.quadraticCurveTo(805, y + rnd() * 4, 1008 - rnd() * 65, y + 56);
    g.strokeStyle = 'rgba(24,22,18,' + (0.06 + rnd() * 0.35) + ')';
    g.lineWidth = 0.5 + rnd();
    g.stroke();
  }
  fill(gold, 0, 268, W, 40);
  fill(cream, 0, 332, W, 40);
  fill('#393834', 0, 400, W, 96);
  diagonal(0, 400, W, 96, 142);
  // Let the actual slab, its joints and its highlights show through the paint.
  g.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 5200; i++) {
    g.globalAlpha = 0.18 + rnd() * 0.82;
    fill('#000', rnd() * W, 256 + rnd() * 256, 1 + rnd() ** 3 * 16, 1 + rnd() * 3);
  }
  for (let i = 0; i < 180; i++) {
    const x = rnd() * W, y = 263 + rnd() * 230;
    for (let j = 0; j < 20; j++) {
      g.globalAlpha = rnd();
      fill('#000', x + rnd() * 34, y + rnd() * 14, 2 + rnd() * 14, 1 + rnd() * 5);
    }
  }
  const map = new THREE.CanvasTexture(c);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

function patch(g: THREE.BufferGeometry, [x, y, w, h]: Patch) {
  const uv = g.attributes.uv;
  for (let i = 0; i < uv.count; i++) uv.setXY(i, (x + w * uv.getX(i)) / W, 1 - (y + h * (1 - uv.getY(i))) / H);
  return g;
}

/** All mounting points are on the permanent structure. No colliders or per-frame updates. */
export function addPortDetails(scene: THREE.Scene, port: 'docks' | 'oldport'): void {
  const old = port === 'oldport';
  const b = new StaticBuilder();
  const map = atlas(old);
  const metal = new THREE.MeshStandardMaterial({ map, roughness: 0.58, metalness: 0.26, envMapIntensity: 0.58 });
  const paint = new THREE.MeshStandardMaterial({
    map, roughness: 0.86, transparent: true, depthWrite: false, opacity: old ? 0.73 : 0.8,
    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
  });
  // warehouseSpots traverses merged meshes after the build. The structure casts
  // shadows already, and the transparent paint must never cast a solid rectangle.
  paint.userData.noShadow = metal.userData.noShadow = true;

  // StaticBuilder takes its own copy. Only a handful of source shapes are needed.
  const boxes = new Map<Patch, THREE.BufferGeometry>();
  const tubes = new Map<Patch, THREE.BufferGeometry>();
  const planes = new Map<Patch, THREE.BufferGeometry>();
  function block(p: Patch, x: number, y: number, z: number, w: number, h: number, d: number, tilt = 0) {
    if (!boxes.has(p)) boxes.set(p, patch(new THREE.BoxGeometry(), p));
    b.add(boxes.get(p)!, metal, x, y, z, 0, 0, tilt, w, h, d);
  }
  const halfPi = Math.PI / 2;
  function tube(p: Patch, axis: 'x' | 'y' | 'z', x: number, y: number, z: number, r: number, length: number) {
    if (!tubes.has(p)) tubes.set(p, patch(new THREE.CylinderGeometry(1, 1, 1, 10), p));
    b.add(tubes.get(p)!, metal, x, y, z, axis === 'z' ? halfPi : 0, 0, axis === 'x' ? halfPi : 0, r, length, r);
  }
  function mark(p: Patch, x: number, z: number, length: number, width: number, alongZ = false, y = 0) {
    if (!planes.has(p)) planes.set(p, patch(new THREE.PlaneGeometry(), p));
    b.add(planes.get(p)!, paint, x, y + 0.003, z, -halfPi, 0, alongZ ? halfPi : 0, length, width, 1);
  }
  function bay(x0: number, x1: number, z0: number, z1: number, y = 0, againstWall = 0) {
    for (const a of [-1, 1]) for (const s of [-1, 1]) {
      const x = a > 0 ? x1 : x0, z = s > 0 ? Math.max(z0, z1) : Math.min(z0, z1);
      mark(chalk, x - a * 0.36, z, 0.82, 0.1, false, y);
      if (a !== againstWall) mark(chalk, x, z - s * 0.36, 0.62, 0.1, true, y);
    }
  }

  function oldApron(s: number) {
    // Both end walls can disappear all the way to the eaves. Take the gutter to the
    // fixed west corner and hang the entire bay marker from outriggers on the roof.
    const z = WH.z, x = WH.x0 + 0.26;
    block(iron, -36.5, WH.eave + 0.12, s * (z + 0.08), 18.85, 0.19, 0.19);
    block(zinc, -36.5, WH.eave + 0.21, s * (z + 0.15), 18.87, 0.05, 0.072);
    tube(zinc, 'y', x, 4.57, s * (z + 0.075), 0.067, 9.1);
    for (const y of [0.24, 2.94, 5.64, 8.34]) block(iron, x, y, s * (z + 0.066), 0.195, 0.09, 0.177);
    for (const u of [-36.97, -34.03]) {
      block(iron, u, WH.eave + 0.14, s * (z + 0.25), 0.18, 0.16, 0.86);
      block(zinc, u, 7.61, s * (z + 0.52), 0.097, 3.08, 0.11);
      block(enamel, u, 5.91, s * (z + 0.52), 1.15, 0.23, 0.54);
      block(ivory, u, 5.78, s * (z + 0.52), 1.02, 0.084, 0.42);
      for (const dx of [-0.39, 0.39]) block(iron, u + dx, 5.81, s * (z + 0.52), 0.04, 0.175, 0.45);
    }
    block(iron, -35.5, 6.06, s * (z + 0.52), 4.26, 0.17, 0.16);
    block(tile(2, 1), -35.5, 5.53, s * (z + 0.61), 1.18, 1.18, 0.095);
    for (const u of [-37.24, -33.76]) mark(stripe, u, s * (z + 2.52), 4.92, 0.14, true);
    mark(hatch, -35.5, s * (z + 0.42), 3.26, 0.33);
  }

  function oldLoft() {
    // A row of enamel pendants on alternate roof ties, clear of the skylights.
    const hood = patch(new THREE.CylinderGeometry(0.12, 0.4, 0.24, 12), enamel);
    for (const z of [-24, -8, 8, 24]) for (const x of [-41.62, -31.8]) {
      block(iron, x, 8.42, z, 0.036, 1.04, 0.036);
      block(zinc, x, 7.95, z, 0.17, 0.15, 0.17);
      b.add(hood, metal, x, 7.8, z);
      tube(ivory, 'y', x, 7.68, z, 0.353, 0.048);
    }
    hood.dispose();
    const wall = WHI.x0;
    tube(red, 'z', wall + 0.1, 7.53, 0, 0.078, 63.18);
    for (let z = -31.5; z <= 31.5; z += 4.5) block(zinc, wall + 0.08, 7.53, z, 0.208, 0.224, 0.073);
    for (const s of [-1, 1]) {
      block(panel, wall + 0.051, 6, s * 16, 0.12, 0.82, 0.6);
      tube(zinc, 'y', wall + 0.051, 6.96, s * 16, 0.024, 1.15);
      // OldPort's permanent baling press, above the hall.
      block(panel, -30.1, WH.up + 1, s * 23.604, 1.84, 1.25, 0.04);
      block(iron, -30.1, WH.up + 0.17, s * 22.8, 2.22, 0.25, 1.64);
      mark(chalk, -42.54, s * 20.36, 9.24, 0.09, true, WH.up);
      mark(chalk, -37.4, s * 17.9, 5.86, 0.1, true, WH.up);
      mark(hatch, -39.5, s * 15.06, 3.56, 0.29, false, WH.up);
    }
  }

  function docksApron(s: number) {
    // Everything below 3.2 m is tearable. Keep the motor and its service trunk
    // above it and the louvers on the opposite side to each end's neon sign.
    const face = (d: number) => s * (SHED.z1 + d);
    block(iron, 0, 4.86, face(0.22), 4.52, 0.525, 0.47);
    block(zinc, 0, 5.16, face(0.26), 4.91, 0.108, 0.565);
    block(fascia, 0, 4.81, face(0.462), 3.76, 0.24, 0.032);
    for (const x of [-2.26, 2.26]) block(enamel, x, 4.82, face(0.206), 0.29, 0.62, 0.5);
    block(panel, s * 2.63, 3.98, face(0.077), 0.6, 0.78, 0.18);
    block(iron, s * 2.63, 5.21, face(0.059), 0.137, 1.8, 0.148);
    block(zinc, s * 7.13, 6.09, face(0.05), 9.09, 0.09, 0.118);
    for (const x of [3.4, 5.8, 8.2, 10.6]) block(iron, s * x, 6.09, face(0.077), 0.074, 0.16, 0.174);
    const vent = s * 7.66;
    block(iron, vent, 4.7, face(0.13), 3.62, 1.86, 0.28);
    block(zinc, vent, 5.65, face(0.193), 3.82, 0.1, 0.408);
    for (let i = 0; i < 9; i++) block(zinc, vent, 3.94 + i * 0.184, face(0.297), 3.38, 0.069, 0.102);
    for (const dx of [-1.74, 0, 1.74]) block(iron, vent + dx, 4.695, face(0.308), 0.109, 1.819, 0.129);
    for (const x of [-1.86, 1.86]) mark(stripe, x, face(4.23), 8.32, 0.135, true);
    mark(hatch, 0, face(0.41), 3.53, 0.33);
  }

  if (old) {
    oldLoft();
    const beam = WH.up - WH.slab - 0.35; // bottom of the transverse joists
    const pipe = beam - 0.29;
    // The brick piers stand clear of both stair wells and the atrium. Keep the guards
    // on the exposed faces. A few sorting screens butt directly against the pier sides.
    for (const x of [-39.5, -31.5]) for (const z of [-31, -24, -16, -8, 0, 8, 16, 24, 31]) {
      // The four-sheet packing run at |z| = 10.75 ends flush with the 8 m pier.
      const screen = x === -31.5 && Math.abs(z) === 8;
      block(iron, x, beam - 0.1, z, 0.81, 0.18, 0.81);
      block(zinc, x, beam - 0.21, z, 0.75, 0.04, 0.75);
      for (const s of [-1, 1]) {
        if (screen && s === Math.sign(z)) continue;
        block(iron, x, 0.13, z + s * 0.36, 0.69, 0.25, 0.03);
        block(bumper, x, 0.68, z + s * 0.354, 0.694, 0.55, 0.018);
        for (const a of [-1, 1]) block(zinc, x + a * 0.326, 0.61, z + s * 0.369, 0.044, 1.12, 0.02);
      }
      if (!z) continue;
      const s = screen ? -Math.sign(z) : Math.sign(z);
      if (x === -31.5) {
        const number = 4 - Math.round(Math.abs(z) / 8);
        block(tile(number, 1), x, 1.83, z + s * 0.361, 0.54, 0.54, 0.036);
      } else if (Math.abs(z) === 24 || Math.abs(z) === 8) {
        block(panel, x, 1.64, z + s * 0.378, 0.39, 0.49, 0.071);
        tube(zinc, 'y', x, 2.99, z + s * 0.377, 0.025, 2.24);
      }
    }
    // A red fire main and an older galvanized run on the other side. The hangers
    // reach the joists, including above the two central gaps for dropping down.
    for (const [x, r, finish] of [[-30.94, 0.106, red], [-40.04, 0.075, zinc]] as const) {
      tube(finish, 'z', x, pipe, 0, r, 64.2);
      for (let z = -32; z <= 32; z += 4) {
        block(iron, x, pipe + 0.15, z, 0.046, 0.3, 0.05);
        block(zinc, x, beam - 0.02, z, 0.22, 0.05, 0.13);
        tube(iron, 'z', x, pipe, z, r + 0.028, 0.09);
        if (z % 8 === 0) tube(zinc, 'z', x, pipe, z + 0.063, r + 0.019, 0.034);
      }
    }
    // Slim roof ties between successive skylights.
    for (let z = -32; z <= 32; z += 8) {
      block(iron, -36.5, WH.eave - 0.085, z, WHI.x1 - WHI.x0 - 0.2, 0.18, 0.14);
      for (const a of [-1, 1]) block(zinc, -36.5 + a * 4.2, WH.eave - 0.49, z, 8.38, 0.066, 0.08, a * 0.094);
      block(iron, -36.5, WH.eave - 0.51, z, 0.14, 0.89, 0.16);
    }
    for (const s of [-1, 1]) {
      oldApron(s);
      // The short unloading lanes at the aprons, the side entrance and the old packing bays.
      for (const x of [-37.24, -33.76]) mark(stripe, x, s * 31.19, 4.22, 0.14, true);
      for (const z of [21.05, 22.95]) mark(stripe, -30.52, s * z, 5.85, 0.12);
      mark(hatch, -33.69, s * 24.83, 3.68, 0.36);
      mark(stripe, -35.65, s * 26.6, 3.82, 0.13, true);
      mark(stripe, -31.72, s * 26.6, 3.82, 0.13, true);
      mark(tyre, -33.65, s * 26.2, 3.9, 0.98);
      for (const z of [5.8, 13.35, 21.05, 28.7]) mark(chalk, -40.08, s * z, 5.4, 0.11, true);
      bay(-39.08, -36.36, s * 26.93, s * 28.7);
      bay(-36.93, -34.3, s * 18.9, s * 20.48);
      bay(-42.29, -40.34, s * 4.25, s * 6.78);
      bay(-37.69, -34.31, s * 24.36, s * 25.87, WH.up);
      // The two-metre drop gaps on each side of the atrium, and the stair heads.
      for (const x of [ATRIUM.x0 - 0.23, ATRIUM.x1 + 0.23]) mark(hatch, x, s * 2.5, 1.96, 0.32, true, WH.up);
      mark(hatch, (WH_STAIR.x0 + WH_STAIR.x1) / 2, s * (WH_STAIR.zTop - 0.24), 2.26, 0.26, false, WH.up);
      for (const x of [-38.24, -32.76]) mark(chalk, x, s * 5.26, 0.41, 0.12, false, WH.up);
    }
  } else {
    const underside = DECK - 0.25;
    // The open rims fit the six existing sodium lamp heads. The emitting discs
    // remain visible from the floor. A pair of bars protects the glass beneath.
    const shade = patch(new THREE.CylinderGeometry(0.52, 0.724, 0.35, 12, 1, true), iron);
    const lip = patch(new THREE.CylinderGeometry(0.732, 0.732, 0.055, 12, 1, true), zinc);
    for (const s of [-1, 1]) {
      docksApron(s);
      for (const [x, z] of [[0, 16], [-6, 8], [6, 8]]) {
        const y = SHED.h - 0.6;
        b.add(shade, metal, x, y, s * z);
        b.add(lip, metal, x, y - 0.172, s * z);
        tube(iron, 'y', x, y + 0.22, s * z, 0.37, 0.106);
        tube(zinc, 'y', x, y + 0.412, s * z, 0.063, 0.38);
        for (const a of [-1, 1]) block(iron, x, y - 0.195, s * z + a * 0.214, 1.38, 0.034, 0.028);
      }
      // Services below the roof, on the exposed trusses at z = ±4, ±12 and ±20.
      // Keep them over the sorting floor, outside the stairs, bridge and catwalks.
      for (const a of [-1, 1]) {
        const x = a * 7.52;
        tube(red, 'z', x, 6.13, s * 12, 0.104, 16.4);
        tube(zinc, 'z', x + a * 0.24, 6.13, s * 12, 0.064, 16.4);
        for (const z of [4, 12, 20]) {
          block(iron, x + a * 0.11, 6.04, s * z, 0.71, 0.065, 0.108);
          for (const dx of [-0.154, 0.384]) block(zinc, x + a * dx, 6.41, s * z, 0.034, 0.8, 0.034);
          tube(ivory, 'z', x, 6.13, s * z, 0.133, 0.123);
        }
        // Steel guard sleeves under the catwalks. The stair-side columns have a 3 cm gap.
        for (const z of [6, 18]) {
          const cx = a * 10.75;
          block(guard, cx, 0.71, s * z, 0.322, 0.91, 0.322);
          for (const y of [0.19, 1.21, underside - 0.075]) block(zinc, cx, y, s * z, 0.342, 0.151, 0.342);
        }
        block(fascia, a * 8.78, DECK - 0.125, s * 1.507, 2.8, 0.2, 0.025);
        mark(chalk, a * 11.02, s * 6.35, 9.16, 0.09, true, DECK);
        mark(chalk, a * 11.02, s * 18.8, 9.84, 0.09, true, DECK);
        mark(hatch, a * 9.4, s * 24.37, 2.1, 0.26);
      }
      // The bridge fascia, above the destructible sheet-metal office.
      block(enamel, 0, DECK - 0.125, s * 1.505, 5.8, 0.18, 0.026);
      block(tile(0, 1), 0, DECK - 0.127, s * 1.524, 0.236, 0.236, 0.024);

      // Forklift lanes branch to the two offset side doors. Broken white corners
      // denote the rack and pallet footprints, even after the goods are destroyed.
      for (const a of [-1, 1]) {
        mark(stripe, a * 1.86, s * 11.83, 13.24, 0.135, true);
        mark(stripe, a * 1.86, s * 24.07, 2.8, 0.135, true);
      }
      for (const z of [10.74, 13.22]) mark(stripe, -7.7, s * z, 11.46, 0.12);
      for (const z of [5.35, 7.65]) mark(stripe, 9.28, s * z, 8.35, 0.12);
      mark(hatch, 0, s * 11.62, 3.51, 0.36);
      mark(tyre, -0.57, s * 14.11, 4.26, 1.1, true);
      mark(tyre, 0.71, s * 14.24, 4.26, 1.1, true);
      bay(-3.31, 3.31, s * (HALL.block.cz - 1.49), s * (HALL.block.cz + 1.49));
      for (const rack of HALL.racks) bay(Math.max(-13.44, rack.x0 - 0.3), Math.min(13.44, rack.x1 + 0.3), s * (rack.z0 - 0.3), s * (rack.z1 + 0.3), 0, Math.sign(rack.x0));
      bay(-5.71, -3.73, s * 14.22, s * 16.19);
      bay(4.21, 6.19, s * 14.71, s * 16.69);
    }
    shade.dispose();
    lip.dispose();
  }

  const details = new THREE.Group();
  details.name = 'PortDetails';
  b.build(details);
  for (const m of details.children) m.receiveShadow = old;
  scene.add(details);
  for (const cache of [boxes, tubes, planes]) for (const geo of cache.values()) geo.dispose();
}
