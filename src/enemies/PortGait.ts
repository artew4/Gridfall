import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import type { Rig } from './Models';

const rotation = new THREE.Euler(), goal = new THREE.Quaternion(), inverseBody = new THREE.Quaternion();

/**
 * Solve from the hip to an ankle in the character's heading space. The knee
 * points slightly out, the boot counter-rotates to stay flat on the ground.
 * The existing body, sight, muzzle and collision transforms remain unchanged.
 */
function plant(
  leg: THREE.Group, knee: THREE.Group, boot: THREE.Group, body: THREE.Group, side: number,
  x: number, z: number, lift: number, pitch: number, spread: number,
) {
  const stance = side * spread;
  const cs = Math.cos(stance), sn = Math.sin(stance);
  const lateral = cs * x - sn * z, forward = sn * x + cs * z;
  // The heel and toe extend 90 and 190 mm from the ankle.
  const sole = .11 * Math.cos(pitch) + (pitch > 0 ? .19 : -.09) * Math.sin(pitch);
  const down = body.position.y + leg.position.y * Math.cos(body.rotation.x) - sole - lift;
  const vertical = Math.hypot(down, lateral);
  const distance = Math.hypot(vertical, forward);
  // The port gunner's thigh and shin have equal lengths.
  const bend = Math.acos(clamp(distance / -(knee.position.y + boot.position.y), 0, 1));
  leg.quaternion.setFromEuler(rotation.set(-Math.atan2(forward, vertical) - bend, stance, Math.atan2(lateral, down), 'YZX'));
  knee.rotation.x = 2 * bend;
  goal.setFromEuler(rotation.set(pitch, stance, 0, 'YXZ'));
  boot.quaternion.copy(leg.quaternion).multiply(knee.quaternion).invert().multiply(goal);
  leg.quaternion.premultiply(inverseBody);
}

/** Reuse the distance clock that emits footsteps. Strafe and retreat move the
 * feet in local velocity space. No raycasts or per-frame object allocations. */
export function portGait(rig: Rig, phase = 0, forward = 0, lateral = 0, crouch = 0, slide = 0, air = 0) {
  const feet = rig.feet;
  if (!feet) return;
  inverseBody.copy(rig.body.quaternion).invert();
  const speed = Math.hypot(forward, lateral);
  const pace = clamp(speed / 3, 0, 1), run = smoothstep(2.6, 6, speed);
  const active = pace * (1 - slide) * (1 - air);
  const normal = Math.max(.001, speed);
  const along = forward / normal;
  const sin = Math.sin(phase), cos = Math.cos(phase);
  for (let s = -1; s <= 1; s += 2) {
    const leg = s > 0 ? rig.legL : rig.legR;
    const knee = s > 0 ? rig.kneeL : rig.kneeR;
    // Let the jacket rise with the original gunner bob. Keep the hip socket
    // below it to leave enough reach for the supporting foot.
    leg.position.y = -.02 - Math.abs(cos) * .05 * pace;
    const swing = smoothstep(-.46 * run, .96, -s * cos);
    const stride = -s * sin * active;
    const width = s * (.043 + .032 * crouch);
    const x = width + .076 * stride * lateral / normal;
    const bias = s * lerp(.104, .01, pace) * (1 - crouch);
    let z = bias + (.281 + run * .088) * stride * along * (1 - .91 * crouch);
    z = lerp(z, s > 0 ? .23 : -.17, air);
    z = lerp(z, s > 0 ? .84 : .04, slide);
    // The heel rises first. As the foot passes the planted leg the toe
    // comes up, ready to land at the front of the stride.
    const lift = swing * active * (.083 + run * .093) * (.58 + .42 * Math.abs(along))
      * (1 + .4 * s * sin * along) * (1 - .94 * crouch)
      + air * (s > 0 ? .11 : .04);
    let roll = swing * (s * sin * .43 * along + run * .19 * Math.abs(along)) * active * (1 - crouch);
    roll += air * .22 - (s > 0 ? .7 : 0) * slide;
    plant(leg, knee, s > 0 ? feet.L : feet.R, rig.body, s, x, z, lift, roll, .12 + .24 * crouch);
  }
}
