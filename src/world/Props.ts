import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Collider, CollisionWorld, Surface } from './Collision';
import { StaticBuilder } from './Builder';
import { breachDamage, type BreachSpec } from './Destruction';

/*
  94.0, props that break whole (docs/DESTRUCTION_PLAN.md, step 5): a crate, a pallet of goods, a jersey
  barrier. Drawn as the map draws them (its kit models, into a builder of their own), merged per
  material across every prop; one broken is hidden (its vertices collapsed), its colliders gone, and
  what it was thrown as chunks and left as a low heap (the hooks). Rounds wear a crate down; a barrier
  only a blast (a frag at its foot cracks it, two or a rocket break it).
*/

export type PropKind = 'crate' | 'jersey';

export interface PropSpec {
  hp: number;
  /** A round's damage to it × this; a blast's × `blast`. */
  round: number;
  blast: number;
  /** Its chunks' colour, the sound of its breaking, the share of its volume left as rubble. */
  colour: number;
  sound: 'masonry' | 'wood';
  bulk: number;
}

export const PROPS: Record<PropKind, PropSpec> = {
  crate: { hp: 160, round: 0.6, blast: 6, colour: 0x8a6a48, sound: 'wood', bulk: 0.3 },
  jersey: { hp: 300, round: 0.06, blast: 1, colour: 0xa09e96, sound: 'masonry', bulk: 0.55 },
};

/** What a blast `d` m off does to a prop: right by it twice its power (a frag at a barrier's foot: not quite). */
export function propBlastDamage(d: number, s: BreachSpec, kind: PropKind) {
  const dm = d <= s.breach ? s.power * 2 : breachDamage(d, s);
  return dm * PROPS[kind].blast;
}

interface Prop {
  min: THREE.Vector3;
  max: THREE.Vector3;
  kind: PropKind;
  cols: Collider[];
  hp: number;
  broken: boolean;
  /** Where its vertices sit in each material's merged mesh. */
  ranges: { mesh: THREE.Mesh; start: number; count: number }[];
}

export interface PropHooks {
  /** It broke: its middle, its size, what it was. */
  broke(p: THREE.Vector3, size: THREE.Vector3, kind: PropKind): void;
  changed(): void;
}

const _p = new THREE.Vector3();

export class Props {
  readonly props: Prop[] = [];
  private drawn: StaticBuilder[] = [];
  /** Each merged mesh's vertices as built (a reset puts them back). */
  private rest = new Map<THREE.Mesh, Float32Array>();
  /** DEV: props broken. */
  stats = { broken: 0 };

  constructor(private scene: THREE.Scene, private col: CollisionWorld, private hooks: PropHooks) {}

  /**
   * A prop over the box: its collider added now, `draw` drawing it into the builder it is given (the
   * map's dresser through `Dresser.into`); merged at `build`.
   */
  add(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, kind: PropKind, surface: Surface, draw: (b: StaticBuilder) => void, opts: { vault?: boolean } = {}): Collider {
    const c = this.col.add(x0, y0, z0, x1, y1, z1, surface);
    if (opts.vault !== undefined) c.vault = opts.vault;
    const prop: Prop = { min: c.min.clone(), max: c.max.clone(), kind, cols: [c], hp: PROPS[kind].hp, broken: false, ranges: [] };
    c.wreck = (_hit, _dir, dmg) => this.hurt(prop, dmg * PROPS[kind].round);
    c.holdsMark = () => !prop.broken;
    const b = new StaticBuilder();
    draw(b);
    this.props.push(prop);
    this.drawn.push(b);
    return c;
  }

  /** Every prop into one mesh per material (each prop's vertices a range of it). */
  build() {
    const by = new Map<THREE.Material, { prop: Prop; geos: THREE.BufferGeometry[] }[]>();
    this.drawn.forEach((b, i) => {
      for (const [mat, geos] of b.take()) (by.get(mat) ?? by.set(mat, []).get(mat)!).push({ prop: this.props[i], geos });
    });
    this.drawn = [];
    for (const [mat, list] of by) {
      const geo = mergeGeometries(list.flatMap((e) => e.geos), false);
      list.forEach((e) => e.geos.forEach((g) => g.dispose()));
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mat);
      let start = 0;
      for (const e of list) {
        const count = e.geos.reduce((n, g) => n + g.attributes.position.count, 0);
        e.prop.ranges.push({ mesh, start, count });
        start += count;
      }
      (geo.attributes.position as THREE.BufferAttribute).setUsage(THREE.DynamicDrawUsage);
      geo.computeBoundingSphere();
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false;
      mesh.userData.staticMerged = true;
      this.scene.add(mesh);
      this.rest.set(mesh, (geo.attributes.position.array as Float32Array).slice());
    }
  }

  /** A blast at `at`: every prop in its reach worn down by how near. */
  blast(at: THREE.Vector3, s: BreachSpec) {
    for (const prop of this.props) {
      if (prop.broken) continue;
      _p.set(THREE.MathUtils.clamp(at.x, prop.min.x, prop.max.x), THREE.MathUtils.clamp(at.y, prop.min.y, prop.max.y), THREE.MathUtils.clamp(at.z, prop.min.z, prop.max.z));
      const dm = propBlastDamage(_p.distanceTo(at), s, prop.kind);
      if (dm > 0) this.hurt(prop, dm);
    }
  }

  private hurt(prop: Prop, dm: number) {
    if (prop.broken || dm <= 0) return;
    prop.hp -= dm;
    if (prop.hp > 0) return;
    prop.broken = true;
    this.stats.broken++;
    for (const r of prop.ranges) {
      const a = r.mesh.geometry.attributes.position as THREE.BufferAttribute;
      (a.array as Float32Array).fill(0, r.start * 3, (r.start + r.count) * 3);
      a.addUpdateRange(r.start * 3, r.count * 3);
      a.needsUpdate = true;
    }
    for (const c of prop.cols) this.col.remove(c);
    this.hooks.broke(prop.min.clone().add(prop.max).multiplyScalar(0.5), prop.max.clone().sub(prop.min), prop.kind);
    this.hooks.changed();
  }

  /** Every prop whole again (a new match). */
  reset() {
    let any = false;
    for (const prop of this.props) {
      prop.hp = PROPS[prop.kind].hp;
      if (!prop.broken) continue;
      prop.broken = false;
      any = true;
      for (const c of prop.cols) this.col.restore(c);
    }
    this.stats.broken = 0;
    if (!any) return;
    for (const [mesh, rest] of this.rest) {
      const a = mesh.geometry.attributes.position as THREE.BufferAttribute;
      (a.array as Float32Array).set(rest);
      a.clearUpdateRanges();
      a.needsUpdate = true;
    }
    this.hooks.changed();
  }
}
