import { describe, expect, it, vi } from 'vitest';
import { AudioEngine } from '../AudioEngine';
import { DESIGNS } from './Designs';
import { Rng } from './Dsp';

describe('63.0: the sound effects (Designs)', () => {
  it('cardboard has a quick punch and a longer rip at the hit point, louder when the sheet falls', () => {
    const audio = new AudioEngine();
    const sample = vi.fn((_key: string, _pos: object, _send: number, _volume: number) => true);
    Object.assign(audio, { started: true, sample });
    const p = { x: 2, y: 1, z: 3 };
    audio.hitSurface(p, 'cardboard');
    audio.crumble(p, 'cardboard', false);
    audio.crumble(p, 'cardboard', true);
    const [hit, rip, fall] = sample.mock.calls;
    expect(sample.mock.calls.map(([key, pos]) => [key, pos])).toEqual([['impact_cardboard', p], ['cardboard_rip', p], ['cardboard_rip', p]]);
    expect(fall[3]).toBeGreaterThan(rip[3]);

    const sr = 48000;
    const render = (key: string) => DESIGNS.find(([k]) => k === key)![2](new Rng(42), sr);
    expect(render(hit[0]).length / sr).toBeLessThan(0.12);
    const tear = render(rip[0]);
    expect(tear.subarray(0.12 * sr).some((v) => Math.abs(v) > 0.05)).toBe(true);
    expect(tear.length / sr).toBeLessThan(0.4);
  });

  it('every design renders finite, peaking at its level, starting at once, its variants different; the bank fast', () => {
    const sr = 48000;
    let ms = 0;
    for (const [key, n, d] of DESIGNS) {
      const outs: Float32Array[] = [];
      for (let v = 0; v < Math.min(n, 2); v++) {
        const t0 = performance.now();
        const x = d(new Rng(100 + v), sr);
        ms += performance.now() - t0;
        let peak = 0, firstLoud = -1, finite = true;
        for (let i = 0; i < x.length; i++) {
          if (!Number.isFinite(x[i])) finite = false;
          const a = Math.abs(x[i]);
          peak = Math.max(peak, a);
          if (firstLoud < 0 && a > 0.05) firstLoud = i;
        }
        expect(finite, key).toBe(true);
        expect(peak, key).toBeGreaterThan(0.4);
        expect(peak, key).toBeLessThanOrEqual(0.93);
        // Audible within 20 ms (no silence before the sound; the cloth rustles swell in).
        if (!['draw', 'jump', 'slide', 'mantle'].includes(key)) expect(firstLoud / sr, key).toBeLessThan(0.02);
        outs.push(x);
      }
      if (outs.length === 2) expect(outs[0].some((v, i) => Math.abs(v - (outs[1][i] ?? 0)) > 0.01), key).toBe(true);
    }
    expect(ms).toBeLessThan(3000);
    console.log('render ms (two variants each):', Math.round(ms));
  });
});
