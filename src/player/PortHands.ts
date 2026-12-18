import * as THREE from 'three';
import { clamp, lerp, smoothstep } from '../core/math';
import type { WeaponSpec } from '../entities/types';
import type { GunMats } from '../entities/weapons/theme';
import HAND_FIT from '../entities/weapons/handFit.json';

/*
 * The ports' viewmodel. A glove has the same topology in every grip, so the GPU
 * can articulate the fingers in one draw. Its origin is the centre of the object
 * held, +Y towards the index, -Z towards the fingertips. Reflect X for the right
 * hand. The cuff pivots at the heel of the palm, separately from finger motion.
 */
const wrist = new THREE.Vector3(-.031, -.013, .05);
const forward = new THREE.Vector3(0, 0, 1);
const cup = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, Math.PI / 2, 'ZXY'));

// Elliptical sections in millimetres. Shade multiplies the port's fabric colour.
type Ring = [x: number, y: number, z: number, rx: number, ry: number, shade: number];
class Cloth {
  private p: number[] = [];
  private c: number[] = [];
  private index: number[] = [];

  tube(rows: Ring[], sides: number, detail?: 'sleeve' | 'finger') {
    const start = this.p.length / 3;
    for (let i = 0; i < rows.length; i++) {
      const [x, y, z, rx, ry, value] = rows[i];
      const a = rows[Math.max(0, i - 1)], b = rows[Math.min(i + 1, rows.length - 1)];
      // Each phalanx has its own tangent. Keep the sections perpendicular through the bend.
      const joint = detail === 'finger';
      const bend = joint ? Math.atan2(b[0] - a[0], b[2] - a[2]) : 0;
      const slope = joint ? Math.atan2(b[1] - a[1], Math.hypot(b[0] - a[0], b[2] - a[2])) : 0;
      const row = start + sides * i;
      for (let j = 0; j < sides; j++) {
        const theta = j * 2 * Math.PI / sides;
        const u = Math.cos(theta), v = Math.sin(theta);
        let shade = value, r = 1, dz = 0;
        if (detail === 'sleeve') {
          // Diagonal compression folds break up the silhouette at the rolled hem.
          const k = smoothstep(56, 95, z);
          dz = k * (6 * Math.sin(theta * 2 + z * .032) + 10 * Math.cos(theta - z * .02));
          const crease = Math.sin(theta * 5 + z * .013) + .62 * Math.cos(theta * 8 - z * .04);
          r += k * crease * .04;
          shade *= 1 + .1 * k * crease;
        } else if (detail === 'finger') {
          // Dark grip leather on the inside, lighter cloth along the back of each digit.
          shade *= .51 + .79 * smoothstep(-.42, .05, u);
          if (j === sides / 4 || j === sides * .75) shade *= .55;
        }
        const across = rx * r * u, up = ry * r * v;
        this.p.push((x + across * Math.cos(bend) - up * Math.sin(slope) * Math.sin(bend)) * .001,
          (y + up * Math.cos(slope)) * .001, (z + dz - across * Math.sin(bend) - up * Math.sin(slope) * Math.cos(bend)) * .001);
        this.c.push(shade, shade, shade);
        const here = row + j, next = row + (j + 1) % sides;
        if (i) this.index.push(here - sides, next - sides, here, next - sides, next, here);
      }
    }
    const last = start + (rows.length - 1) * sides;
    for (let j = 1; j < sides - 1; j++) {
      this.index.push(start, start + j + 1, start + j, last, last + j, last + j + 1);
    }
  }

  /** A strip of reinforcement tape curved around the cinch. */
  patch(from: number, to: number, z: number, width: number, r: number, value: number) {
    const steps = Math.ceil((to - from) * 12) + 2;
    for (let i = 0; i <= steps; i++) {
      const a = lerp(from, to, i / steps);
      const row = this.p.length / 3;
      for (let j = 0; j < 4; j++) {
        const edge = j === 0 || j === 3 || !i || i === steps;
        const radius = edge ? 28 : r;
        const shade = edge ? .23 : value;
        this.p.push(radius * Math.cos(a) * .001, (radius + 4) * Math.sin(a) * .001,
          .001 * (z + [0, .8, width - .8, width][j]));
        this.c.push(shade, shade, shade);
        const k = row + j;
        if (i && j) this.index.push(k - 5, k - 1, k - 4, k - 4, k - 1, k);
      }
    }
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.index);
    g.computeVertexNormals();
    return g;
  }
}

