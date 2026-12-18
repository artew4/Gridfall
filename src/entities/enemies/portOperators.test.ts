import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { ArenaGunner } from '../../enemies/arena/ArenaBots';
import type { EnemyCtx } from '../../enemies/Enemy';
import { disposeRig } from '../../enemies/Models';
import { portGait } from '../../enemies/PortGait';
import { ARMORY } from '../weapons/armory';
import { themeRigGun } from '../weapons/theme';
import { OPERATOR_KITS, operatorFor, rigStats } from './operators';

describe('Port uniforms', () => {
  it('uses the port kit only on the two ports and respects level and developer overrides', () => {
    for (const team of ['alpha', 'omega'] as const) {
      expect(operatorFor('oldport', team, 0)).toBe(OPERATOR_KITS.port[team]);
      expect(operatorFor('docks', team, 2)).toBe(OPERATOR_KITS.port[team]);
      expect(operatorFor('docks', team, 1)).toBe(operatorFor('oldport', team, 3));
      expect(operatorFor('docks', team, 1)).not.toBe(operatorFor('docks', team, 0));
      expect(operatorFor('neonblock', team, 1)).toBe(OPERATOR_KITS.night[team]);
      expect(operatorFor('docks', team, 1, 'night')).toBe(OPERATOR_KITS.night[team]);
      expect(operatorFor('desert', team, 0, 'desert')).toBe(OPERATOR_KITS.desert[team]);
      expect(operatorFor('maglev', team, 1, 'corporate')).toBe(OPERATOR_KITS.corporate[team]);
    }
  });

  it('keeps both variants within the original geometry and draw budgets, including their team tape', () => {
    for (const team of ['alpha', 'omega'] as const) for (const slot of [0, 1]) {
      const look = operatorFor('oldport', team, slot);
      const a = look.buildGunner();
      const merged = rigStats.merged;
      const b = look.buildGunner();
      expect(rigStats.merged).toBe(merged);
      expect(a.armorMat.map?.userData.shared).toBe(true);
      expect(a.armorMat.map).toBe(b.armorMat.map);
      expect(a.armorMat).not.toBe(b.armorMat);
      expect(a.glowMat).not.toBe(b.glowMat);
      expect(a.root.userData.ownedGeos).toEqual([]);
      expect(a.root.userData.ownedMats).toHaveLength(2);
      expect(a.glowMat.color.b > a.glowMat.color.r).toBe(team === 'alpha');
      expect(a.parts.filter(m => m.material === a.glowMat).map(m => m.parent!.name).sort()).toEqual(['armL', 'armR', 'torso']);
      let triangles = 0;
      for (const [i, mesh] of a.parts.entries()) {
        const geo = mesh.geometry;
        expect(geo.userData.shared).toBe(true);
        expect(geo).toBe(b.parts[i].geometry);
        triangles += geo.index!.count / 3;
        if (mesh.material === a.armorMat) {
          expect(geo.attributes.uv.count).toBe(geo.attributes.position.count);
          expect(geo.attributes.color.count).toBe(geo.attributes.position.count);
        }
        for (const attr of Object.values(geo.attributes)) expect(attr.array.every(Number.isFinite)).toBe(true);
      }
      expect(triangles).toBeLessThanOrEqual(10974); // merc.glb
      themeRigGun(a.weapon!, 'port');
      let draws = 0;
      a.root.traverse(o => { if (o instanceof THREE.Mesh) draws++; });
      expect(draws).toBeLessThanOrEqual(20);
      disposeRig(a);
      disposeRig(b);
    }
  });
});

class PosedGunner extends ArenaGunner {
  pose(speed: number, phase: number, crouch: number, raise = 0, kick = 0) {
    this.seed = 0;
    this.state = 'fight';
    this.tac.phase = 'fire';
    this.aimAt.set(0, 3, 10);
    this.walkPhase = phase;
    this.crouch = crouch;
    this.aimRaise = raise;
    this.isAiming = raise > .5;
    this.gunKick = kick;
    this.vel.set(0, 0, speed);
    this.animate(1 / 60, { time: 2 } as EnemyCtx, speed);
    this.rig.root.updateMatrixWorld(true);
  }
}

describe('Port operator movement', () => {
  it('preserves weapon, hands and hit volumes through aim, movement and recoil', () => {
    const scene = new THREE.Scene();
    for (const id of ['pistol', 'smg', 'ar', 'shotgun'] as const) {
      const make = (setting: string) => new PosedGunner(new THREE.Vector3(), 1, scene, operatorFor(setting, 'alpha', 0), ARMORY[id].bot);
      const standard = make('tokyo'), port = make('docks');
      expect(port.hitboxes).toEqual(standard.hitboxes);
      for (const raise of [0, .5, 1]) for (const c of [0, .5, 1]) for (const kick of [0, .06]) {
        for (const bot of [standard, port]) bot.pose(4, .75, c, raise, kick);
        for (const part of ['muzzle', 'weapon', 'handL', 'handR'] as const) {
          expect(port.rig[part]!.matrixWorld.equals(standard.rig[part]!.matrixWorld)).toBe(true);
        }
      }
      standard.dispose(scene);
      port.dispose(scene);
    }
  });

  it('plants a sole through the walk and crouch, clearing the ground while running', () => {
    const scene = new THREE.Scene();
    const bot = new PosedGunner(new THREE.Vector3(), 1, scene, operatorFor('docks', 'alpha', 0));
    const { L, R } = bot.rig.feet!;
    const floor = (foot: THREE.Group) => new THREE.Box3().setFromObject(foot, true).min.y;
    let highest = 0;
    for (const speed of [0, 1, 2.4, 4, 6.6]) for (const crouch of [0, .5, 1]) for (let i = 0; i <= 24; ++i) {
      bot.pose(speed, Math.PI * i / 12, crouch);
      const left = floor(L), right = floor(R);
      const support = Math.min(left, right);
      expect(support).toBeGreaterThan(-.001);
      expect(support).toBeLessThan(speed <= 2.4 ? .001 : .03);
      highest = Math.max(highest, left, right);
    }
    expect(highest).toBeGreaterThan(.13);
    bot.dispose(scene);
  });

  it('steps in the direction of travel and extends the leading leg on a slide', () => {
    const rig = OPERATOR_KITS.port.omega.buildGunner();
    const foot = rig.feet!.L;
    const at = () => foot.getWorldPosition(new THREE.Vector3());
    portGait(rig, Math.PI / 2, 0, 3);
    const strafe = at();
    portGait(rig, Math.PI / 2, 0, -3);
    expect(at().x - strafe.x).toBeGreaterThan(.12);
    portGait(rig, Math.PI / 2, 3);
    const forward = at();
    portGait(rig, Math.PI / 2, -3);
    expect(at().z - forward.z).toBeGreaterThan(.5);
    rig.body.position.y = .22;
    rig.body.rotation.x = -.35;
    portGait(rig, 0, 5, 0, 1, 1);
    expect(at().z).toBeGreaterThan(.75);
    disposeRig(rig);
  });
});
