import * as THREE from 'three';
import { Spring, damp, clamp, easeInOut, easeOut, lerp, rand, smoothstep } from '../core/math';
import { flashTexture, makeAmmoDisplay } from '../world/Textures';
import type { AudioEngine } from '../audio/AudioEngine';
import { reloadKind } from '../audio/ReloadSynth';
import type { Player } from './Player';
import { MountSpring } from './BodyCam';
import { PortHands } from './PortHands';
import { addPortGunDetails } from '../entities/weapons/PortGunDetails';
import type { WeaponSpec } from '../entities/types';
import { KITSUNE_9 } from '../entities/weapons/kitsune9';
import { gunMats, stripColour, type GunTheme } from '../entities/weapons/theme';
import type { TeamId } from '../combat/Team';
import { gunModelsGen } from '../entities/weapons/models';

/** 54.1: a gun built and put aside: its parts by parent, the magazine's rest, its flash. */
interface BuiltGun {
  hands: PortHands | null;
  gun: THREE.Object3D[];
  slide: THREE.Object3D[];
  mag: THREE.Object3D[];
  magRest: THREE.Vector3;
  flashes: THREE.Mesh[];
  flashTex: THREE.Texture | null;
}

/** The reload timeline below is authored for this length and scaled to each weapon's. */
const BASE_RELOAD = 1.35;
const _sight = new THREE.Vector3();
const _aim = new THREE.Vector3();
const _swing = new THREE.Quaternion();
const _forward = new THREE.Vector3(0, 0, -1);
const DEFAULT_KEY = new THREE.Vector3(-1, 2, 0.6);
const DEFAULT_RIM = new THREE.Vector3(1.5, 0.5, -1.5);

/**
 * The player's viewmodel. Lives in its own scene rendered on top of the world, so it never clips
 * into walls. The mechanics are here (springs for kick, slide or bolt cycling, sway, bob, muzzle
 * flash, a timeline-based reload); the model and the numbers come from the level's WeaponSpec.
 */
export class Weapon {
  root = new THREE.Group(); // pose
  gun = new THREE.Group(); // recoil target
  slide = new THREE.Group();
  mag = new THREE.Group();
  spec: WeaponSpec = KITSUNE_9;
  ammo = KITSUNE_9.mag;
  maxAmmo = KITSUNE_9.mag;
  private magRest = new THREE.Vector3();
  private flashTex: THREE.Texture | null = null;
  /**
   * 54.1: the guns built in this finish, kept while it lasts: a swap re-parents a built model instead
   * of building one (a swap was 18–27 ms of main thread, and the last gun's materials freed took their
   * programs with them, so the next swap compiled them again: a 250 ms freeze on the spawn's picker).
   */
  private built = new Map<WeaponSpec, BuiltGun>();
  private hands: PortHands | null = null;
  reloading = false;
  private reloadT = 0;
  private autoReloadT = 0;
  private reloadStage = 0;
  /** 26.0: a tube gun reloaded from empty racks its pump once the tube is full. */
  private rackAfter = false;
  private cooldown = 0;
  /** Time since the last shot (drives the pump cycle); Infinity when idle. */
  private cycleT = Infinity;
  private cycleSound = false;
  private spent = false;
  onPumpEject: () => void = () => {};
  /** Rounds loaded so far in a one-at-a-time reload. */
  private loaded = 0;
  private loadTilt = 0;
  private flashT = 0;
  private flashes: THREE.Mesh[] = [];
  private flashLight: THREE.PointLight;
  fillLight: THREE.PointLight;
  /** The viewmodel's own light rig (a level may relight it; setLights(null) restores the night look). */
  private rig!: { hemi: THREE.HemisphereLight; key: THREE.DirectionalLight; rim: THREE.DirectionalLight };
  private static NIGHT = { sky: 0x6070b0, ground: 0x301828, hemi: 1.2, key: 0xa8b8ff, keyI: 2.2, rim: 0xff5ac8, rimI: 1.6 };