function sleeve() {
  const mesh = new Cloth();
  // Glove heel, bound edges, cinch strap, stitching and a folded cloth cuff.
  const rows: Ring[] = [
    [0, 0, -16, 15, 20, .52], [0, 0, -6, 22, 25, .6], [0, 0, 5, 25, 29, .75],
    [0, 0, 8, 26, 30, .94], [0, 0, 10, 25, 29, .26], [0, 0, 13, 26, 30, .6],
    [0, 0, 16, 26, 30, .49], [0, 0, 18, 27, 31, .21], [0, 0, 20, 29, 33, .32],
    [0, 0, 22, 29, 33, 1.6], [0, 0, 23, 29, 33, .27], [0, 0, 41, 30, 34, .28],
    [0, 0, 42, 30, 34, 1.4], [0, 0, 44, 30, 34, .32], [0, 0, 46, 28, 32, .19],
    [0, 0, 51, 29, 32, .42], [0, 0, 53, 35, 38, .52], [0, 0, 57, 37, 40, 1.32],
    [0, 0, 69, 38, 41, 1.18], [0, 0, 72, 37, 40, .72], [0, 0, 74, 34, 37, .33],
  ];
  for (let i = 0; i <= 50; i++) {
    const z = 78 + i * 8, fold = Math.sin(i * 1.05) + .54 * Math.sin(i * 2.5);
    const r = 39 + 14 * smoothstep(76, 268, z) + 3.6 * fold;
    rows.push([0, 0, z, r, r + 2, 1 + .22 * fold]);
  }
  mesh.tube(rows, 28, 'sleeve');
  mesh.patch(.52, 2.36, 18, 27, 32, .8);
  mesh.patch(.6, 2.26, 20, 23, 33, .34);
  for (let i = 0; i < 7; i++) mesh.patch(.65, 2.18, 21 + i * 3, 2.4, 33.6, .59);
  mesh.patch(.91, 1.56, 17, 29, 35, .29);
  mesh.patch(.98, 1.49, 21, 21, 35.6, .72);
  for (let i = 0; i < 3; i++) mesh.patch(.98, 1.49, 24 + i * 6, 2.6, 36, .12);
  mesh.patch(1.83, 2.06, 15, 33, 35, .19);
  mesh.patch(1.86, 2.03, 17, 29, 36, .54);
  return mesh.geometry();
}

type Grip = 'trigger' | 'press' | 'safe' | 'wrap' | 'cup' | 'stick' | 'wide' | 'open' | 'catch' | 'shell' | 'clip';

// Millimetres in handFit's local frame. The first finger sits on the trigger,
// the three shorter reaches follow the rake of the grip's front strap.
const reaches = {
  pistol: [58, 34, 36, 33],
  smg: [51, 28, 29, 28],
  rifle: [51, 27, 28, 28],
  shotgun: [78, 32, 36, 33],
};

