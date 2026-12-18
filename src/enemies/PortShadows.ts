import * as THREE from 'three';
import type { TacticalEnemy } from './Enemy';
import { isArenaBot } from './arena/ArenaBots';

/** The ports bake the sun and warehouse lights. Keep a moving contact shadow
 * underneath each planted boot without invalidating those shadow maps. */
export class PortShadows {
  private readonly mesh: THREE.InstancedMesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly pivot = new THREE.Object3D();
  private readonly point = new THREE.Vector3();

  constructor(scene: THREE.Scene, capacity: number) {
    const plane = new THREE.PlaneGeometry(2, 2, 10, 10);
    const pos = plane.getAttribute('position');
    const ink = new THREE.BufferAttribute(new Float32Array(pos.count * 4), 4);
    for (let i = 0; i < pos.count; i++) {
      const r2 = pos.getX(i) ** 2 + pos.getY(i) ** 2;
      ink.setXYZW(i, 0.003, 0.004, 0.007, Math.max(0, 1 - r2) ** 3);
    }
    plane.setAttribute('color', ink);
    plane.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true, transparent: true, opacity: .48, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2,
    });
    this.mesh = new THREE.InstancedMesh(plane, mat, capacity * 3);
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    scene.add(this.mesh);
  }

  update(bots: readonly TacticalEnemy[], eye: THREE.Vector3) {
    const { mesh, point, pivot } = this;
    mesh.count = 0;
    for (const bot of bots) {
      const { rig, pos } = bot;
      if (!bot.alive || !rig.feet || !rig.root.visible || (isArenaBot(bot) && bot.airborne)) continue;
      const d2 = pos.distanceToSquared(eye);
      if (d2 > 45 * 45 || mesh.count + 3 > mesh.instanceMatrix.count) continue;
      pivot.rotation.y = bot.yaw;
      pivot.position.copy(pos);
      pivot.position.y += .008;
      pivot.scale.set(.65, 1, .52);
      pivot.updateMatrix();
      mesh.setMatrixAt(mesh.count++, pivot.matrix);
      if (d2 > 18 * 18) continue;
      for (let i = 0; i < 2; i++) {
        const boot = i ? rig.feet.L : rig.feet.R;
        boot.localToWorld(point.set(0, -.1, .044));
        const contact = 1 - THREE.MathUtils.smoothstep(point.y - pos.y, .025, .17);
        if (!contact) continue;
        pivot.position.set(point.x, pos.y + .009, point.z);
        pivot.scale.set(.168 * contact, 1, .307 * contact);
        pivot.updateMatrix();
        mesh.setMatrixAt(mesh.count++, pivot.matrix);
      }
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
    this.mesh.dispose();
  }
}