  /** Relight the viewmodel for a setting (null: the default night-city rig). */
  setLights(l: { sky: number; ground: number; hemi: number; key: number; keyI: number; rim: number; rimI: number } | null) {
    const v = l ?? Weapon.NIGHT;
    this.rig.hemi.color.set(v.sky);
    this.rig.hemi.groundColor.set(v.ground);
    this.rig.hemi.intensity = v.hemi;
    this.rig.key.color.set(v.key);
    this.rig.key.intensity = v.keyI;
    this.rig.key.position.copy(DEFAULT_KEY);
    this.rig.rim.color.set(v.rim);
    this.rig.rim.intensity = v.rimI;
    this.rig.rim.position.copy(DEFAULT_RIM);
  }

  /** Directions to the level's lights, expressed in the weapon camera's frame. */
  setLightDirections(key: THREE.Vector3, rim: THREE.Vector3) {
    this.rig.key.position.copy(key).normalize();
    this.rig.rim.position.copy(rim).normalize();
  }

  /** Scale the key light (a level dims it indoors or in a storm). */
  setKey(k: number) {
    this.rig.key.intensity = k;
  }
  private kickZ = new Spring(260, 20);
  private kickRot = new Spring(220, 17);
  private kickSide = new Spring(200, 18);
  private readonly shoulder = new MountSpring();
  private readonly seating = new MountSpring();
  private exertion = 0;
  private tuck = 0;
  private slideS = new Spring(900, 40);
  private swayX = 0;
  private swayY = 0;
  private raise = 0; // 0 = lowered out of view, 1 = ready
  raiseTarget = 0;
  /** Weapon put away: hidden, cannot fire, draws less attention. */
  holstered = false;
  bloom = 0;
  private sprintBlend = 0;
  private ammoDisplay = makeAmmoDisplay();
  private stripMat: THREE.MeshBasicMaterial;
  /** 21.0: the finish the gun was built in (the map's), and the strips' full-ammo colour in it (null: no glow). */
  theme: GunTheme = 'blaster';
  /** 81.0: whose team he plays (his sleeves' camo on the Desert). */
  team: TeamId = 'alpha';
  /** 66.0: the models' generation the kept builds were made with (models.ts). */
  private modelGen = -1;
  private stripBase: THREE.Color | null = null;
  muzzleWorld = new THREE.Vector3();
  onReloadDone: () => void = () => {};
  /** 90.1: may it reload now (the launcher: a rocket carried), and a reload started (one taken). */
  canReload: () => boolean = () => true;
  onReloadStart: () => void = () => {};