/** One continuous skin per finger, with soft joint creases and rounded tips. */
function glove(grip: Grip, kind: WeaponSpec['sound']) {
  const mesh = new Cloth();
  const wide = grip === 'wide' || grip === 'cup';
  const narrow = grip === 'stick' || grip === 'shell' || grip === 'clip';
  const open = grip === 'open';
  const right = grip === 'trigger' || grip === 'press' || grip === 'safe';
  const stock = right && kind === 'shotgun';
  const depth = wide ? 39 : narrow ? 23 : 31;
  const span = right ? stock ? 28 : 23 : grip === 'cup' ? 34 : narrow || grip === 'wide' ? 21 : 25;
  // Metacarpals fan from the wrist. The palm narrows around the thumb saddle.
  mesh.tube([[-29, -1, -22, 8, 22, .45], [-29, -2, -15, 14, 35, .9],
    [-30, -3, -6, 16, 41, 1.55], [-30, -3, 10, 17, 41, 1.28],
    [-31, -8, 25, 18, 38, 1.25], [-31, -12, 39, 20, 32, 1.02],
    [-31, -13, 53, 22, 28, .79], [-31, -13, 65, 14, 20, .34]], 20);
  mesh.tube([[-23, 10, 8, 8, 16, .6], [-20, 14, 19, 13, 18, 1.05],
    [-19, 11, 33, 14, 20, 1.12], [-24, 2, 47, 12, 19, .8], [-30, -5, 57, 8, 11, .45]], 16);
  if (right) {
    // The heel of the hand covers the back strap. Keep the web of the thumb
    // lower on the shotgun, where the stock overhangs the whole grip.
    const h = stock ? -8 : 3;
    mesh.tube([[-9, h, 19, 13, 18, .34], [-6, h, 27, 21, 25, .77], [-4, h, 35, 22, 26, 1.11],
      [-9, h - 1, 44, 23, 25, 1.22], [-14, h - 3, 53, 21, 20, .87], [-22, h - 5, 60, 11, 13, .52]], 18);
  }
  for (let i = 0; i < 4; i++) {
    const y = [26, 5, -14, -31][i], size = [1, 1.04, .99, .9][i];
    const trigger = i === 0 && (grip === 'trigger' || grip === 'press');
    const extend = open || (grip === 'safe' && i === 0);
    // Distance from the fitted palm to the front strap at each finger.
    const d = right ? reaches[kind][i] : depth - (i === 3 ? 2 : 0);
    const s = right ? span : span * size;
    const end = grip === 'clip' ? -17 : grip === 'cup' ? -20 : right ? [0, 12, 9, 5][i] : 4;
    // The trigger finger settles further back on the break. The others close
    // around the front edge and lay the fingertips flat against the far face.
    const tip = reaches[kind][0] - (grip === 'press' ? 4 : 0);
    const path = trigger
      ? [[-30, -7], [-29, -26], [-25, -tip + 8], [-19, -tip + 1], [-7, -tip], [3, -tip + 3], [8, -tip + 6]]
      : extend
      ? [[-30, -7], [-30, -24], [-28, -40], [-25, -54], [-20, -69], [-14, -79], [-10, -83]]
      : [[-30, -7], [-26, -d + 8], [-16, -d + 1], [1, -d], [s * .79, -d + 2], [s, -d + 11], [s, end]];
    const rings: Ring[] = [];
    for (let j = 0; j < path.length; j++) {
      const [x, z] = path[j], r = size * [11.8, 11, 10.4, 10.1, 9.6, 9.3, 9][j];
      const lift = trigger ? 13 : extend ? (2 - i) * 5 : right ? -2.5 * (i - 1) : -1;
      const h = y + lift * smoothstep(0, 4, j);
      const f = extend ? size : 1;
      const shade = [.68, 1.65, .68, 1.56, .42, 1.41, 1.55][j];
      if (j === 2 || j === 4 || j === 6) {
        const [px, pz] = path[j - 1];
        for (const k of [.52, .43, .32]) {
          const inset = k === .43;
          rings.push([lerp(x, px, k), h, lerp(z, pz, k) * f, r * (inset ? .98 : 1.08), r, inset ? .32 : 1.47]);
        }
      }
      rings.push([x, h, z * f, r, r, shade]);
    }
    const [x, h, z, r] = rings[rings.length - 1];
    const prev = rings[rings.length - 2], angle = Math.atan2(x - prev[0], z - prev[2]);
    for (const k of [.6, .9, .99]) {
      const radius = r * Math.sqrt(1 - k * k);
      rings.push([x + k * r * Math.sin(angle), h, z + k * r * Math.cos(angle), radius, radius, .88]);
    }
    mesh.tube(rings, 12, 'finger');
    // Ribbed knuckle shell over each proximal joint, tapering into the glove.
    const padX = i === 1 || i === 2 ? -44 : -40;
    const pad: Ring[] = [];
    for (const [along, width, shade] of [[-21, 2, .35], [-16, 5, .48], [-9, 7, .45], [-7, 6, .2],
      [-5, 7, .54], [0, 7, .4], [2, 6, .2], [4, 7, .5], [12, 5, .42], [18, 1, .2]]) {
      pad.push([padX + Math.max(0, -along - 8) * .45, y, along, width, (6 + width * .54) * size, shade]);
    }
    mesh.tube(pad, 12);
  }

  // Oppose the fingers, lay the thumb along the handguard, or extend it over
  // the catch. Its pad follows the brass when feeding a shell nose first.
  const thumb = stock
    ? [[-21, 1, 36], [-5, -3, 40], [16, -1, 38], [28, 10, 28], [29, 21, 10], [29, 25, 2]]
    : right
    ? [[-21, 7, 33], [-4, 13, 37], [12, 16, 35], [24, 21, 27], [25, 24, 8], [24, 26, -5]]
    : grip === 'cup'
    ? [[-29, 0, 34], [-20, 17, 35], [-7, 31, 35], [6, 46, 34], [17, 60, 33], [21, 66, 32]]
    : grip === 'shell'
    ? [[-29, 0, 34], [-22, -9, 30], [-16, -24, 28], [-11, -32, 23], [-5, -38, 13], [0, -40, 6]]
    : grip === 'catch'
    ? [[-26, 8, 34], [-23, 23, 30], [-19, 34, 20], [-16, 44, 9], [-14, 48, -7], [-13, 48, -15]]
    : open
    ? [[-27, 7, 34], [-20, 22, 38], [-9, 35, 39], [7, 49, 37], [21, 54, 35], [28, 55, 33]]
    : [[-25, 9, 30], [-11, 21, depth + 2], [3, 29, depth], [16, 30, depth - 4], [23, 29, depth - 19], [24, 28, depth - 27]];
  const thumbRings: Ring[] = [];
  for (let i = 0; i < thumb.length; i++) {
    const [x, y, z] = thumb[i], r = [17, 16, 14, 12, 10.5, 6][i];
    if (i === 3 || i === 4) {
      const [px, py, pz] = thumb[i - 1];
      for (const k of [.52, .43, .32]) {
        const crease = k === .43;
        thumbRings.push([lerp(x, px, k), lerp(y, py, k), lerp(z, pz, k), crease ? r : r + 1, r, crease ? .37 : 1.85]);
      }
    }
    thumbRings.push([x, y, z, r, r, [.85, 1.56, 1.37, 1.95, 1.71, .8][i]]);
  }
  mesh.tube(thumbRings, 16, 'finger');
  return mesh.geometry();
}

