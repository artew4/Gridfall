import * as THREE from 'three';
import { portFinish } from './PortFinish';
import type { Ballistic } from '../types';
import { RIG_GUNS, rigGunGlow } from '../enemies/rigGuns';
import { DESERT_GUN, desertCamoTexture, desertGunCamo } from '../desertCamo';
import type { TeamId } from '../../combat/Team';

/*
  21.0, weapon themes: every gun is built from the same parts, its materials picked by the map's look.
  The models (kitsune9, hornet, jackal, shotgun) never name a colour: they ask for a role (the frame,
  the furniture, the trim, the glow...) and the theme answers. Shared models and map-specific finishes:

   - 'blaster' (Tokyo, Neon Block): dark sleek gunmetal and graphite polymer, neon
     emissive strips and rings.
   - 'port' (Neon Docks, Old Port): graphite, rubbed steel, tan polymer, cotton sleeves.
   - 'military' (Firebase Viper, Crash Site): matte black and parkerized steel, olive
     drab and coyote polymer, wood and woodland camo furniture, nothing that glows; every gun kinetic
     (tracers, brass).
   - 'desert' (81.0, Desert Outpost): the sand-khaki teams' (desertCamo.ts): an FDE receiver, coyote
     polymer, desert-camo furniture, coyote gloves, the sleeves in the player's team's camo.
   - 'corporate' (Maglev Terminal): white gloss polymer, carbon-fibre panels, satin aluminium, small
     cyan indicator lights (dim: a status LED, not a neon tube).
  46.0: a finish is only a look: every gun fires bullets on every map (tracers, brass, a firearm's report).

  Materials are made fresh for each build (the viewmodel and the menu stage dispose what they built);
  textures (camo, carbon weave) are made once per theme and shared, never disposed with a model.
  The bots carry the same finish: their rig gun takes the theme's frame, furniture and glow (Tdm).
*/

export type GunTheme = 'blaster' | 'military' | 'corporate' | 'desert' | 'port';

/** Material roles a gun model asks for. */
export interface GunMats {
  /** Receiver, slide, barrel: the main metal. */
  frame: THREE.MeshStandardMaterial;
  /** Darker or worn metal: bolts, rails, pins, the muzzle device. */
  steel: THREE.MeshStandardMaterial;
  /** Grips, lower frames, magazines' bodies. */
  polymer: THREE.MeshStandardMaterial;
  /** Stocks, handguards, fore-ends: the gun's "furniture" (tan, camo, wood, white plastic, carbon). */
  furniture: THREE.MeshStandardMaterial;
  /** Polished trim: slide tops, triggers, magazine plates. */
  trim: THREE.MeshStandardMaterial;
  /**
   * Accent strips, rings, the ammo bars: glowing on 'blaster' (the viewmodel swaps it for its own
   * ammo-strip material), a dim LED on 'corporate', plain dark metal on 'military'.
   */
  glow: THREE.Material;
  /** Does `glow` glow (the viewmodel lights the ammo strips only then). */
  glows: boolean;
  glove: THREE.MeshStandardMaterial;
  sleeve: THREE.MeshStandardMaterial;
  /** The sleeve's cuff (a stripe on 'blaster', plain otherwise). */
  cuff: THREE.Material;
}

interface Palette {
  frame: [number, number, number, number];
  steel: [number, number, number, number];
  polymer: [number, number, number, number];
  furniture: [number, number, number, number];
  trim: [number, number, number, number];
  /** Linear HDR colour of the glow, or null: no glow (matte dark metal instead). */
  glow: [number, number, number] | null;
  glove: number;
  sleeve: number;
  /** A texture on the furniture (and the sleeve), made once per theme. */
  furnitureMap?: () => THREE.Texture;
  sleeveMap?: boolean;
}

