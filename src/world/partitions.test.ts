import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ROCKET_BLAST } from '../combat/Explosives';
import { Nav } from '../enemies/Nav';
import { JACKAL_AR } from '../entities/weapons/jackal';
import { CollisionWorld, pierceOf } from './Collision';
import { Debris } from './Debris';
import { Destruction } from './Destruction';
import { addPartitions, partitionApproaches } from './Partitions';

// Node has no canvas. Keep the actual layout, geometry, rounds, support and colliders.
vi.mock('./Textures', () => ({ cardboardTexture: () => ({ map: null, surface: null }) }));

function bay(along: 'x' | 'z' = 'x') {
  const scene = new THREE.Scene(), col = new CollisionWorld();
  const broke = vi.fn();
  const d = new Destruction(scene, col, { broke, changed() {} });
  const at = (u: number, y: number, offset = 0) => along === 'x'
    ? new THREE.Vector3(u, y, 4 + offset) : new THREE.Vector3(4 + offset, y, u);
  const centre = at(1.2, 0);
  addPartitions(d, [[centre.x, centre.z, along, 2]], 'docks');
  d.build();
  const sheet = d.pieces.find(w => w.min.x > -0.01 && w.min.z > -0.01)!;
  const dir = at(0, 0, 1).sub(at(0, 0));
  const shoot = (u: number, y: number) => {
    const hit = col.raycast(at(u, y, -1), dir, 2);
    if (hit) hit.collider!.wreck!(hit, dir, JACKAL_AR.damage);
    return hit;
  };
  const cut = (y: number) => {
    for (const x of [0.15, 0.45, 0.75]) {
      shoot(x, y);
      shoot(x, y);
    }
  };
  return { scene, col, d, sheet, broke, at, shoot, cut };
}

describe('Shipping dividers', () => {
  it.each(['x', 'z'] as const)('punches, then opens a sight line but no path along a %s sheet', (axis) => {
    const { col, d, at, shoot, sheet } = bay(axis);
    expect(d.pieces).toHaveLength(4);
    expect(new Set(d.pieces.map(w => w.whole.mesh)).size).toBe(1);
    const first = shoot(0.45, 1.65)!;
    expect(pierceOf(first.collider)).toBeCloseTo(0.7);
    expect(first.collider!.holdsMark!(first.point)).toBe(true);
    expect(sheet.cells).toBeNull();
    expect(col.lineOfSight(at(0.45, 1.65, -1), at(0.45, 1.65, 1))).toBe(false);
    shoot(0.45, 1.65);
    expect(first.collider!.holdsMark!(first.point)).toBe(false);
    expect(first.collider!.holdsMark!(at(0.15, 1.65))).toBe(true);
    expect(shoot(0.45, 1.65)).toBeNull();
    expect(col.blocked(at(0.6, 0), 0.35)).toBe(true);
    expect(d.stats.cells).toBe(1);
    expect(sheet.cols.every(c => c.fragment && pierceOf(c) === 0.7)).toBe(true);
    const { position, uv } = sheet.cells!.geometry.attributes;
    expect(position.count).toBe(28 * sheet.cellVerts);
    expect(position.array.every(Number.isFinite)).toBe(true);
    expect(uv.array.every(v => v >= -0.001 && v <= 1.001)).toBe(true);
  });

  it('cuts the foot, opens one route without rubble and closes it on restart', () => {
    const { scene, col, d, at, cut, sheet, broke } = bay();
    const nodes: THREE.Vector3[] = [];
    partitionApproaches(d, col, nodes);
    const nav = new Nav(col, { nodes, links: [] });
    const original = nav.snapshot();
    const [a, b] = [-0.72, 0.72].map(z => nodes.findIndex(n => n.distanceTo(at(0.6, 0, z)) < 0.001));
    const shadows = scene.children.find(c => c instanceof THREE.InstancedMesh) as THREE.InstancedMesh;
    const matrix = new THREE.Matrix4();
    const shadow = () => {
      shadows.getMatrixAt(d.pieces.indexOf(sheet) * 4, matrix);
      return matrix.determinant();
    };
    expect(nav.edges[a]).not.toContain(b);
    expect(shadow()).toBeGreaterThan(0);
    cut(0.15);
    expect(d.stats).toMatchObject({ cells: 28, opened: 1, fell: 24 });
    expect(sheet.cells!.visible).toBe(false);
    expect(broke.mock.calls.every(args => args[5] === 0)).toBe(true);
    expect(col.blocked(at(0.6, 0), 0.35)).toBe(false);
    expect(col.blocked(at(1.8, 0), 0.35)).toBe(true);
    expect(shadow()).toBe(0);
    nav.relinkNear(at(0.6, 0));
    expect(nav.edges[a]).toContain(b);
    d.reset();
    nav.restore(original);
    expect(sheet.hp).toBeNull();
    expect(sheet.cells).toBeNull();
    expect(shadow()).toBeGreaterThan(0);
    expect(col.blocked(at(0.6, 0), 0.35)).toBe(true);
    expect(nav.edges[a]).not.toContain(b);
    expect(col.colliders).toHaveLength(4);
  });

  it('leaves a vaultable base when the cut is above the floor', () => {
    const { sheet, cut } = bay();
    cut(0.75);
    expect(sheet.cols).toHaveLength(1);
    expect(sheet.cols[0].max.y).toBeCloseTo(0.6);
    expect(sheet.cols[0].vault).toBe(true);
    expect(pierceOf(sheet.cols[0])).toBeCloseTo(0.7);
  });

  it('resets a puncture even when no cells were missing, and takes blast damage', () => {
    const { sheet, shoot, d, at } = bay();
    shoot(0.15, 0.15);
    d.reset();
    shoot(0.15, 0.15);
    expect(d.stats.cells).toBe(0);
    d.blast(at(0.6, 1), ROCKET_BLAST.breach!);
    expect(sheet.cols).toHaveLength(0);
  });

  it('lets light scraps settle flat on the deck below the cut, even at 20 Hz', () => {
    const scene = new THREE.Scene(), col = new CollisionWorld();
    col.add(-1, 0, -1, 1, 3, 1);
    col.add(0, 3, 0, 1.2, 5.1, 0.06, 'cardboard');
    const debris = new Debris(scene, col, 1);
    debris.throw(new THREE.Vector3(0.6, 5, 0), new THREE.Vector3(), 0, 0xffffff, new THREE.Vector3(0.2, 0.01, 0.1), true);
    for (let i = 0; i < 40; i++) debris.update(0.05);
    const matrix = new THREE.Matrix4();
    (scene.children[0] as THREE.InstancedMesh).getMatrixAt(0, matrix);
    expect(matrix.elements[13]).toBeCloseTo(3.005, 4);
    expect(matrix.elements[5]).toBeCloseTo(0.01);
  });
});