function articulate(kind: WeaponSpec['sound'], base: Grip, ...poses: Grip[]) {
  const g = glove(base, kind);
  const variants = poses.map(pose => glove(pose, kind));
  for (const key of ['position', 'normal'] as const) g.morphAttributes[key] = variants.map(v => v.getAttribute(key));
  return g;
}

/** Offsets in weapon-camera space, before the blend into the aimed pose. */
const rest = { x: 0, y: 0, z: 0, pitch: 0, yaw: 0, roll: 0, tilt: 0 };

const ramFit = [
  { at: [0, -.078, .06], rx: .25, rz: 0 },
  { at: [0, -.075, -.12], rx: .2, rz: 0 },
];

export class PortHands {
  private readonly pose = { ...rest };
  private readonly right: THREE.Mesh;
  private readonly left: THREE.Mesh;
  private readonly rightArm: THREE.Mesh;
  private readonly leftArm: THREE.Mesh;
  private readonly magRest: THREE.Vector3;
  private readonly support = new THREE.Object3D();
  private readonly load = new THREE.Object3D();
  private readonly action = new THREE.Object3D();
  private readonly grip = new THREE.Vector3();
  private readonly gripRotation = new THREE.Quaternion();
  private readonly barrel = new THREE.Matrix4();
  private readonly target = new THREE.Vector3();
  private readonly pistol: boolean;
  private readonly smg: boolean;
  private readonly rifle: boolean;
  private loading = false;
  private release = 1;
  private readonly last = new THREE.Object3D();
  private readonly lastPose = { ...rest };
  private readonly lastFingers = [0, 0, 0];

