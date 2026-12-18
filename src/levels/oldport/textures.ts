import * as THREE from 'three';
import { mulberry32 } from '../../core/math';

// The harbour's signs, air, water and the canvas paint used by Jungle's moss overlay.
// The buildings and yard use the shared PBR finishes in PortMaterials.ts.

function canvas(w: number, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return { c, g: c.getContext('2d')! };
}

function finish(c: HTMLCanvasElement, srgb = true) {
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  if (srgb) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/** A soft blob on every side of the tile (wraps without seams). */
function blob(g: CanvasRenderingContext2D, S: number, x: number, y: number, r: number, inner: string) {
  for (const dx of [-S, 0, S]) for (const dy of [-S, 0, S]) {
    if (x + dx + r < 0 || x + dx - r > S || y + dy + r < 0 || y + dy - r > S) continue;
    const grd = g.createRadialGradient(x + dx, y + dy, 0, x + dx, y + dy, r);
    grd.addColorStop(0, inner);
    grd.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grd;
    g.fillRect(x + dx - r, y + dy - r, r * 2, r * 2);
  }
}

function speckle(g: CanvasRenderingContext2D, S: number, rnd: () => number, n: number, light: string, dark: string) {
  for (let i = 0; i < n; i++) {
    g.fillStyle = rnd() < 0.5 ? light : dark;
    g.fillRect(rnd() * S, rnd() * S, 1, 1);
  }
}

/** Base coat for world/Containers.overgrownContainerTexture, which draws this canvas onto its own. */
export function containerTexture(paint: string, seed = 0) {
  const S = 256;
  const { c, g } = canvas(S);
  const rnd = mulberry32(1710 + seed);
  g.fillStyle = paint;
  g.fillRect(0, 0, S, S);
  // Chalky fade towards the top (the sun side).
  const fade = g.createLinearGradient(0, 0, 0, S);
  fade.addColorStop(0, 'rgba(245,240,228,0.2)');
  fade.addColorStop(1, 'rgba(245,240,228,0)');
  g.fillStyle = fade;
  g.fillRect(0, 0, S, S);
  const ribs = 12;
  for (let k = 0; k < ribs; k++) {
    const x = (k * S) / ribs;
    g.fillStyle = 'rgba(0,0,0,0.2)';
    g.fillRect(x, 0, 3, S);
    g.fillStyle = 'rgba(255,250,235,0.12)';
    g.fillRect(x + 5, 0, 4, S);
  }
  for (let i = 0; i < 18; i++) {
    const x = rnd() * S, l = 12 + rnd() * 70;
    const grd = g.createLinearGradient(0, 0, 0, l);
    grd.addColorStop(0, 'rgba(120,64,34,0.42)');
    grd.addColorStop(1, 'rgba(120,64,34,0)');
    g.fillStyle = grd;
    g.fillRect(x, rnd() * S * 0.7, 2 + rnd() * 3, l);
  }
  for (let i = 0; i < 10; i++) blob(g, S, rnd() * S, rnd() * S, 8 + rnd() * 24, 'rgba(110,60,32,0.25)');
  speckle(g, S, rnd, 5000, 'rgba(250,245,230,0.09)', 'rgba(0,0,0,0.12)');
  return finish(c);
}

/** A painted stencil sign on weathered board (warehouse number, dock name). */
export function stencilSign(text: string, sub: string, bg = '#d8cfbc', ink = '#4a3a2c') {
  const { c, g } = canvas(512, 128);
  g.fillStyle = bg;
  g.fillRect(0, 0, 512, 128);
  g.fillStyle = ink;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = 'bold 60px "Arial Narrow", "Helvetica Neue", Arial, sans-serif';
  g.fillText(text, 256, 52);
  g.font = '24px monospace';
  g.fillText(sub, 256, 104);
  const rnd = mulberry32(text.length * 17);
  for (let i = 0; i < 40; i++) blob(g, 512, rnd() * 512, rnd() * 128, 6 + rnd() * 22, 'rgba(250,245,230,0.25)');
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** A tangent-space ripple normal map for the water (tiles; scrolled per frame). */
export function rippleNormalTexture() {
  const S = 256;
  const { c, g } = canvas(S);
  const img = g.createImageData(S, S);
  const rnd = mulberry32(1740);
  const waves: [number, number, number, number][] = [];
  for (let i = 0; i < 9; i++) waves.push([1 + Math.floor(rnd() * 5), Math.floor(rnd() * 5) - 2, rnd() * Math.PI * 2, 0.4 + rnd() * 0.6]);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    let dx = 0, dy = 0;
    for (const [kx, ky, ph, a] of waves) {
      const t = ((kx * x + ky * y) / S) * Math.PI * 2 + ph;
      const d = Math.cos(t) * a;
      dx += d * kx;
      dy += d * ky;
    }
    const n = new THREE.Vector3(-dx * 0.05, -dy * 0.05, 1).normalize();
    const i = (y * S + x) * 4;
    img.data[i] = (n.x * 0.5 + 0.5) * 255;
    img.data[i + 1] = (n.y * 0.5 + 0.5) * 255;
    img.data[i + 2] = (n.z * 0.5 + 0.5) * 255;
    img.data[i + 3] = 255;
  }
  g.putImageData(img, 0, 0);
  return finish(c, false);
}

/** A soft horizontal haze band (alpha gradient) for the mist over the water. */
export function hazeTexture() {
  const { c, g } = canvas(256, 64);
  const grd = g.createLinearGradient(0, 0, 0, 64);
  grd.addColorStop(0, 'rgba(255,255,255,0)');
  grd.addColorStop(0.55, 'rgba(255,255,255,0.75)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 256, 64);
  const side = g.createLinearGradient(0, 0, 256, 0);
  side.addColorStop(0, 'rgba(0,0,0,1)');
  side.addColorStop(0.2, 'rgba(0,0,0,0)');
  side.addColorStop(0.8, 'rgba(0,0,0,0)');
  side.addColorStop(1, 'rgba(0,0,0,1)');
  g.globalCompositeOperation = 'destination-out';
  g.fillStyle = side;
  g.fillRect(0, 0, 256, 64);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
