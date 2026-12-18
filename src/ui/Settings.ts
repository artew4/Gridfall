import { FPS_CAPS, type FpsCap, type QualityPreset } from '../core/Performance';

export interface Settings {
  /** 0..100 */
  master: number;
  music: number;
  sfx: number;
  muted: boolean;
  /** Graphics preset and frame cap (the cap follows the preset unless changed). */
  quality: QualityPreset;
  fps: FpsCap;
  /** Experimental chest-mounted view, opt-in. */
  bodyCam: boolean;
  /** Slower team battles on the two ports, independent of the camera. */
  portPace: boolean;
  /** One-time control tips in story mode. */
  tips: boolean;
}

const KEY = 'gridfall.settings';
/** Before 10.0 (NEON RAIN): still read, so a returning player keeps their settings. */
const OLD_KEY = 'neonrain.settings';
export const DEFAULTS: Settings = { master: 80, music: 60, sfx: 85, muted: false, quality: 'balanced', fps: 60, bodyCam: false, portPace: true, tips: true };

const pct = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, Math.round(v))) : d);

/** Volume and graphics settings persisted in localStorage (silently in-memory if storage is unavailable). */
export function loadSettings(): Settings {
  try {
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(OLD_KEY);
    if (!raw) return { ...DEFAULTS };
    const o = JSON.parse(raw) as Partial<Settings>;
    return {
      master: pct(o.master, DEFAULTS.master),
      music: pct(o.music, DEFAULTS.music),
      sfx: pct(o.sfx, DEFAULTS.sfx),
      muted: typeof o.muted === 'boolean' ? o.muted : DEFAULTS.muted,
      quality: o.quality === 'power' || o.quality === 'balanced' || o.quality === 'high' ? o.quality : DEFAULTS.quality,
      fps: FPS_CAPS.includes(o.fps as FpsCap) ? (o.fps as FpsCap) : DEFAULTS.fps,
      bodyCam: typeof o.bodyCam === 'boolean' ? o.bodyCam : DEFAULTS.bodyCam,
      portPace: typeof o.portPace === 'boolean' ? o.portPace : DEFAULTS.portPace,
      tips: typeof o.tips === 'boolean' ? o.tips : DEFAULTS.tips,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* private mode or blocked storage: keep the in-memory values */
  }
}