  constructor(public scene: THREE.Scene, public camera: THREE.PerspectiveCamera, private audio: AudioEngine, spec: WeaponSpec = KITSUNE_9) {
    this.stripMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.3, 2.4, 3.0) });
    this.scene.add(this.root);
    this.root.add(this.gun);

    const hemi = new THREE.HemisphereLight(0x6070b0, 0x301828, 1.2);
    scene.add(hemi);
    // Cool key from above-left, magenta rim from behind-right: reads as street light on gunmetal.
    const key = new THREE.DirectionalLight(0xa8b8ff, 2.2);
    key.position.copy(DEFAULT_KEY);
    scene.add(key);
    const rim = new THREE.DirectionalLight(0xff5ac8, 1.6);
    rim.position.copy(DEFAULT_RIM);
    scene.add(rim);
    this.rig = { hemi, key, rim };
    this.fillLight = new THREE.PointLight(0xff40c0, 0, 3, 1.0);
    this.fillLight.position.set(0.4, 0.2, 0.2);
    scene.add(this.fillLight);
    this.flashLight = new THREE.PointLight(0xffb060, 0, 2, 1.5);
    this.flashLight.position.set(0.15, -0.05, -0.6);
    scene.add(this.flashLight);
    this.setSpec(spec);
  }

  /**
   * Swap the weapon (13.0: the loadout's pick, or the story's own). The previous model is freed: the viewmodel outlives levels,
   * so anything left behind here would leak across every switch.
   */
  /** 26.0: whose reload this gun plays (ReloadSynth). */
  get reloadKind() {
    return reloadKind(this.spec.sound);
  }

  setSpec(spec: WeaponSpec, theme: GunTheme = this.theme, team: TeamId = this.team) {
    // 66.0: the guns' models arrived after these were built (boxes): build them again.
    const stale = this.modelGen !== gunModelsGen();
    // (81.0: a team only changes the build where the sleeves wear it.)
    const reteam = team !== this.team && theme === 'desert';
    this.team = team;
    if (this.spec === spec && this.theme === theme && !reteam && this.gun.children.length && !stale) return;
    if (theme !== this.theme || stale || reteam) {
      this.disposeModels();
      this.modelGen = gunModelsGen();
    }
    else this.stash();
    this.spec = spec;
    this.theme = theme;
    this.slide.position.set(0, 0, 0);
    this.mag.position.set(0, 0, 0);
    this.mag.rotation.set(0, 0, 0);
    const kept = this.built.get(spec);
    if (kept) {
      this.gun.add(...kept.gun);
      if (kept.slide.length) this.slide.add(...kept.slide);
      if (kept.mag.length) this.mag.add(...kept.mag);
      this.mag.position.copy(kept.magRest);
      this.flashes = kept.flashes;
      this.flashTex = kept.flashTex;
      this.hands = kept.hands;
      this.dress(spec);
      return;
    }
    const mats = gunMats(theme, team);
    const build = { gun: this.gun, slide: this.slide, mag: this.mag, display: this.ammoDisplay.texture, mats };
    spec.build(build);
    if (theme === 'port') addPortGunDetails(spec, build);
    this.hands = theme === 'port' ? new PortHands(spec, this.gun, this.slide, this.mag, mats) : null;
    this.magRest.copy(this.mag.position);
    // Muzzle flash: two crossed additive cards with a hot core, at the weapon's muzzle.
    const [fx, fy, fz] = spec.flash.at;
    const k = spec.flash.size;
    this.flashTex = flashTexture();
    const fm = new THREE.MeshBasicMaterial({ map: this.flashTex, color: new THREE.Color(...spec.flash.color), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false });
    const front = new THREE.Mesh(new THREE.PlaneGeometry(0.16 * k, 0.16 * k), fm);
    front.position.set(fx, fy, fz);
    const side = new THREE.Mesh(new THREE.PlaneGeometry(0.22 * k, 0.09 * k), fm);
    side.rotation.y = Math.PI / 2;
    side.position.set(fx, fy, fz - 0.05 * k);
    const side2 = side.clone();
    side2.rotation.set(Math.PI / 2, Math.PI / 2, 0);
    this.flashes = [front, side, side2];
    for (const f of this.flashes) {
      f.visible = false;
      f.renderOrder = 10;
      this.gun.add(f);
    }
    // The strips take the shared ammo-strip material where the theme glows (on a military finish they
    // stay plain metal). A material only the strips used is freed here: nothing else will.
    this.stripBase = stripColour(theme);
    if (this.stripBase) {
      this.stripMat.color.copy(this.stripBase);
      const replaced = new Set<THREE.Material>(), used = new Set<THREE.Material>();
      this.gun.traverse((o) => {
        if (!(o instanceof THREE.Mesh)) return;
        if (o.userData.strip) {
          replaced.add(o.material as THREE.Material);
          o.material = this.stripMat;
        } else used.add(o.material as THREE.Material);
      });
      for (const m of replaced) if (!used.has(m)) m.dispose();
    }
    this.built.set(spec, { hands: this.hands, gun: [], slide: [], mag: [], magRest: this.magRest.clone(), flashes: this.flashes, flashTex: this.flashTex });
    this.dress(spec);
  }

  /** What every swap sets, built or kept: the flash light, the strips' colour, the magazine. */
  private dress(spec: WeaponSpec) {
    this.magRest.copy(this.mag.position);
    this.flashLight.color.set(spec.flash.light);
    this.flashLight.position.set(spec.muzzle[0], spec.muzzle[1] + 0.05, spec.muzzle[2] + 0.1);
    if (this.stripBase) this.stripMat.color.copy(this.stripBase);
    this.maxAmmo = spec.mag;
    this.reset();
  }

  /** The gun in hand put aside (kept for its next swap in this finish). */
  private stash() {
    const kept = this.built.get(this.spec);
    if (!kept) return this.disposeModels();
    kept.slide = [...this.slide.children];
    kept.mag = [...this.mag.children];
    kept.gun = [...this.gun.children];
    this.slide.clear();
    this.mag.clear();
    this.gun.clear();
    this.flashes = [];
    this.flashTex = null;
  }

  /**
   * 54.1: builds every gun in `specs` in the current finish and compiles its programs (`compile`: the
   * viewmodel's scene as drawn), so no swap in this map builds or compiles anything. The gun in hand
   * stays in hand.
   */
  prewarm(specs: readonly WeaponSpec[], compile: () => void) {
    const hand = this.spec;
    // (Kept builds from before the models came in are dropped first: they'd be skipped below.)
    this.setSpec(hand);
    for (const s of specs) {
      if (this.built.has(s)) continue;
      this.setSpec(s);
      compile();
    }
    this.setSpec(hand);
  }

  /** Every gun built in this finish freed (the viewmodel outlives levels: nothing may be left behind). */
  private disposeModels() {
    const mats = new Set<THREE.Material>(), texs = new Set<THREE.Texture>();
    const free = (root: THREE.Object3D) =>
      root.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh) return;
        m.geometry.dispose();
        for (const mat of Array.isArray(m.material) ? m.material : [m.material]) if (mat !== this.stripMat) mats.add(mat);
      });
    // The model in hand, then the ones put aside (the slide and the magazine sit in the gun's children).
    free(this.gun);
    for (const k of this.built.values()) {
      for (const o of [...k.gun, ...k.slide, ...k.mag]) free(o);
      if (k.flashTex) texs.add(k.flashTex);
    }
    if (this.flashTex) texs.add(this.flashTex);
    for (const m of mats) m.dispose();
    for (const t of texs) t.dispose();
    this.built.clear();
    this.hands = null;
    this.flashTex = null;
    this.slide.clear();
    this.mag.clear();
    this.gun.clear();
    this.flashes = [];
  }

  /** 21.0: what the gun fires (46.0: always bullets). */
  get ballistic() {
    return this.spec.ballistic;
  }

  /** 21.0: the report. */
  get sound() {
    return this.spec.sound;
  }

  /** "Low" for the HUD and the strips: three rounds on a pistol, a fifth of a rifle magazine. */
  get lowAmmo() {
    return Math.max(3, Math.round(this.spec.mag * 0.2));
  }

  get canFire() {
    // A tube magazine can fire between shells: the trigger interrupts the reload.
    const loading = this.reloading && !(this.spec.perRound && this.ammo > 0);
    return !this.holstered && !loading && this.cooldown <= 0 && this.raise > 0.9;
  }

  /** The gun can be seen by others (drawn, or still coming up). */
  get visible() {
    return !this.holstered && this.raise > 0.35;
  }

  /** 11.0: the sights can come up (drawn, ready, not reloading). */
  get canAim() {
    return !this.holstered && !this.reloading && this.raise > 0.5;
  }

  /**
   * A camera-space point of the gun (the muzzle, the ejection port) now: the spec gives it at the hip;
   * with the sights up the whole gun has moved by (ADS pose − hip rest), blended by `ads`.
   */
  camPoint(p: readonly [number, number, number], ads: number, out: THREE.Vector3) {
    const [rx, ry, rz] = this.spec.rest;
    const a = this.spec.ads;
    return out.set(p[0] + (-a.sight[0] - rx) * ads, p[1] + (-a.sight[1] - ry) * ads, p[2] + (a.z - rz) * ads);
  }

  /**
   * Draw a tracer from the actual flash, including this frame's sway, cant and kick.
   * The weapon is rendered through a different lens. Preserve its screen location
   * at the same depth when placing the effect in the world. The common barrel pass
   * then moves both together. Gameplay rays still leave from the aiming axis.
   */
  effectPoint(cam: THREE.PerspectiveCamera, part: 'muzzle' | 'shell', out: THREE.Vector3) {
    const { flash, shell, rest } = this.spec;
    if (part === 'muzzle') out.set(...flash.at);
    else out.set(shell[0] - rest[0], shell[1] - rest[1], shell[2] - rest[2]);
    this.camera.worldToLocal(this.gun.localToWorld(out));
    const scale = this.camera.projectionMatrix.elements[5] / cam.projectionMatrix.elements[5];
    out.x *= scale;
    out.y *= scale;
    return cam.localToWorld(out);
  }

  /** 0 = put away, 1 = ready. */
  get readiness() {
    return this.raise;
  }

  /** H: put the gun away or draw it. A reload in progress is abandoned (the magazine stays as it was). */
  toggleHolster() {
    this.setHolstered(!this.holstered);
  }

  setHolstered(h: boolean, silent = false) {
    if (h === this.holstered) return;
    this.holstered = h;
    if (h) {
      if (this.reloading) {
        this.reloading = false;
        this.ammoDisplay.draw(this.ammo, this.spec.mag, false);
      }
      this.autoReloadT = 0;
      this.raiseTarget = 0;
    } else {
      this.raiseTarget = 1;
    }
    if (!silent) this.audio.holster(h);
  }

  /** Returns true when a round actually left the barrel. */
  tryFire(): boolean {
    if (!this.canFire) return false;
    if (this.ammo <= 0) {
      this.cooldown = 0.3;
      this.audio.dryFire();
      this.startReload();
      return false;
    }
    if (this.reloading) this.reloading = false;
    this.ammo--;
    const k = this.spec.kick;
    this.cycleT = 0;
    this.spent = !!this.hands && !!this.spec.cycle;
    this.cooldown = this.spec.fireInterval;
    this.kickZ.impulse(k.z);
    this.kickRot.impulse(k.rot + rand(-k.rotJitter, k.rotJitter));
    this.kickSide.impulse(rand(-k.side, k.side));
    this.shoulder.velocity += Math.min(120, 62 * Math.sqrt(k.z));
    if (this.hands) this.exertion = Math.min(1, this.exertion + .24);
    this.slideS.value = k.slide;
    this.flashT = this.hands ? 0.038 : 0.05;
    for (const f of this.flashes) {
      f.visible = true;
      f.rotation.z = rand(0, Math.PI * 2);
      f.scale.setScalar(rand(0.8, 1.25));
    }
    this.bloom = Math.min(1, this.bloom + this.spec.bloomPerShot);
    if (!this.spec.launcher) this.audio.gunshot(this.sound);
    this.ammoDisplay.draw(this.ammo, this.spec.mag, false);
    // Auto-reload on empty after the same short beat as before, but on the game clock (pauses with it).
    if (this.ammo === 0) this.autoReloadT = 0.25;
    return true;
  }

  startReload() {
    if (this.holstered || this.reloading || this.ammo === this.spec.mag || this.raise < 0.5) return;
    if (!this.canReload()) return;
    this.onReloadStart();
    this.reloading = true;
    this.reloadT = 0;
    this.reloadStage = 0;
    this.loaded = 0;
    this.rackAfter = this.ammo === 0;
    this.ammoDisplay.draw(0, this.spec.mag, true);
  }

  reset() {
    this.ammo = this.spec.mag;
    this.shoulder.reset();
    this.seating.reset();
    this.exertion = this.tuck = 0;
    this.reloading = false;
    this.autoReloadT = 0;
    this.cycleT = Infinity;
    this.spent = false;
    this.rackAfter = false;
    this.flashT = this.flashLight.intensity = 0;
    for (const f of this.flashes) f.visible = false;
    this.hands?.reset();
    this.loadTilt = 0;
    this.ammoDisplay.draw(this.ammo, this.spec.mag, false);
  }

  update(dt: number, player: Player, mouseDX: number, mouseDY: number, time: number) {
    if (this.autoReloadT > 0) {
      this.autoReloadT -= dt;
      if (this.autoReloadT <= 0) this.startReload();
    }
    this.cooldown -= dt;
    this.bloom = Math.max(0, this.bloom - dt * 1.8);
    // Drawing is quick (ready in ~0.25 s) so combat never waits on it; holstering is a touch slower.
    // 21.0: how quick is the gun's own (the pistol's 22: ready in ~0.12 s; the shotgun's 7: ~0.35 s).
    const target = this.holstered ? 0 : this.raiseTarget;
    this.raise = damp(this.raise, target, this.holstered ? 8 : this.raiseTarget > this.raise ? this.spec.handling.raise : 5, dt);
    this.root.visible = this.raise > 0.015;
    this.kickZ.update(dt);
    this.kickRot.update(dt);
    this.kickSide.update(dt);
    this.slideS.update(dt);

    this.flashT -= dt;
    const flashOn = this.flashT > 0;
    for (const f of this.flashes) f.visible = flashOn;
    this.flashLight.intensity = this.hands ? Math.max(0, this.flashT) * 175 : flashOn ? 3.5 : 0;
    if (this.hands && flashOn && this.flashes.length) {
      (this.flashes[0].material as THREE.MeshBasicMaterial).opacity = Math.min(1, this.flashT * 37);
    }

    // Reload timeline.
    let rTilt = 0;
    let magY = 0;
    let magVis = true;
    const pr = this.spec.perRound;
    if (this.reloading && pr) {
      // Tube magazine: tilt in, then a shell pushed in every `each` seconds until full.
      this.reloadT += dt;
      const t = this.reloadT;
      const into = t - pr.open;
      magVis = into > 0;
      if (into > 0) {
        const phase = (into % pr.each) / pr.each;
        // The shell rises from the hand into the loading port, then the hand drops for the next.
        magY = phase < 0.6 ? -0.12 * (1 - easeOut(phase / 0.6)) : -0.12 * easeOut((phase - 0.6) / 0.4);
        // A shell is in when the hand reaches the port (60% through each cycle).
        const should = Math.floor(into / pr.each + 0.4);
        if (should > this.loaded && this.ammo < this.spec.mag) {
          this.loaded = should;
          this.ammo++;
          this.audio.reload('in', this.reloadKind);
          this.kickZ.impulse(-0.5);
          this.ammoDisplay.draw(this.ammo, this.spec.mag, false);
        }
      } else magY = -0.12;
      if (this.ammo >= this.spec.mag) {
        this.reloading = false;
        // Chamber one: the pump's own cycle (its fore-end and its cha-chunk), as after a shot.
        if (this.rackAfter) this.cycleT = 0;
        this.onReloadDone();
      }
    } else if (pr) magVis = false;
    if (pr) {
      // Tilted for loading while reloading; eases back when full or when the trigger interrupts.
      this.loadTilt = damp(this.loadTilt, this.reloading ? 1 : 0, 9, dt);
      rTilt = this.loadTilt;
    } else if (this.reloading) {
      this.reloadT += dt;
      // Authored for BASE_RELOAD; a slower weapon plays the same beats stretched.
      const t = (this.reloadT * BASE_RELOAD) / this.spec.reloadTime;
      rTilt = t < 0.2 ? easeOut(t / 0.2) : t > 1.12 ? 1 - easeInOut((t - 1.12) / (BASE_RELOAD - 1.12)) : 1;
      if (t > 0.22 && this.reloadStage === 0) {
        this.reloadStage = 1;
        if (this.hands) this.seating.velocity -= 17;
        this.audio.reload('out', this.reloadKind);
      }
      if (t > 0.22 && t < 0.5) magY = -easeOut((t - 0.22) / 0.28) * 0.25;
      else if (t >= 0.5 && t < 0.6) magVis = false;
      else if (t >= 0.6 && t < 0.82) magY = -0.25 * (1 - easeOut((t - 0.6) / 0.22));
      if (t > 0.82 && this.reloadStage === 1) {
        this.reloadStage = 2;
        if (this.hands) this.seating.velocity += 42;
        this.audio.reload('in', this.reloadKind);
        this.kickZ.impulse(-0.8);
        this.ammo = this.spec.mag;
        this.ammoDisplay.draw(this.ammo, this.spec.mag, false);
      }
      if (t > 0.98 && this.reloadStage === 2 && (!this.hands || this.rackAfter)) {
        this.reloadStage = 3;
        if (this.hands) this.seating.velocity -= 29;
        this.audio.reload('rack', this.reloadKind);
        this.slideS.value = 0.035;
        this.kickRot.impulse(-4);
      }
      if (t >= BASE_RELOAD) {
        this.reloading = false;
        this.onReloadDone();
      }
    }
    this.mag.position.y = this.magRest.y + magY;
    this.mag.visible = magVis;
    this.slide.position.z = Math.max(0, this.slideS.value);
    // Pump action: the fore-end comes back and goes forward again after each shot.
    const cy = this.spec.cycle;
    this.cycleT += dt;
    if (cy) {
      const t = this.cycleT - cy.start;
      let z = 0;
      if (t > 0 && t < cy.back) z = cy.travel * easeOut(t / cy.back);
      else if (t >= cy.back && t < cy.back + cy.forward) z = cy.travel * (1 - easeInOut((t - cy.back) / cy.forward));
      if (t > 0 && !this.cycleSound) {
        this.cycleSound = true;
        this.audio.pump();
      }
      if (this.cycleT < cy.start) this.cycleSound = false;
      this.slide.position.z = z;
    }

    const pose = this.hands?.update(dt, this.reloading ? this.reloadT : -1, this.rackAfter, this.cycleT, this.ammo);
    if (pose) rTilt = pose.tilt;

    // Sway lags behind mouse movement; bob follows footsteps.
    this.swayX = damp(this.swayX, clamp(-mouseDX * 0.0004, -0.03, 0.03), 10, dt);
    this.swayY = damp(this.swayY, clamp(mouseDY * 0.0004, -0.03, 0.03), 10, dt);
    // 43.0: the pull-up lowers it as a sprint does (both hands on the ledge).
    this.sprintBlend = damp(this.sprintBlend, (player.sprinting || player.mantling) && !this.reloading ? 1 : 0, player.mantling ? 16 : 8, dt);
    const bobAmt = player.onGround ? Math.min(player.moveAmount, 1.4) : 0.2;
    const bx = Math.cos(player.bobPhase) * 0.012 * bobAmt;
    const by = -Math.abs(Math.sin(player.bobPhase)) * 0.01 * bobAmt;
    const idle = Math.sin(time * 1.3) * 0.002;
    const lowered = 1 - this.raise;

    // 11.0, ADS: blend the hip pose (rest, sprint, reload tilt, lowering) towards the sight pose by
    // `player.ads` (already eased: smoothstep of a linear clock). At e = 1 the root is unrotated and
    // sits at (−sight.x, −sight.y, ads.z), so the sight is on the camera axis. Sway, bob and idle are
    // added on top and mostly fade out (a steadied gun still drifts a little behind the mouse); the
    // kick springs are scaled down so the sight doesn't jump off the target.
    const e = player.ads;
    const rig = player.bodyCam;
    const port = rig.portBlend;
    const loose = (1 - lerp(0.85, 1, rig.blend) * e) * (1 - port);
    // Keep the gun's apparent size under the wider lens. No sprint or recoil FOV here.
    this.camera.fov = 58 * lerp(1, 0.88, e) + 7 * rig.weight;
    this.camera.updateProjectionMatrix();
    const [rx, ry, rz] = this.spec.rest;
    const a = this.spec.ads;
    const extended = pose && this.spec.sound === 'pistol' ? (1 - pose.tilt) * (1 - this.sprintBlend) : 0;
    const hx = rx + this.sprintBlend * -0.02 + (pose?.x ?? 0) - 0.012 * extended;
    const hy = ry - lowered * 0.32 - this.sprintBlend * 0.04 + (pose?.y ?? -rTilt * 0.03) + 0.032 * extended;
    const hz = rz + this.sprintBlend * 0.03 + (pose?.z ?? 0) - 0.041 * extended;
    // At chest height the grip sits closer to centre. Long guns swing in
    // across the vest, the shoulder-mounted tube has less freedom to move.
    const carry = port * (1 - e) * this.raise * (1 - player.mantleK) * (1 - 0.7 * rTilt) * (this.spec.launcher ? 0.5 : 1);
    const reach = Math.min(1, -this.spec.flash.at[2] / 0.62);
    // Shorten the hold near a surface, returning to the regular grip as the
    // gun comes on target. A reload has its own travel and keeps both grips.
    const clearance = lerp(.58, .92, reach);
    const near = 1 - smoothstep(.32, clearance, rig.clearance);
    this.tuck = damp(this.tuck, near * port, 14, dt);
    const tuck = this.tuck * carry * (1 - rTilt) * (1 - this.sprintBlend);
    // A hard seat sends a brief impulse through the support hand. Fire and
    // exertion pull the working area inwards, keeping the catch on its clock.
    this.exertion = Math.max(this.exertion - dt * .34, player.trauma, (1 - player.stamina.frac) * .68);
    const press = pose ? this.exertion * rTilt * (1 - e) : 0;
    const seat = pose ? this.seating.step(0, dt, 18, 35) * (1 - e) : 0;
    this.root.position.set(
      lerp(hx, -a.sight[0], e) + (this.swayX + bx) * loose + (rig.handX - 0.035) * carry - .018 * press + .022 * tuck,
      lerp(hy, -a.sight[1], e) + (this.swayY + by + idle + player.landDip.value * 0.05) * loose + (rig.handY + 0.027) * carry
        + .011 * seat + .013 * press - .021 * tuck,
      lerp(hz, a.z, e) + (rig.handZ + 0.014) * carry + .048 * tuck + .022 * press,
    );
    this.root.rotation.set(
      lerp(lowered * -0.9 + this.sprintBlend * -0.35 + (pose?.pitch ?? rTilt * 0.3), 0, e) + this.swayY * 2 * loose
        + (rig.handPitch + 0.014 + this.sprintBlend * 0.095) * carry - .33 * tuck + .024 * seat,
      lerp(0.07 + this.sprintBlend * 0.5 + (pose?.yaw ?? 0), 0, e) + this.swayX * 3 * loose
        + (rig.handYaw + 0.05 * reach - this.sprintBlend * 0.08) * carry + .13 * tuck,
      lerp((pose?.roll ?? rTilt * 0.55) + this.sprintBlend * 0.2, 0, e) + this.swayX * 2 * loose + rig.weight * 0.065 - rig.roll * 0.6 * (rig.port ? 1 - e : 1)
        + (rig.handRoll + 0.085 * reach) * carry + .16 * tuck - .057 * press - .023 * seat,
    );
    // A quick rearward impulse and a smaller rebound. The muzzle climbs
    // around the grip at the hip. At full ADS recoil travels along the sight
    // axis, leaving the view and the next shot to the gameplay recoil.
    if (port) this.shoulder.step(0, dt, 22, 34);
    else this.shoulder.reset();
    const rear = this.shoulder.value * port;
    const flip = rear * (1 - e);
    const kick = lerp(1, 0.4, e) * (1 - port * (1 - rTilt * (1 - e)));
    this.gun.position.set(this.kickSide.value * 0.001 * kick, this.kickRot.value * 0.0006 * kick + 0.004 * flip,
      this.kickZ.value * 0.025 * kick + rear * lerp(0.031, 0.014, e));
    this.gun.rotation.set(this.kickRot.value * 0.02 * kick + flip * (0.082 - 0.034 * reach),
      this.kickSide.value * 0.01 * kick, this.kickSide.value * 0.015 * kick + 0.021 * flip);
    if (rig.blend && e) {
      // Pivot the visual kick around the sight when shouldered. Real recoil
      // continues to move the world camera and the next shot together.
      _sight.set(...a.sight).applyQuaternion(this.gun.quaternion).add(this.gun.position);
      this.gun.position.x += (a.sight[0] - _sight.x) * rig.blend * e;
      this.gun.position.y += (a.sight[1] - _sight.y) * rig.blend * e;
    }

    if (port) {
      // Rotate the whole mount around the lens. Projecting the gameplay ray
      // through the weapon FOV first keeps the dot and target coincident even
      // when the two cameras have different zoom and the chest is rolling.
      _swing.setFromAxisAngle(_forward, -0.052 * port * e);
      this.root.position.applyQuaternion(_swing);
      this.root.quaternion.premultiply(_swing);
      const proj = this.camera.projectionMatrix.elements;
      _aim.set(rig.aimX / proj[0], rig.aimY / proj[5], -1).normalize();
      _swing.setFromUnitVectors(_forward, _aim);
      this.root.position.applyQuaternion(_swing);
      this.root.quaternion.premultiply(_swing);
    }
    this.hands?.fitSleeves();
    // Only the rearward stroke following a shot clears a spent hull.
    // Chambering after an empty reload is another stroke with nothing to eject.
    if (this.spent && cy && this.cycleT >= cy.start + .64 * cy.back) {
      this.spent = false;
      if (!this.holstered && this.root.visible && player.alive) this.onPumpEject();
    }

    // Strip glow tracks remaining ammo, flashing red when low.
    // 21.0: in the theme's own colour (the corporate LED dimmer than the blaster neon), none on military.
    if (!this.spec.ammoGlow || !this.stripBase) return;
    const frac = this.ammo / this.spec.mag;
    const b = this.stripBase, k = b.b / 3;
    if (this.ammo <= this.lowAmmo && !this.reloading) {
      const p = 0.5 + 0.5 * Math.sin(time * 10);
      this.stripMat.color.setRGB((2.5 + p) * k, 0.2 * k, 0.4 * k);
    } else {
      const f = 0.25 + 0.75 * frac;
      this.stripMat.color.setRGB(b.r * (0.8 + 0.2 * frac), b.g * f, b.b * f);
    }
  }
}