  constructor(private spec: WeaponSpec, private gun: THREE.Group, private slide: THREE.Group,
    private mag: THREE.Group, mats: GunMats) {
    this.pistol = spec.sound === 'pistol';
    this.smg = spec.sound === 'smg';
    this.rifle = spec.sound === 'rifle' && !spec.launcher;
    this.magRest = mag.position.clone();

    // Replace only the first-person hand groups, including the pump's. The same
    // builders also serve the menu and the other themes, which keep their GLBs.
    for (const parent of [gun, slide]) for (const part of [...parent.children]) {
      if (!part.userData.hands) continue;
      part.removeFromParent();
      part.traverse(obj => { if (obj instanceof THREE.Mesh) obj.geometry.dispose(); });
    }
    mats.cuff.dispose();
    mats.glove.vertexColors = mats.sleeve.vertexColors = true;
    const root = new THREE.Group();
    root.userData.hands = true;
    gun.add(root);
    const add = (name: string, g: THREE.BufferGeometry, mat: THREE.Material) => {
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = name;
      root.add(mesh);
      return mesh;
    };
    const tube = !!spec.perRound;
    const hold = this.rifle || tube ? 'cup' : this.smg ? 'stick' : 'wrap';
    const feed = tube ? 'shell' : this.pistol ? 'clip' : this.smg ? 'stick' : spec.launcher ? 'cup' : 'wide';
    this.right = add('trigger-hand', articulate(spec.sound, 'trigger', 'press', 'safe'), mats.glove);
    this.left = add('support-hand', articulate(spec.sound, hold, 'open', feed, 'catch'), mats.glove);
    this.rightArm = add('trigger-sleeve', sleeve(), mats.sleeve);
    this.leftArm = add('support-sleeve', sleeve(), mats.sleeve);
    this.right.scale.x = this.rightArm.scale.x = -1;
    const [right, left] = spec.launcher ? ramFit : HAND_FIT[tube ? 'shotgun' : spec.id as keyof typeof HAND_FIT];
    this.right.position.fromArray(right.at);
    this.right.rotation.set(right.rx, 0, right.rz);
    this.support.position.fromArray(left.at);
    this.support.rotation.set(left.rx, 0, left.rz);
    if (tube || this.rifle) {
      this.support.quaternion.copy(cup);
      this.support.position.y -= .008;
    }
    if (this.pistol) this.support.position.x -= .006;
    // Local to the removable part. While it moves, the hand stays fixed to it.
    if (this.pistol || tube || spec.launcher) {
      this.gripRotation.copy(cup);
      if (this.pistol) this.grip.set(0, -.04, .006);
      else if (tube) this.grip.set(0, .003, .005);
      else this.grip.set(0, -.024, -.088);
    } else if (this.smg) this.grip.set(.002, -.078, -.002);
    else {
      this.grip.set(.001, -.081, -.008);
      this.gripRotation.setFromAxisAngle(new THREE.Vector3(1, 0, 0), .21);
    }
    this.reset();
  }

  reset() {
    this.loading = false;
    this.release = 1;
    this.slide.position.z = 0;
    this.update(0, -1, false, Infinity, this.spec.mag);
    this.fitSleeves();
  }

  /** Reach between two grips along a bowed path, with the fingers open in flight. */
  private reach(a: THREE.Object3D, b: THREE.Object3D, k: number, x: number, y: number) {
    const bow = 4 * k * (1 - k);
    this.left.position.lerpVectors(a.position, b.position, k);
    this.left.position.x += x * bow;
    this.left.position.y += y * bow;
    this.left.quaternion.slerpQuaternions(a.quaternion, b.quaternion, k);
    const weights = this.left.morphTargetInfluences!;
    weights[0] = .83 * bow;
    const held = 1 - weights[0];
    weights[1] = held * ((a === this.load ? 1 - k : 0) + (b === this.load ? k : 0));
    weights[2] = held * ((a === this.action ? 1 - k : 0) + (b === this.action ? k : 0));
  }

