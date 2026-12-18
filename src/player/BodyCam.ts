import type { PerspectiveCamera, Vector3 } from 'three';
import { clamp, damp, smoothstep } from '../core/math';
import type { Player } from './Player';

/**
 * Exact damped oscillator for a target held over a frame. A change of target
 * leaves the velocity continuous; a footfall or shot can add an impulse to it.
 * Decay is per second and frequency is the damped angular frequency in rad/s.
 */
export class MountSpring {
  value = 0;
  velocity = 0;

  reset() {
    this.value = this.velocity = 0;
  }

  step(target: number, dt: number, decay: number, frequency: number) {
    if (target === 0 && Math.abs(this.value) + Math.abs(this.velocity) < 1e-8) {
      this.reset();
      return 0;
    }
    const x = this.value - target, v = this.velocity;
    const d = Math.exp(-decay * dt);
    const c = d * Math.cos(frequency * dt), s = d * Math.sin(frequency * dt) / frequency;
    this.value = target + c * x + s * (v + decay * x);
    this.velocity = c * v - s * (decay * v + (decay * decay + frequency * frequency) * x);
    return this.value;
  }
}

/**
 * The chest mount moves inside the player's capsule. In the ports the aim
 * follows input first and the slower chest carries the lens after it.
 */
export class BodyCam {
  enabled = false;
  /** Map setting, kept across respawns like the player's preference. */
  port = false;
  /** Blend on entry from the intro / normal view. */
  private t = 0;
  blend = 0;
  /** Unshouldered share of that blend. At full ADS the normal sight takes over. */
  weight = 0;
  private turn = 0;
  private tilt = 0;
  stride = 0;
  side = 0;
  forward = 0;
  lift = 0;
  roll = 0;
  mountYaw = 0;
  mountPitch = 0;
  /** Shot axis in the undistorted world image, in normalized device coordinates. */
  aimX = 0;
  aimY = 0;
  /** Clear distance from the chest for the first metre of travel. */
  clearance = 1;
  private leadX = 0;
  private leadY = 0;
  sweepX = 0;
  sweepY = 0;

  get lensWeight() {
    return this.port ? this.weight + (this.blend - this.weight) * 0.38 : this.weight;
  }

  /** The port rig replaces the default bob and mouse sway as the mode comes in. */
  get portBlend() {
    return this.port ? this.blend : 0;
  }

  private readonly pan = new MountSpring();
  private readonly nod = new MountSpring();
  private readonly lateral = new MountSpring();
  private readonly longitudinal = new MountSpring();
  private readonly landing = new MountSpring();
  private brace = 0;
  private breath = 0;
  /** Additional hand motion, in weapon-camera space (metres and radians). */
  handX = 0;
  handY = 0;
  handZ = 0;
  handPitch = 0;
  handYaw = 0;
  handRoll = 0;

  reset() {
    this.t = this.blend = this.weight = 0;
    this.turn = this.tilt = this.stride = 0;
    this.side = this.forward = this.lift = this.roll = 0;
    this.mountYaw = this.mountPitch = this.leadX = this.leadY = this.aimX = this.aimY = 0;
    this.sweepX = this.sweepY = 0;
    this.clearance = 1;
    this.pan.reset();
    this.nod.reset();
    this.lateral.reset();
    this.longitudinal.reset();
    this.landing.reset();
    this.brace = this.breath = 0;
    this.handX = this.handY = this.handZ = 0;
    this.handPitch = this.handYaw = this.handRoll = 0;
  }

  land(speed: number) {
    if (this.portBlend) this.landing.velocity += 9 * speed;
  }

  update(p: Player, dt: number, time: number, yawDelta: number, pitchDelta: number, dx: number, dz: number) {
    if (!p.alive) return this.reset();
    if (!this.enabled && !this.t) return;
    if (dt <= 0) return;
    this.t = clamp(this.t + (this.enabled ? dt : -dt) / 0.36, 0, 1);
    if (!this.t) return this.reset();
    this.blend = smoothstep(0, 1, this.t);
    this.weight = this.blend * (1 - p.ads);

    // Radians per second and metres actually covered. Running into a wall,
    // jumping or sliding should let the stride settle even with W still held.
    const walking = p.onGround && !p.sliding && !p.mantling;
    this.stride = damp(this.stride, walking ? Math.min(1.45, Math.hypot(dx, dz) / (dt * 5)) : 0, 15, dt);
    const k = this.weight * (1 - p.mantleK);
    if (this.port) return this.updatePort(p, dt, yawDelta, pitchDelta, dx, dz, k);
    this.mountYaw = this.mountPitch = this.leadX = this.leadY = 0;
    this.sweepX = this.sweepY = 0;

    const sideSpeed = Math.cos(p.yaw) * p.vel.x - Math.sin(p.yaw) * p.vel.z;
    this.turn = damp(this.turn, clamp(yawDelta / (dt * 4), -1, 1), 13, dt);
    this.tilt = damp(this.tilt, clamp(-sideSpeed / 5, -1, 1), 9, dt);
    const step = Math.cos(p.bobPhase - 0.55) * this.stride;
    this.forward = 0;
    this.side = (0.014 * step - 0.018 * this.turn) * k;
    this.lift = (-0.22 * p.heightScale + 0.004 * Math.sin(time * 1.45) - 0.006 * Math.cos(2 * p.bobPhase) * this.stride) * k;
    this.roll = (0.011 * step + 0.022 * this.turn + 0.015 * this.tilt) * k;
  }

