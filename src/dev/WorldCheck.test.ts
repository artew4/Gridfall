import { Vector3 } from 'three';
import { expect, it } from 'vitest';
import { CollisionWorld } from '../world/Collision';
import { crossesSolid } from './WorldCheck';

it.each(['x', 'z'] as const)('checks both coordinates beside a 6 cm partition across %s', axis => {
  const col = new CollisionWorld();
  const p = (t: number, u: number) => axis === 'x' ? new Vector3(3 + t, 0, u) : new Vector3(u, 0, 3 + t);
  const a = p(-0.03, 0.1), b = p(0.03, 2.5);
  const wall = col.add(a.x, 0, a.z, b.x, 2.1, b.z, 'cardboard');
  expect(crossesSolid({ col }, p(-1, 0.5), p(-1, 1.5), 0)).toBeNull();
  expect(crossesSolid({ col }, p(-1, 1.5), p(1, 1.5), 0)).toBe(wall);
  expect(crossesSolid({ col }, p(-1, 3), p(1, 3), 0)).toBeNull();
  expect(crossesSolid({ col }, p(-1, 1.5), p(1, 1.5), 3)).toBeNull();
});
