import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import type { AudioEngine } from '../audio/AudioEngine';
import type { Effects } from '../combat/Effects';
import type { Player } from '../player/Player';
import { CollisionWorld, PIERCE } from '../world/Collision';
import { Destruction } from '../world/Destruction';
import { Gunner } from './Enemy';
import { Nav } from './Nav';
import { Projectiles } from './Projectiles';

const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

function shot(from = v(0, 1.2, -0.25), dir = v(0, 0, 1)) {
  const scene = new THREE.Scene(), col = new CollisionWorld();
  const impact = vi.fn(), hit = vi.fn(), playerHit = vi.fn();
  const fx = { impact, sparks() {} } as unknown as Effects;
  const audio = { roundWhiz() {}, hitSurface() {} } as unknown as AudioEngine;
  const rounds = new Projectiles(scene, col, fx, audio);
  const player = { alive: true, heightScale: 1, pos: v(0, 0, 0.95) };
  rounds.onPlayerHit = playerHit;
  rounds.fire(from, dir, 70);
  const advance = (hz: number) => {
    for (let i = 0; i < 4; i++) rounds.update(1 / hz, player as Player);
  };
  return { scene, col, rounds, player, impact, hit, playerHit, advance };
}

describe('Bot rounds crossing cover and a target in the same step', () => {
  it.each([30, 60, 120])('stops at brick and chips it once at %i Hz', (hz) => {
    const { col, advance, playerHit } = shot();
    const wall = col.add(-1, 0, 0, 1, 3, 0.5);
    wall.wreck = vi.fn();
    advance(hz);
    expect(playerHit).not.toHaveBeenCalled();
    expect(wall.wreck).toHaveBeenCalledOnce();
  });

  it.each([30, 60, 120])('hits through a board only after losing damage at %i Hz', (hz) => {
    const { col, advance, playerHit, impact } = shot();
    const board = col.add(-1, 0, 0, 1, 3, 0.15, 'wood');
    board.wreck = vi.fn();
    advance(hz);
    expect(playerHit).toHaveBeenCalledOnce();
    expect(playerHit.mock.calls[0][0]).toBeCloseTo(10 * PIERCE.wood[1]);
    expect(board.wreck).toHaveBeenCalledOnce();
    expect(impact.mock.calls.map((call) => call[3])).toEqual([board, board]);
  });

  it.each([60, 300])('chips cardboard before the hitbox protruding through it at %i Hz', (hz) => {
    const { col, advance, player, playerHit } = shot();
    const panel = col.add(-1, 0, 0, 1, 2.1, 0.06, 'cardboard');
    panel.wreck = vi.fn();
    // At 300 Hz the first step reaches the hit volume but stops short of the panel.
    player.pos.z = panel.max.z + 0.35;
    advance(hz);
    expect(panel.wreck).toHaveBeenCalledOnce();
    expect(playerHit).toHaveBeenCalledOnce();
    expect(playerHit.mock.calls[0][0]).toBeCloseTo(10 * PIERCE.cardboard);
  });

  it('attenuates bot damage through the same cardboard', () => {
    const { scene, col, rounds, advance, player, hit } = shot();
    const panel = col.add(-1, 0, 0, 1, 2.1, 0.06, 'cardboard');
    player.pos.z = 5;
    const bot = new Gunner(v(0, 0, panel.max.z + 0.48), 0, scene);
    bot.team = 'alpha';
    rounds.targets = { bots: [bot], damage: 10, hit, nearMiss() {} };
    advance(30);
    expect(hit).toHaveBeenCalledOnce();
    expect(hit.mock.calls[0][1]).toBeCloseTo(10 * PIERCE.cardboard);
  });

  it('cannot put the muzzle through the panel to bypass it', () => {
    const { scene, col, rounds, advance, playerHit } = shot();
    rounds.clear();
    const bot = new Gunner(v(0, 0, -0.5), 0, scene);
    bot.rig.root.position.copy(bot.pos);
    const muzzle = bot.rig.muzzle!.getWorldPosition(v());
    const panel = col.add(-1, 0, 0, 1, 2.1, 0.06, 'cardboard');
    expect(muzzle.z).toBeGreaterThan(panel.max.z);
    rounds.fire(muzzle, v(0, 0, 1), 70, bot);
    advance(60);
    expect(playerHit.mock.calls[0][0]).toBeCloseTo(10 * PIERCE.cardboard);
  });

  it('hits a nearer hostile bot before the player, passing a teammate', () => {
    const { scene, rounds, advance, playerHit, hit } = shot();
    const friend = new Gunner(v(0, 0, 0.2), 0, scene);
    const bot = new Gunner(v(0, 0, 0.55), 0, scene);
    bot.team = 'alpha';
    rounds.targets = { bots: [friend, bot], damage: 10, hit, nearMiss() {} };
    advance(30);
    expect(rounds.passedFriends).toBe(1);
    expect(hit).toHaveBeenCalledOnce();
    expect(hit.mock.calls[0][0]).toBe(bot);
    expect(playerHit).not.toHaveBeenCalled();
  });

  it('hits the player before a farther bot and wall', () => {
    const { scene, col, rounds, advance, playerHit, hit, impact } = shot();
    const bot = new Gunner(v(0, 0, 1.5), 0, scene);
    bot.team = 'alpha';
    rounds.targets = { bots: [bot], damage: 10, hit, nearMiss() {} };
    col.add(-1, 0, 2, 1, 3, 2.2);
    advance(30);
    expect(playerHit).toHaveBeenCalledOnce();
    expect(hit).not.toHaveBeenCalled();
    expect(impact).not.toHaveBeenCalled();
  });

  it('scales the top of the hit volume with crouch and accepts shots from directly above', () => {
    const high = shot(v(0, 1.6, -0.25));
    high.player.heightScale = 2 / 3;
    high.advance(60);
    expect(high.playerHit).not.toHaveBeenCalled();
    const down = shot(v(0, 3, 0.95), v(0, -1, 0));
    down.player.heightScale = 2 / 3;
    down.advance(60);
    expect(down.playerHit).toHaveBeenCalledOnce();
  });
});