  private holdPart() {
    this.load.position.copy(this.grip).applyQuaternion(this.mag.quaternion).add(this.mag.position);
    this.load.quaternion.multiplyQuaternions(this.mag.quaternion, this.gripRotation);
  }

  /** Weapon's reload clock in seconds, or -1 outside a reload. Weapon owns all sounds and ammunition. */
  update(dt: number, reloadT: number, rackAfter: boolean, cycleT: number, ammo: number) {
    const { spec, mag, pose, support, left } = this;
    const loading = reloadT >= 0;
    if (this.loading && !loading) {
      // The final shell and an interrupted tube reload both end while the hand is
      // still away from the pump. Re-grip before the next backwards stroke.
      this.last.position.copy(left.position);
      this.last.quaternion.copy(left.quaternion);
      Object.assign(this.lastPose, pose);
      for (let i = 0; i < 3; i++) this.lastFingers[i] = left.morphTargetInfluences![i];
      this.release = spec.perRound || pose.tilt > .05 ? 0 : 1;
    }
    this.loading = loading;
    mag.position.copy(this.magRest);
    mag.quaternion.identity();
    mag.visible = !spec.perRound && (!spec.launcher || ammo > 0);
    if (spec.perRound) support.position.z = HAND_FIT.shotgun[1].at[2] + this.slide.position.z;
    Object.assign(pose, rest);
    if (loading) {
      if (spec.perRound) this.feedShell(reloadT, cycleT);
      else this.reloadMagazine(reloadT * 1.35 / spec.reloadTime, rackAfter);
    } else {
      if (!ammo && (this.rifle || this.pistol)) this.slide.position.z = spec.kick.slide;
      left.position.copy(support.position);
      left.quaternion.copy(support.quaternion);
      left.morphTargetInfluences!.fill(0);
      if (this.release < 1) {
        this.release = Math.min(1, this.release + dt / .19);
        const k = smoothstep(0, 1, this.release);
        this.reach(this.last, support, k, -.05, -.042);
        const w = left.morphTargetInfluences!;
        for (let i = 0; i < 3; i++) w[i] += this.lastFingers[i] * (1 - k) * (1 - w[0]);
        for (const key in pose) pose[key as keyof typeof pose] = this.lastPose[key as keyof typeof pose] * (1 - k);
      }
    }
    const finger = this.right.morphTargetInfluences!;
    finger[0] = (1 - pose.tilt) * (1 - smoothstep(.018, .112, cycleT));
    finger[1] = pose.tilt;
    return pose;
  }

