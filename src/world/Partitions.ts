import * as THREE from 'three';
import type { CollisionWorld } from './Collision';
import type { Destruction } from './Destruction';
import { cardboardTexture } from './Textures';

/** Free-standing shipping dividers. Each sheet stands on its own foot, even in a long run. */
export const BOARD = { width: 1.2, height: 2.1, depth: 0.06, cell: 0.3 };
/** Only torn sheets need subdivisions. Three segments along each cut give it a rough silhouette. */
export const CUT_SEGMENTS = 3;
/** The centre of a run, its long axis, sheet count and floor. */
export type Partition = readonly [x: number, z: number, along: 'x' | 'z', sheets: number, floor?: number];

/** Both warehouses mirror their layout in Z. All unbroken sheets share a single draw. */
export function addPartitions(walls: Destruction, runs: readonly Partition[], port: 'docks' | 'oldport') {
  const { map, surface } = cardboardTexture(port);
  const mat = new THREE.MeshStandardMaterial({
    map, roughness: 1, roughnessMap: surface, bumpMap: surface, bumpScale: .003, metalness: 0, envMapIntensity: 0.45,
  });
  const { width, height, depth, cell } = BOARD;
  for (const [x, z, along, count, y = 0] of runs) {
    for (const sign of [-1, 1]) {
      for (let i = 0; i < count; i++) {
        const u = (i - count / 2) * width;
        const x0 = x + (along === 'x' ? u : -depth / 2);
        const z0 = z + (along === 'z' ? u : -depth / 2);
        const x1 = x0 + (along === 'x' ? width : depth);
        const z1 = z0 + (along === 'z' ? width : depth);
        walls.add(x0, y, sign * z0, x1, y + height, sign * z1, mat, 'cardboard', 'cardboard', { cell });
      }
    }
  }
}

/**
 * The ordinary 4–6 m floor grid can miss a 1.2 m opening. Give each side a close approach,
 * without a hand link between them. Nav.relinkNear can join them only after a breach.
 */
export function partitionApproaches(walls: Destruction, col: CollisionWorld, nodes: THREE.Vector3[]) {
  for (const w of walls.pieces) {
    if (w.kind !== 'cardboard') continue;
    for (const side of [-1, 1]) {
      const p = w.min.clone().lerp(w.max, 0.5);
      p.y = w.min.y;
      p[w.t] += side * 0.72;
      if (!col.blocked(p, 0.5) && !nodes.some((n) => n.distanceToSquared(p) < 0.1 ** 2)) nodes.push(p);
    }
  }
}

/** A soft contact shadow under each surviving foot, including on maps without shadow maps. */
export function partitionShadows(scene: THREE.Scene, walls: Destruction) {
  const sheets = walls.pieces.filter((w) => w.kind === 'cardboard');
  if (!sheets.length) return;
  const g = new THREE.PlaneGeometry(1, 0.64, 1, 4).rotateX(-Math.PI / 2);
  const colours = [0, 0.14, 0.68, 0.14, 0].flatMap((a) => [0, 0, 0, a, 0, 0, 0, a]);
  g.setAttribute('color', new THREE.Float32BufferAttribute(colours, 4));
  const mat = new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false, vertexColors: true, polygonOffset: true, polygonOffsetFactor: -1 });
  const shade = new THREE.InstancedMesh(g, mat, sheets.reduce((n, w) => n + w.nu, 0));
  shade.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shade.frustumCulled = false;
  const m = new THREE.Matrix4();
  const turn = new THREE.Matrix4().makeRotationY(Math.PI / 2);
  let slot = 0;
  for (const w of sheets) {
    const start = slot;
    slot += w.nu;
    w.updateFoot = () => {
      const p = w.min.clone().lerp(w.max, 0.5);
      p.y = w.min.y + 0.006;
      for (let i = 0; i < w.nu; i++) {
        p[w.ua] = w.min[w.ua] + w.cu * (i + 0.5);
        m.makeScale(w.cu, 1, 1);
        if (w.ua === 'z') m.premultiply(turn);
        if (w.alive && !w.alive[i]) m.makeScale(0, 0, 0);
        shade.setMatrixAt(start + i, m.setPosition(p));
      }
      shade.instanceMatrix.needsUpdate = true;
    };
    w.updateFoot();
  }
  scene.add(shade);
}

/**
 * Keep the tape, printing and folds continuous as a sheet switches to cells. A shared cut corner
 * gets the same small offset in every neighbouring cell. The exposed edges sample the fluting
 * strip at the bottom of the atlas. Faces read correctly from both sides of the divider.
 */
export function wrapCardboard(g: THREE.BufferGeometry, min: THREE.Vector3, along: 'x' | 'z') {
  const { width, height, depth } = BOARD;
  const p = g.attributes.position, n = g.attributes.normal, uv = g.attributes.uv;
  const tile = Math.round(min[along] / width) & 1;
  const across = along === 'x' ? 'z' : 'x';
  const uIndex = along === 'x' ? 0 : 2;
  for (let i = 0; i < p.count; i++) {
    const u = (along === 'x' ? p.getX(i) : p.getZ(i)) - min[along];
    const y = p.getY(i) - min.y;
    const edge = (along === 'x' ? p.getZ(i) : p.getX(i)) - min[across];
    const face = along === 'x' ? n.getZ(i) : -n.getX(i);
    // Warp only internal cuts. Preserve the border where sheets meet and the floor contact.
    const k = Math.round(u * 100) * 17 + Math.round(y * 100) * 31 + tile;
    const du = u > 0.001 && u < width - 0.001 ? Math.sin(k * 3.17) * 0.026 : 0;
    const dy = y > 0.001 && y < height - 0.001 ? Math.sin(k * 5.41) * 0.025 : 0;
    p.setComponent(i, uIndex, min[along] + u + du);
    p.setY(i, min.y + y + dy);
    if (face) {
      const s = (u + du) / width;
      uv.setXY(i, (tile + (face > 0 ? s : 1 - s)) / 2, 0.125 + 0.875 * (y + dy) / height);
    } else {
      uv.setXY(i, (n.getY(i) ? u : y) / height, 0.02 + 0.08 * edge / depth);
    }
  }
}