function across(col: CollisionWorld) {
  const nav = new Nav(col, { nodes: [v(0, 0, -4), v(0, 0, 4)], links: [] });
  nav.ensureVaultLinks();
  return nav;
}

describe('Bot routes through damaged walls', () => {
  it('waits for headroom even when the knee and chest fit', () => {
    const col = new CollisionWorld();
    const d = new Destruction(new THREE.Scene(), col, { broke() {}, changed() {} });
    d.add(-2.5, 0, -0.1, 2.5, 17 / 6, 0.1, new THREE.MeshStandardMaterial(), 'brick', 'concrete', { hangs: true });
    d.build();
    const nav = across(col);
    const [a, b] = nav.nodes;
    const blast = { breach: 1.2, crack: 1.3, power: 20 };
    d.blast(v(0, 0.1), blast);
    expect(col.ceilingAbove(0, 0, 0.48, 0)).toBeCloseTo(17 / 12);
    expect(nav.relinkNear(v())).toEqual({ walk: 0, vault: 0 });
    expect(nav.clear(a, b)).toBe(false);
    expect(nav.route(a, b, { vault: true })).toEqual([]);
    d.blast(v(0, 1.6), blast);
    expect(nav.relinkNear(v()).walk).toBe(1);
    expect(nav.route(a, b, { vault: true })).toContain(1);
    expect(nav.relinkNear(v()).walk).toBe(0);
  });

  it('cuts a walk, then its vault as a heap grows, and restores both on reset', () => {
    const col = new CollisionWorld(), nav = across(col);
    const clean = nav.snapshot();
    const heap = col.add(-1, 0, -0.2, 1, 0.6, 0.2);
    heap.fragment = true;
    heap.vault = true;
    expect(nav.recheckNear(v(), 2.5).closed).toBe(1);
    expect(nav.edges[0]).toEqual([]);
    expect(nav.vaultEdges).toEqual([[1], [0]]);
    heap.max.y = 1.36;
    heap.vault = false;
    expect(nav.recheckNear(v(), 2.5).closed).toBe(1);
    expect(nav.vaultEdges).toEqual([[], []]);
    col.remove(heap);
    nav.restore(clean);
    expect(nav.snapshot()).toEqual(clean);
  });

  it('rejects a slot narrower than a gunner and a vault without headroom', () => {
    const col = new CollisionWorld();
    const wall = col.add(-2, 0, -0.03, 2, 2.1, 0.03);
    const nav = across(col);
    col.remove(wall);
    const left = col.add(-2, 0, -0.03, -0.45, 2.1, 0.03);
    const right = col.add(0.45, 0, -0.03, 2, 2.1, 0.03);
    left.fragment = right.fragment = true;
    expect(nav.relinkNear(v())).toEqual({ walk: 0, vault: 0 });
    col.remove(left);
    col.remove(right);
    const sill = col.add(-2, 0, -0.03, 2, 0.6, 0.03);
    const lintel = col.add(-2, 2, -0.03, 2, 3, 0.03);
    sill.vault = sill.fragment = lintel.fragment = true;
    expect(nav.relinkNear(v())).toEqual({ walk: 0, vault: 0 });
    col.remove(lintel);
    expect(nav.relinkNear(v())).toEqual({ walk: 0, vault: 1 });
  });

  it('leaves authored window and stair links alone', () => {
    const col = new CollisionWorld();
    col.add(-2, 0, -0.2, 2, 3, 0.2);
    const nav = new Nav(col, {
      nodes: [v(0, 0, -2), v(0, 0, 2), v(1, 0, -2), v(1, 2, 2)],
      links: [[2, 3]], windows: [[0, 1]],
    });
    nav.ensureVaultLinks();
    const before = nav.snapshot();
    nav.recheckNear(v(), 2.5);
    expect(nav.snapshot()).toEqual(before);
  });
});