  private reloadMagazine(t: number, empty: boolean) {
    const { mag, slide, support, load, action, pose, spec, smg, pistol } = this;
    const ram = !!spec.launcher;
    const rack = empty && !ram;
    const tilt = smoothstep(0, .245, t) * (1 - smoothstep(1.02, 1.335, t));
    const lock = smoothstep(.787, .82, t) * (1 - smoothstep(.82, .91, t));
    // Turn the underside towards the eye while the right hand raises the grip.
    pose.tilt = tilt;
    pose.x = -(ram ? .055 : .065) * tilt;
    pose.y = (ram ? .052 : pistol ? .093 : .132) * tilt + lock * .009;
    pose.z = (ram ? .18 : -.058) * tilt + lock * .005;
    pose.pitch = (ram ? .06 : pistol ? .26 : .18) * tilt - lock * .022;
    pose.yaw = (ram ? .59 : pistol ? .19 : .31) * tilt;
    pose.roll = -(ram ? .34 : pistol ? .69 : .91) * tilt - .033 * lock;

    // Clear the well along its axis, then roll the magazine towards the vest.
    // The changeover lies below the camera, with a different arc on the way in.
    const out = smoothstep(.22, .504, t), up = smoothstep(.53, .82, t);
    const draw = (ram ? 1 : out) * (1 - up);
    const arc = (ram ? 1 : smoothstep(.295, .498, t)) * (1 - smoothstep(.535, .74, t));
    const swap = smoothstep(.49, .562, t);
    mag.position.x += arc * (ram ? -.11 : lerp(.21, .17, swap));
    mag.position.y -= draw * (ram ? .58 : .38);
    mag.position.z += ram ? .51 * arc - .135 * draw : lerp(.093, .047, swap) * arc;
    mag.rotation.set(lerp(.22, -.18, swap) * arc, .26 * arc, lerp(.24, -.15, swap) * arc);
    mag.visible = ram ? t > .525 : t < .498 || t > .54;
    this.holdPart();

    // The SMG has a rear charging handle, the rifle and pistol lock back
    // on empty. Their left-side catches are within thumb reach.
    if (rack) {
      const pull = smg ? smoothstep(.953, 1.008, t) : 1;
      slide.position.z = spec.kick.slide * pull * (1 - smoothstep(smg ? 1.008 : .98, smg ? 1.07 : 1.03, t));
      if (smg) action.position.set(-.014, .012, .089 + slide.position.z);
      else if (pistol) action.position.set(-.014, -.047, .015);
      else action.position.set(-.018, -.056, -.074);
    }
    if (t <= .84) this.reach(support, load, smoothstep(.012, ram ? .48 : .212, t), -.061, -.047);
    else if (!rack) this.reach(load, support, smoothstep(.852, 1.235, t), -.071, -.056);
    else if (t <= 1.01) this.reach(load, action, smoothstep(.845, smg ? .95 : .977, t), -.051, -.01);
    else this.reach(action, support, smoothstep(1.01, 1.302, t), -.083, -.059);
  }

  private feedShell(t: number, cycleT: number) {
    const { pose, mag, spec, support, load } = this;
    const { open, each } = spec.perRound!;
    const phase = Math.max(0, t - open) % each / each;
    const start = spec.cycle!.start + spec.cycle!.back;
    const wait = clamp(start - (cycleT - t), 0, open * .6);
    const tilt = smoothstep(0, open, t);
    const push = smoothstep(.4, .6, phase) * (1 - smoothstep(.6, .81, phase));
    pose.tilt = tilt;
    pose.x = -.046 * tilt;
    pose.y = .116 * tilt + .007 * push;
    pose.z = -.043 * tilt;
    pose.pitch = .112 * tilt - .019 * push;
    pose.yaw = .25 * tilt;
    pose.roll = -1.29 * tilt - .03 * push;
    const drop = 1 - smoothstep(0, .432, phase) + smoothstep(.612, 1, phase);
    mag.position.x += .193 * drop;
    mag.position.y += -.24 * drop + .015 * push;
    mag.position.z += .11 * drop - .059 * push;
    mag.rotation.set(.19 * drop, -.27 * drop, -.23 * drop);
    mag.visible = t >= open && phase < .6;
    this.holdPart();
    this.reach(support, load, smoothstep(wait, open, t), -.06, -.06);
  }

  /** Aim each sleeve from its moving wrist towards an elbow below the camera.
   * Called after kick, pump and ADS so the cloth follows the final pose. */
  fitSleeves() {
    this.gun.updateWorldMatrix(true, false);
    this.barrel.copy(this.gun.matrixWorld).invert();
    this.fit(this.left, this.leftArm, -1);
    this.fit(this.right, this.rightArm, 1);
  }

  private fit(hand: THREE.Mesh, arm: THREE.Mesh, side: number) {
    arm.position.copy(wrist).multiply(hand.scale).applyQuaternion(hand.quaternion).add(hand.position);
    const elbow = this.target.copy(arm.position).applyMatrix4(this.gun.matrixWorld);
    elbow.set(side < 0 ? -.38 : .27, Math.min(-.42, elbow.y - .16), Math.max(-.14, elbow.z + .16));
    elbow.applyMatrix4(this.barrel).sub(arm.position);
    arm.scale.z = Math.max(1, elbow.length() / .478);
    arm.quaternion.setFromUnitVectors(forward, elbow.normalize());
  }
}
