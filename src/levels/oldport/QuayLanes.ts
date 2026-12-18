import * as THREE from 'three';
import type { StaticBuilder } from '../../world/Builder';
import type { CollisionWorld } from '../../world/Collision';
import { BOARD, type Partition } from '../../world/Partitions';
import { CONT, SPINE } from './OldPortLayout';

/** South half. Leave the dock floor, stairs, landings and deployment zones open. */
const bays: { run: Partition; closedEnd?: -1 | 1; cabinet?: boolean }[] = [
  // The loading bay to the spine. Turn behind the end of the screen at z = 4.82.
  { run: [-20.75, SPINE.z + 1.5 * BOARD.width, 'z', 3], closedEnd: -1 },
  // Two ways round the screen north of the skip in the warehouse alley.
  { run: [-23.75, 31.3, 'x', 3] },
  // Loading lanes below the high stacks and behind the western gate.
  { run: [-10.35, 26.9, 'x', 3], closedEnd: 1, cabinet: true },
  { run: [-5.75, 6.9, 'z', 3], closedEnd: -1, cabinet: true },
  // Between the bulldozer and the eastern gate, across the route from the gangway.
  { run: [15.1, 5.82, 'z', 4] },
  // The end of the apron container. The dock-side bypass stays over 3 m wide.
  { run: [10.5 + CONT.L + 1.5 * BOARD.width, 33.25, 'x', 3], closedEnd: -1 },
  // A windbreak under the crane, leaving a lane down each rail.
  { run: [40.4, 2.3, 'x', 3] },
];
export const QUAY_PARTITIONS = bays.map(bay => bay.run);

/** Permanent switch cabinets and worn loading-bay markings, batched with the quay. */
export function addQuayCover(
  b: StaticBuilder, col: CollisionWorld,
  m: Record<'crane' | 'steelDark' | 'steel' | 'paintWhite', THREE.Material>, line: THREE.Material,
) {
  const unit = new THREE.BoxGeometry(), stripe = new THREE.PlaneGeometry();
  const turns: THREE.Vector3[] = [], coverPoints: THREE.Vector3[] = [];
  for (const { run, closedEnd, cabinet } of bays) {
    const [x, z, along, count] = run;
    const across = along === 'x', half = count * BOARD.width / 2;
    for (const s of [-1, 1]) {
      // Local u follows the sheet. Two broken lines flank its feet, so the
      // loading slot remains legible from the stacks after a breach.
      const X = (u: number, t: number) => x + (across ? u : t);
      const Z = (u: number, t: number) => s * (z + (across ? t : u));
      for (const side of [-1, 1]) for (let i = 0; i < count; i++) {
        const u = (i + 0.5) * BOARD.width - half, t = side * 0.5;
        b.add(stripe, line, X(u, t), 0.005, Z(u, t), -Math.PI / 2, 0, 0, across ? 0.94 : 0.1, across ? 0.1 : 0.94, 1);
      }
      // The four-metre grid misses both corners of a narrow bypass. Place a
      // turn each side. The graph still has to test every connecting edge.
      for (const end of [-1, 1]) if (end !== closedEnd) {
        const u = end * (half + 0.76);
        for (const t of [-0.72, 0.72]) turns.push(new THREE.Vector3(X(u, t), 0, Z(u, t)));
      }
      if (!cabinet || !closedEnd) continue;
      const centre = closedEnd * (half + 0.9);
      const cx = X(centre, 0), cz = Z(centre, 0);
      const dx = across ? 0.9 : 0.7, dz = across ? 0.7 : 0.9;
      col.add(cx - dx, 0, cz - dz, cx + dx, 1.92, cz + dz, 'metal');
      const block = (mat: THREE.Material, u: number, y: number, t: number, w: number, h: number, d: number) =>
        b.add(unit, mat, X(centre + u, t), y, Z(centre + u, t), 0, 0, 0, across ? w : d, h, across ? d : w);
      block(m.steelDark, 0, 0.09, 0, 1.8, 0.18, 1.4);
      block(m.crane, 0, 1.01, 0, 1.8, 1.66, 1.32);
      block(m.steelDark, 0, 1.88, 0, 1.8, 0.08, 1.4);
      // Double doors, recessed vents and a white band on both working faces.
      for (const side of [-1, 1]) {
        // Stand near the exposed corner. One sidestep clears the cabinet
        // without exposing the gunner to rounds through the cardboard.
        const u = centre + closedEnd * 0.48, t = side * 1.32;
        coverPoints.push(new THREE.Vector3(X(u, t), 0, Z(u, t)));
        const tip = centre + closedEnd * 1.66;
        turns.push(new THREE.Vector3(X(tip, t), 0, Z(tip, t)));
        block(m.steelDark, 0, 1, 0.66 * side, 0.022, 1.61, 0.016);
        for (const leaf of [-1, 1]) {
          block(m.paintWhite, 0.45 * leaf, 1.57, 0.66 * side, 0.86, 0.12, 0.014);
          block(m.steelDark, 0.09 * leaf, 1.01, 0.68 * side, 0.05, 0.24, 0.04);
          for (let i = 0; i < 5; i++) {
            block(m.steelDark, 0.45 * leaf, 0.42 + i * 0.09, 0.661 * side, 0.57, 0.049, 0.018);
            block(m.steel, 0.45 * leaf, 0.45 + i * 0.09, 0.68 * side, 0.57, 0.023, 0.038);
          }
        }
      }
    }
  }
  unit.dispose();
  stripe.dispose();
  return { turns, coverPoints };
}
