import type { Vector3 } from 'three';
import type { Combatant } from '../../combat/Team';
import type { PlayerUnit } from '../../combat/PlayerUnit';
import { ARENA } from './ArenaCtx';
import type { Seen, SenseAgent } from './Sensing';

/**
 * 12.0: the human as a viewer in the arena's sensing pass, so what he sees is spotted for his team
 * (the minimap, the bots' board) exactly like what a bot sees. His eyes: a field of view about the
 * screen's (never behind him, however alerted), checked every ARENA.spot.every s. All viewers share
 * the ray budget. The body camera has its own moving origin, so its rays are directional.
 */
export class PlayerSense implements SenseAgent {
  readonly alert = new Map<number, number>();
  readonly seen = new Map<number, Seen>();
  readonly target = null;
  readonly view: NonNullable<SenseAgent['view']>;
  /** The unit, seen as a viewer: an enemy's yaw convention (forward = (sin, cos)) and its crouch. */
  readonly self: Combatant & { yaw: number; crouch: number };

  constructor(unit: PlayerUnit, cameraPosition?: Vector3) {
    const p = unit.player;
    this.view = {
      cos: ARENA.spot.viewCos,
      every: ARENA.spot.every,
      // The game updates this position in place before sensing. Also follow
      // the lift to ADS and the transition back to the standard view.
      get eye() {
        return cameraPosition && (p.bodyCam.enabled || p.bodyCam.blend > 0) ? cameraPosition : undefined;
      },
    };
    this.self = Object.create(unit, {
      yaw: { get: () => p.yaw + Math.PI },
      crouch: { get: () => p.crouch },
    });
  }

  onSight() {}

  reset() {
    this.seen.clear();
  }
}
