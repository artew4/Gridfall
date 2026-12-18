import { Box3, Scene, Texture, Vector3 } from 'three';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { disposeScene } from '../../core/dispose';
import { Nav } from '../../enemies/Nav';
import { CollisionWorld, pierceOf } from '../../world/Collision';
import { Destruction } from '../../world/Destruction';
import { buildOldPort, type OldPortResult } from './OldPort';
import { PORT_TERRAIN, SPAWN_PADS, WH, forwardOf, navCost } from './OldPortLayout';

// Keep the full geometry and AI graph, skipping only the canvas paintings in Node.
vi.mock('../../world/Textures', () => ({
  chainLinkTexture: () => new Texture(), cardboardTexture: () => ({ map: null, surface: null }),
}));
vi.mock('../desert/textures', () => ({ crateTexture: () => null, sandbagTexture: () => null }));
vi.mock('../jungle/textures', () => ({ plankTexture: () => null }));
vi.mock('./textures', () => ({ stencilSign: () => null }));

describe('Old Port loading lanes', () => {
  const scene = new Scene(), col = new CollisionWorld();
  const walls = new Destruction(scene, col, { broke() {}, changed() {} });
  let port: OldPortResult, nav: Nav;
  beforeAll(() => {
    col.terrain = PORT_TERRAIN;
    port = buildOldPort(scene, col, new Vector3(0.58, 0.74, 0.34).normalize(), walls);
    nav = new Nav(col, { ...port.nav, cost: navCost });
  });
  afterAll(() => { disposeScene(scene); });

  it('keeps spawn and test positions clear, including the dry dock scaffold exits', () => {
    const points = [
      ...port.survival, ...port.spawns.alpha, ...port.spawns.omega, ...port.testGoals,
      ...SPAWN_PADS.map(([x, y, z]) => new Vector3(x, y, z)), ...forwardOf('alpha'), ...forwardOf('omega'),
    ];
    expect(points.filter(p => col.blocked(p, 0.45))).toEqual([]);
    expect(port.laneProblems).toEqual([]);
    expect(nav.reachable(0).size).toBe(nav.nodes.length);
  });

  it('leaves a short walking route round each intact exterior sheet', () => {
    const outside = walls.pieces.filter(w => w.kind === 'cardboard' && w.min.x > WH.x1);
    expect(outside.length).toBeGreaterThanOrEqual(28);
    for (const w of outside) {
      const box = new Box3(w.min.clone(), w.max.clone()).expandByScalar(-0.001);
      expect(col.colliders.some(c => c.solid && !w.cols.includes(c) && box.intersectsBox(new Box3(c.min, c.max)))).toBe(false);
      const [a, b] = [-1, 1].map(side => {
        const p = box.getCenter(new Vector3()).setY(1);
        p[w.t] += side * 0.72;
        return p;
      });
      expect(nav.clear(a, b)).toBe(false);
      const path = [a, ...nav.route(a, b).map(i => nav.nodes[i])];
      expect(path[path.length - 1].distanceTo(b)).toBeLessThan(0.1);
      const distance = path.slice(1).reduce((d, p, i) => d + p.distanceTo(path[i]), 0);
      expect(distance, `detour at ${a.toArray()}`).toBeLessThan(10);
    }
  });

  it('lets a gunner hide at each steel cabinet and step clear on the open side', () => {
    expect(port.coverPoints).toHaveLength(8);
    for (const p of port.coverPoints) {
      const eye = p.clone().setY(1.42);
      const hit = [new Vector3(1, 0, 0), new Vector3(0, 0, 1), new Vector3(-1, 0, 0), new Vector3(0, 0, -1)]
        .map(dir => col.raycast(eye, dir, 0.8)).find(h => h?.collider?.surface === 'metal')!;
      const c = hit.collider!;
      expect(pierceOf(c)).toBe(0);
      const axis = hit.normal.x ? 'z' : 'x';
      const peek = p.clone();
      peek[axis] = p[axis] < (c.min[axis] + c.max[axis]) / 2 ? c.min[axis] - 0.65 : c.max[axis] + 0.65;
      for (let i = 0; i <= 6; i++) expect(col.blocked(p.clone().lerp(peek, i / 6), 0.5)).toBe(false);
      const target = eye.clone().addScaledVector(hit.normal, -4);
      expect(col.lineOfSight(peek.setY(eye.y), target)).toBe(true);
    }
  });
});