/** colour, metalness, roughness, envMapIntensity */
const PALETTES: Record<GunTheme, Palette> = {
  port: {
    frame: [0x424547, 0.62, 0.48, 0.8],
    steel: [0x252727, 0.68, 0.42, 0.85],
    polymer: [0x323331, 0.05, 0.75, 0.5],
    furniture: [0x86745d, 0.05, 0.78, 0.53],
    trim: [0x696b69, 0.75, 0.38, 0.93],
    glow: null,
    glove: 0x48433a,
    sleeve: 0x555646,
  },
  blaster: {
    frame: [0x5c6070, 0.8, 0.3, 1.4],
    steel: [0x2a2c33, 0.7, 0.35, 1.1],
    polymer: [0x24262d, 0.25, 0.5, 1.0],
    furniture: [0x1c1e24, 0.35, 0.45, 1.0],
    trim: [0xb0b5bf, 0.9, 0.18, 2],
    glow: [0.3, 2.4, 3.0],
    glove: 0x24242a,
    sleeve: 0x2a2d3a,
  },
  military: {
    frame: [0x222322, 0.55, 0.55, 0.8],
    steel: [0x3c3d3a, 0.7, 0.45, 0.9],
    polymer: [0x3d4230, 0.05, 0.85, 0.5],
    furniture: [0xffffff, 0.05, 0.8, 0.5],
    trim: [0x55574f, 0.7, 0.45, 1.0],
    glow: null,
    glove: 0x4a4636,
    sleeve: 0xb8b8a8,
    furnitureMap: () => woodlandCamo(),
    sleeveMap: true,
  },
  desert: {
    frame: [DESERT_GUN.fde, 0.35, 0.6, 0.6],
    steel: [DESERT_GUN.dark, 0.7, 0.45, 0.8],
    polymer: [DESERT_GUN.coyote, 0.05, 0.75, 0.45],
    furniture: [0xffffff, 0.05, 0.8, 0.45],
    trim: [0x4c4436, 0.6, 0.5, 0.8],
    glow: null,
    glove: 0x7a6448,
    sleeve: 0xffffff,
    furnitureMap: () => desertGunCamo(),
    sleeveMap: true,
  },
  corporate: {
    frame: [0xc4c9cd, 0.15, 0.3, 0.9],
    steel: [0xa9b0b6, 0.85, 0.25, 1.4],
    polymer: [0xb4babf, 0.05, 0.38, 0.85],
    furniture: [0xffffff, 0.3, 0.35, 1.2],
    trim: [0x2a2f35, 0.6, 0.3, 1.2],
    glow: [0.25, 1.1, 1.6],
    glove: 0x9aa1a7,
    sleeve: 0x9ea5ab,
    furnitureMap: () => carbonWeave(),
  },
};

const maps: Partial<Record<GunTheme, THREE.Texture>> = {};
/** The theme's furniture texture (made once, shared by every build, never disposed with a model). */
function furnitureMap(theme: GunTheme) {
  const p = PALETTES[theme];
  if (!p.furnitureMap) return null;
  if (!maps[theme]) {
    const t = p.furnitureMap();
    t.userData.shared = true;
    maps[theme] = t;
  }
  return maps[theme]!;
}

/** Fresh materials for one build of a gun in `theme` (81.0: `team`: whose sleeves, on the Desert). */
export function gunMats(theme: GunTheme, team: TeamId = 'alpha'): GunMats {
  const p = PALETTES[theme];
  const std = ([color, metalness, roughness, env]: [number, number, number, number], map: THREE.Texture | null = null) =>
    new THREE.MeshStandardMaterial({ color, metalness, roughness, envMapIntensity: env, map });
  const fm = furnitureMap(theme);
  const glow = p.glow ? new THREE.MeshBasicMaterial({ color: new THREE.Color(...p.glow) }) : std([0x2b2c2a, 0.6, 0.5, 0.8]);
  const mats: GunMats = {
    frame: std(p.frame),
    steel: std(p.steel),
    polymer: std(p.polymer),
    furniture: std(p.furniture, fm),
    trim: std(p.trim),
    glow,
    glows: !!p.glow,
    glove: new THREE.MeshStandardMaterial({ color: p.glove, roughness: 0.8, metalness: 0.05 }),
    sleeve: new THREE.MeshStandardMaterial({ color: p.sleeve, roughness: 0.88, map: p.sleeveMap ? (theme === 'desert' ? desertCamoTexture(team) : fm) : null }),
    cuff: p.glow ? glow : std([0x2b2c2a, 0.3, 0.7, 0.5]),
  };
  if (theme === 'port') {
    for (const mat of [mats.frame, mats.steel, mats.polymer, mats.furniture, mats.trim]) portFinish(mat);
    portFinish(mats.sleeve, true);
    portFinish(mats.glove, true);
  }
  return mats;
}

/** The colour the viewmodel's ammo strips take (HDR), or null: the theme doesn't glow. */
export function stripColour(theme: GunTheme): THREE.Color | null {
  const g = PALETTES[theme].glow;
  return g ? new THREE.Color(...g) : null;
}

/** Finish shared by the player's and the bots' guns for this map. */
export function gunThemeFor(setting: string): GunTheme {
  if (setting === 'maglev') return 'corporate';
  if (setting === 'docks' || setting === 'oldport') return 'port';
  if (setting === 'tokyo' || setting === 'neonblock') return 'blaster';
  if (setting === 'desert') return 'desert';
  return 'military';
}

