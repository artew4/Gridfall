import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CollisionWorld } from './Collision';
import { StaticBuilder, worldBox } from './Builder';
import { Destruction, KINDS } from './Destruction';
import { Collapse, RACK } from './Collapse';
import { PROPS, Props, propBlastDamage, type PropKind } from './Props';
import { FRAG_BLAST, ROCKET_BLAST } from '../combat/Explosives';
import type { RayHit } from './Collision';

/* 94.0: the docks breaking: sheet steel cladding, props that break whole, pallet racks going over. */

const hitAt = (p: THREE.Vector3): RayHit => ({ dist: 1, point: p, normal: new THREE.Vector3(0, 0, -1), surface: 'wood' });

describe('94.0: sheet steel', () => {
  it('a rocket tears it wider than brick; rounds hole it slower than boards', () => {
    const gone = (kind: 'sheet' | 'brick') => {
      const d = new Destruction(new THREE.Scene(), new CollisionWorld(), { broke() {}, changed() {} });
      d.add(0, 0, 0, 10, 3.2, 0.4, new THREE.MeshStandardMaterial(), kind, 'metal');
      d.build();
      d.blast(new THREE.Vector3(5, 1.5, -0.5), ROCKET_BLAST.breach!);
      return d.stats.cells;
    };
    expect(gone('sheet')).toBeGreaterThan(gone('brick') * 1.5);
    expect(KINDS.sheet.hp / KINDS.sheet.round).toBeGreaterThan(KINDS.wood.hp / KINDS.wood.round * 4);
    // Little left on the floor: it is thin.
    expect(KINDS.sheet.bulk).toBeLessThan(KINDS.wood.bulk);
  });
});

describe('94.0: props that break whole', () => {
  function props(kinds: PropKind[]) {
    const col = new CollisionWorld();
    const scene = new THREE.Scene();
    const broke: PropKind[] = [];
    const p = new Props(scene, col, { broke: (_p, _s, k) => broke.push(k), changed() {} });
    const mat = new THREE.MeshStandardMaterial();
    const cols = kinds.map((k, i) => p.add(i * 3, 0, 0, i * 3 + 1.4, 1, 1.4, k, 'wood', (b) => b.add(worldBox(1.4, 1, 1.4, 1), mat, i * 3 + 0.7, 0.5, 0.7), { vault: true }));
    p.build();
    const mesh = scene.children.find((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh;
    return { col, p, broke, cols, mesh };
  }
  it("a crate is shot apart; a barrier shrugs off rounds; only that prop's vertices hidden", () => {
    const t = props(['crate', 'jersey']);
    expect(t.cols[0].vault).toBe(true);
    const shots = Math.ceil(PROPS.crate.hp / (34 * PROPS.crate.round));
    for (let i = 0; i < shots; i++) t.cols[0].wreck!(hitAt(new THREE.Vector3(0.7, 0.5, 0)), new THREE.Vector3(0, 0, 1), 34);
    for (let i = 0; i < 30; i++) t.cols[1].wreck!(hitAt(new THREE.Vector3(3.7, 0.5, 0)), new THREE.Vector3(0, 0, 1), 34);
    expect(t.broke).toEqual(['crate']);
    expect(t.col.colliders).toEqual([t.cols[1]]);
    const pos = t.mesh.geometry.attributes.position.array as Float32Array;
    const half = pos.length / 2;
    expect(pos.subarray(0, half).every((v) => v === 0)).toBe(true);
    expect(pos.subarray(half).some((v) => v !== 0)).toBe(true);
  });
  it('a frag at a barrier cracks it, two break it; a rocket at once', () => {
    expect(propBlastDamage(0.3, FRAG_BLAST.breach!, 'jersey')).toBeLessThan(PROPS.jersey.hp);
    expect(propBlastDamage(0.3, FRAG_BLAST.breach!, 'jersey') * 2).toBeGreaterThanOrEqual(PROPS.jersey.hp);
    expect(propBlastDamage(1, ROCKET_BLAST.breach!, 'jersey')).toBeGreaterThanOrEqual(PROPS.jersey.hp);
    // A frag a metre off a crate breaks it.
    expect(propBlastDamage(1, FRAG_BLAST.breach!, 'crate')).toBeGreaterThanOrEqual(PROPS.crate.hp);
    const t = props(['jersey']);
    t.p.blast(new THREE.Vector3(0.7, 0.3, -0.3), FRAG_BLAST.breach!);
    expect(t.broke.length).toBe(0);
    t.p.blast(new THREE.Vector3(0.7, 0.3, -0.3), FRAG_BLAST.breach!);
    expect(t.broke).toEqual(['jersey']);
  });
  it('a reset puts it back whole: drawn, the same collider', () => {
    const t = props(['crate']);
    const before = (t.mesh.geometry.attributes.position.array as Float32Array).slice();
    t.p.blast(new THREE.Vector3(0.7, 0.5, -0.5), ROCKET_BLAST.breach!);
    expect(t.col.colliders.length).toBe(0);
    t.p.reset();
    expect(t.col.colliders).toEqual(t.cols);
    expect(Array.from(t.mesh.geometry.attributes.position.array as Float32Array)).toEqual(Array.from(before));
    expect(t.p.stats.broken).toBe(0);
  });
});

describe('94.0: a pallet rack', () => {
  it('goes over across its depth, its goods flying, its colliders gone and put back on a reset', () => {
    const col = new CollisionWorld();
    const shed: string[] = [];
    let landed: string | null = null;
    const c = new Collapse(new THREE.Scene(), col, { falling() {}, shed: (_p, _v, k) => shed.push(k), landed: (_a, _b, _w, _h, k) => (landed = k), changed() {} });
    const frame = new StaticBuilder(), goods = new StaticBuilder();
    const mat = new THREE.MeshStandardMaterial();
    frame.add(new THREE.BoxGeometry(11, 0.1, 1.2), mat, 5.5, 1.5, 0.6);
    goods.add(new THREE.BoxGeometry(2, 1, 1), mat, 3, 0.8, 0.6);
    const cols = [col.add(0, 0, 0, 11, 3, 1.2, 'metal'), col.add(0, 1.45, 0, 11, 1.55, 1.2, 'metal', false)];
    c.addRack(0, 0, 0, 11, 3, 1.2, frame, goods, cols);
    // A frag by it wears it; a rocket at its far side brings it over towards +z... away from the blast.
    c.blast(new THREE.Vector3(5.5, 1, 1.9), FRAG_BLAST.breach!);
    expect(c.towers[0].state).toBe('up');
    c.blast(new THREE.Vector3(5.5, 1, 1.9), ROCKET_BLAST.breach!);
    expect(c.towers[0].state).toBe('falling');
    expect(c.towers[0].dir.z).toBe(-1);
    expect(col.colliders.length).toBe(0);
    for (let s = 0; s < RACK.fall + 0.1; s += 1 / 30) c.update(1 / 30);
    expect(shed.length).toBeGreaterThanOrEqual(8);
    expect(shed.every((k) => k === 'rack')).toBe(true);
    expect(landed).toBe('rack');
    c.reset();
    expect(col.colliders).toEqual(cols);
    expect(c.towers[0].hp).toBe(RACK.hp);
  });
});