  private updatePort(p: Player, dt: number, yaw: number, pitch: number, dx: number, dz: number, k: number) {
    // Track angular speed, limiting the result *after* filtering so even a
    // one-frame flick carries through. Heavier guns take longer to catch up.
    const rate = 30 - 10 * smoothstep(0.1, 0.3, p.gun.adsIn);
    const pan = Math.tanh(this.pan.step(yaw / dt, dt, rate, rate) / 4);
    const nod = Math.tanh(this.nod.step(pitch / dt, dt, rate, rate) / 3);
    this.turn = damp(this.turn, yaw / dt, 12, dt);
    const turn = Math.tanh(this.turn / 4);

    // Resolve the actual displacement in the chest frame. The derivatives
    // of the filtered speeds change sign when braking and settle at a cruise.
    const c = Math.cos(p.yaw), s = Math.sin(p.yaw);
    const right = this.lateral.step(clamp((c * dx - s * dz) / (5 * dt), -1.6, 1.6), dt, 13, 13);
    this.longitudinal.step(clamp(-(s * dx + c * dz) / (5 * dt), -1.6, 1.6), dt, 13, 13);
    const sway = Math.tanh(this.lateral.velocity / 7);
    const surge = Math.tanh(this.longitudinal.velocity / 7);
    this.brace = damp(this.brace, p.crouch, 12, dt);
    const crouching = (p.crouch - this.brace) * 2.7;
    const impact = this.landing.step(0, dt, 14, 21);
    const kick = Math.min(1, p.recoil.fov * 0.55);

    // Weight shifts once per stride, heel strikes twice. The strap bottoms
    // out just after the footfall. A shorter second harmonic sharpens contact.
    const gait = this.stride * (1 - this.brace * 0.32);
    const phase = p.bobPhase - 0.42;
    const shift = Math.cos(phase) * gait;
    const strike = (Math.cos(2 * phase) + 0.2 * Math.cos(4 * phase)) * gait;
    const winded = 1 - p.stamina.frac;
    this.breath += dt * (1.52 + 1.8 * winded);
    const inhale = Math.sin(this.breath) * (1 + winded);
    const chest = Math.cos(this.breath) * (1 + winded);
    // Integrate the difference between mouse aim and chest heading at
    // constant angular velocity over this frame. Fast flicks saturate at
    // arm's reach. Shouldering reduces both travel and settling time.
    const tau = dt * (8.8 + 5.2 * p.ads);
    const catchUp = -Math.expm1(-tau);
    const drive = 0.94 * catchUp / tau;
    this.leadX = clamp(this.leadX * (1 - catchUp) + yaw * drive, -0.5, 0.5);
    this.leadY = clamp(this.leadY * (1 - catchUp) + pitch * drive, -0.32, 0.32);
    const reach = this.blend * (1 - 0.65 * p.ads) * (1 - p.mantleK);
    this.sweepX = reach * Math.tanh(this.leadX * 3);
    this.sweepY = reach * Math.tanh(this.leadY * 3);
    this.mountYaw = (-0.29 * Math.tanh(this.leadX / 0.29) + 0.009 * shift - 0.005 * sway) * reach;
    this.mountPitch = (-0.195 * Math.tanh(this.leadY / 0.195) - 0.011 * strike - 0.023 * impact
      + 0.003 * inhale - 0.012 * surge) * reach - Math.tanh(p.recoil.pitch * 5) * 0.079 * this.blend;
    this.side = (0.033 * shift - 0.019 * turn - 0.014 * sway + 0.002 * chest) * k;
    this.forward = (0.021 * this.brace - 0.018 * surge - 0.007 * strike - 0.011 * kick) * k;
    this.lift = (-0.22 * p.heightScale + 0.004 * inhale - 0.023 * strike - 0.03 * impact - 0.006 * kick) * k;
    this.roll = clamp(0.018 * shift + 0.029 * turn - 0.017 * right - 0.011 * sway
      + 0.0016 * chest + 0.013 * impact + 0.007 * kick, -0.06, 0.06) * reach;

    // The hands counter the chest swing with a small phase offset. A change
    // in stance first loads the arms, then the elbows tuck against the vest.
    const counter = Math.cos(phase - 0.48) * gait;
    const heave = Math.cos(2 * phase - 0.68) * gait;
    this.handX = 0.005 * pan - 0.031 * sway - 0.017 * counter + 0.002 * inhale;
    this.handY = -0.005 * nod + 0.011 * heave - 0.004 * inhale + 0.022 * crouching - 0.029 * impact;
    this.handZ = 0.035 * surge + 0.009 * this.brace + 0.006 * heave + 0.012 * impact;
    this.handPitch = -0.014 * nod + 0.014 * heave - 0.038 * surge + 0.035 * crouching - 0.073 * impact;
    this.handYaw = -0.016 * pan + 0.044 * sway + 0.017 * counter;
    this.handRoll = -0.072 * pan + 0.054 * sway - 0.032 * counter + 0.043 * impact - 0.041 * crouching;
  }
}

/**
 * Forward image of a world-space label under the grade pass's barrel lens.
 * The shader samples source = screen / sqrt(1 + k (1 - r²)), with r measured
 * in half-diagonals. This analytic inverse preserves the centre and depth.
 */
export function projectMarker(point: Vector3, camera: PerspectiveCamera) {
  point.project(camera);
  return distortMarker(point, camera);
}

export function distortMarker(point: Vector3, camera: PerspectiveCamera) {
  const k = camera.userData.barrel;
  if (!k || point.z > 1) return point;
  const a2 = camera.aspect * camera.aspect;
  const r2 = (point.x * point.x * a2 + point.y * point.y) / (1 + a2);
  if (r2 < 1) {
    const scale = Math.sqrt((1 + k) / (1 + k * r2));
    point.x *= scale;
    point.y *= scale;
  }
  return point;
}