/*
  The bots' guns: their rig gun is a few merged boxes in the kit's shared gun material. On spawn it
  takes the theme's (one shared material per theme) and, where the theme glows, a pair of accent
  strips down its sides (one shared geometry and material): no per-bot material, nothing to free.
*/
const BOT_GUN: Record<GunTheme, { color: number; metalness: number; roughness: number; env: number }> = {
  port: { color: 0x48453f, metalness: 0.45, roughness: 0.58, env: 0.4 },
  blaster: { color: 0x3a3e48, metalness: 0.7, roughness: 0.35, env: 0.6 },
  military: { color: 0x2a2b27, metalness: 0.4, roughness: 0.7, env: 0.3 },
  corporate: { color: 0xdfe3e6, metalness: 0.15, roughness: 0.35, env: 0.6 },
  // (A shade lighter than the viewmodel's FDE: a bot's gun is small and mostly in its own shadow.)
  desert: { color: 0xa48d6a, metalness: 0.1, roughness: 0.7, env: 0.45 },
};
const botMats: Partial<Record<GunTheme, { body: THREE.Material; model: THREE.Material; accent: THREE.Material | null }>> = {};
let accentGeo: THREE.BufferGeometry | null = null;
function botFinish(theme: GunTheme) {
  if (!botMats[theme]) {
    const b = BOT_GUN[theme], g = PALETTES[theme].glow;
    const body = new THREE.MeshStandardMaterial({ color: b.color, metalness: b.metalness, roughness: b.roughness, envMapIntensity: b.env });
    // 66.0: a model's roles are shades of the colour (its vertex colours, models.ts).
    const model = body.clone();
    model.vertexColors = true;
    const accent = g ? new THREE.MeshBasicMaterial({ color: new THREE.Color(...g).multiplyScalar(0.8) }) : null;
    body.userData.shared = model.userData.shared = true;
    if (accent) accent.userData.shared = true;
    botMats[theme] = { body, model, accent };
  }
  if (!accentGeo) {
    accentGeo = new THREE.BoxGeometry(0.004, 0.014, 0.4);
    accentGeo.userData.shared = true;
  }
  return botMats[theme]!;
}

/** Give a bot's rig gun (its `weapon` pivot) the theme's finish: the body material, the accent strips. */
export function themeRigGun(weapon: THREE.Object3D, theme: GunTheme) {
  const f = botFinish(theme);
  for (const o of weapon.children) {
    const m = o as THREE.Mesh;
    if (m.isMesh && !m.userData.gunAccent && (m.material as THREE.Material).userData.shared) m.material = m.geometry.getAttribute('color') ? f.model : f.body;
  }
  if (!f.accent) return;
  const id = weapon.userData.gunId as keyof typeof RIG_GUNS | undefined;
  // 66.0: a model's own glow parts.
  const lit = id ? rigGunGlow(id) : null;
  if (lit) {
    const a = new THREE.Mesh(lit, f.accent);
    a.userData.gunAccent = true;
    weapon.add(a);
    return;
  }
  // 22.0: on a merc rig's gun model, where that gun's sides are; else along the old rifle box.
  const [ax, ay, az, len] = id ? RIG_GUNS[id].accent : [0.037, 0.02, 0.02, 0.4];
  for (const s of [-1, 1]) {
    const a = new THREE.Mesh(accentGeo!, f.accent);
    a.userData.gunAccent = true;
    a.position.set(s * (ax + 0.002), ay, az);
    a.scale.set(1, id ? 0.7 : 1, len / 0.4);
    weapon.add(a);
  }
}

/**
 * A bot's gun in a theme: a fresh copy per spawn (the armory's entry is never changed, and a DEV A/B
 * that edits it is seen at once). 46.0: every round a bullet, whatever the finish.
 */
export function themedArm<T extends { ballistic: Ballistic }>(arm: T, _theme: GunTheme): T {
  return { ...arm };
}

/** Woodland camo: olive base, blotches of dark green, brown and khaki (tiles). */
function woodlandCamo() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = '#4c5530';
  g.fillRect(0, 0, 128, 128);
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  for (const [col, n, r] of [['#2c3520', 14, 16], ['#5e4a30', 10, 13], ['#7d7a52', 8, 10], ['#1d2216', 9, 8]] as const) {
    g.fillStyle = col;
    for (let i = 0; i < n; i++) {
      const x = rnd() * 128, y = rnd() * 128;
      for (const dx of [-128, 0, 128]) for (const dy of [-128, 0, 128]) {
        g.beginPath();
        g.ellipse(x + dx, y + dy, r * (0.6 + rnd() * 0.8), r * (0.4 + rnd() * 0.6), rnd() * Math.PI, 0, Math.PI * 2);
        g.fill();
      }
    }
  }
  return tile(c);
}

/** Carbon-fibre twill: a 2/2 weave of dark tows with a satin sheen across them (tiles). */
function carbonWeave() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.fillStyle = '#16181b';
  g.fillRect(0, 0, 64, 64);
  const n = 8, s = 64 / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const warp = (i + j) % 4 < 2;
    const grd = warp ? g.createLinearGradient(i * s, 0, (i + 1) * s, 0) : g.createLinearGradient(0, j * s, 0, (j + 1) * s);
    grd.addColorStop(0, '#202327');
    grd.addColorStop(0.5, '#3a3f45');
    grd.addColorStop(1, '#202327');
    g.fillStyle = grd;
    g.fillRect(i * s + 0.5, j * s + 0.5, s - 1, s - 1);
  }
  return tile(c);
}

function tile(c: HTMLCanvasElement) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}
