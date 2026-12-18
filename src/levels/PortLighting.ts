import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { Weapon } from '../player/Weapon';
import { mulberry32 } from '../core/math';

/** A cloud layer at infinity. Its horizon also supplies the haze colour and it
 * is captured by the same environment probe that lights glass, water and steel. */
export function portSky(horizon: THREE.ColorRepresentation, sun?: THREE.Vector3) {
  const rand = mulberry32(2045);
  const pattern = new THREE.DataTexture(Uint8Array.from({ length: 256 ** 2 }, () => rand() * 256), 256, 256, THREE.RedFormat);
  pattern.wrapS = pattern.wrapT = THREE.RepeatWrapping;
  pattern.magFilter = THREE.LinearFilter;
  pattern.minFilter = THREE.LinearMipmapLinearFilter;
  pattern.generateMipmaps = true;
  pattern.needsUpdate = true;

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSun: { value: sun ?? new THREE.Vector3(.5, .28, -.75).normalize() },
      uHorizon: { value: new THREE.Color(horizon) },
      uNoise: { value: pattern },
    },
    defines: sun ? { DAY: 1 } : {},
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = (projectionMatrix * viewMatrix * vec4(position, 0.)).xyww;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uSun, uHorizon;
      uniform sampler2D uNoise;
      varying vec3 vDir;
      float cloud(vec2 p) {
        float n = 0.;
        float w = .505;
        for (int i=0; i<6; i++) {
          n += texture2D(uNoise,p).r * w;
          p = mat2(1.71,1.15,-1.15,1.71) * p;
          w *= .51;
        }
        return smoothstep(.34,.72,n);
      }
      void main() {
        vec3 ray = normalize(vDir);
        float h = max(0.,ray.y);
        vec2 p = ray.xz * vec2(.021, .034) / (h+.105);
        float c = cloud(p) * smoothstep(.005, .21, h);
        float s = max(dot(ray,uSun), 0.);
        #ifdef DAY
          vec3 sky = mix(uHorizon, vec3(.098,.245,.46), pow(h,.47));
          sky = mix(sky, vec3(.94,.94,.9) * (1.-.26*c), c*.81);
          sky += vec3(1.,.89,.71) * (pow(s,9.)*.33 + pow(s,330.)*1.65 + smoothstep(.99982,.99997,s)*7.) * (1.-.76*c);
        #else
          vec3 sky = mix(uHorizon, vec3(.009,.019,.035), pow(h,.67));
          sky += (vec3(.014,.023,.032)+vec3(.07,.08,.087)*pow(s,5.)) * c;
        #endif
        gl_FragColor = vec4(sky,1.);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    fog: false,
  });
  const sky = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 16), material);
  sky.frustumCulled = false;
  sky.name = 'sky';
  sky.renderOrder = -10;
  sky.userData.soft = true;
  sky.raycast = () => {};
  return sky;
}

/** Shadow maps are refreshed by Game when the world changes. Only the two
 * main pendants need depth maps. The other fixtures stay in the light pool. */
export function warehouseSpots(scene: THREE.Scene) {
  scene.traverse(o => {
    if (o.userData.staticMerged && o instanceof THREE.Mesh) {
      o.castShadow = !o.material.userData?.noShadow;
      o.receiveShadow = true;
    }
  });
  return [-1, 1].map(side => {
    const spot = new THREE.SpotLight(0xffe6c6, 172, 18, 1.075, .58, 2);
    spot.position.set(0, 6, 16 * side);
    spot.target.position.set(0, 0, 13 * side);
    spot.castShadow = true;
    spot.shadow.mapSize.set(1024, 1024);
    spot.shadow.camera.near = .24;
    spot.shadow.bias = -.00035;
    spot.shadow.normalBias = .026;
    spot.shadow.radius = 2.2;
    scene.add(spot, spot.target);
    return spot;
  });
}

/** The gun is rendered with a separate camera. Track a real light in world
 * space and rotate its direction into that camera, including the body roll.
 * One visibility ray lets roofs, walls and fresh breaches affect the finish. */
export class PortGunLight {
  private key = new THREE.Vector3();
  private rim = new THREE.Vector3();
  private direction = new THREE.Vector3(0, 1, 0);
  private to = new THREE.Vector3();
  private power = 1;

  constructor(private game: Game, private sun?: THREE.Vector3, private spots: THREE.SpotLight[] = []) {}

  update(p: THREE.Vector3, dt: number) {
    let light = 0;
    if (this.sun) {
      this.to.copy(p).addScaledVector(this.sun, 65);
      light = this.game.col.lineOfSight(p, this.to) ? 3.35 : .42;
    } else {
      this.to.set(40, 60, -30).add(p);
      let best = 0;
      for (const spot of this.spots) {
        const intensity = spot.intensity / (p.distanceToSquared(spot.position) + 3);
        if (intensity > best && spot.visible) {
          best = intensity;
          this.to.copy(spot.position);
        }
      }
      for (const g of this.game.glows.list) {
        if (!g.light || g.lightBase < 1) continue;
        const d2 = p.distanceToSquared(g.light.position);
        if (d2 > g.light.distance ** 2) continue;
        const intensity = g.light.intensity / (d2 + 3);
        if (intensity > best) {
          this.to.copy(g.light.position);
          best = intensity;
        }
      }
      light = .23 + (this.game.col.lineOfSight(p, this.to) ? Math.min(best * .89, 3.2) : 0);
    }
    const blend = 1 - Math.exp(-13 * dt);
    this.direction.lerp(this.to.sub(p).normalize(), blend).normalize();
    this.power += (light - this.power) * blend;
  }

  apply(weapon: Pick<Weapon, 'setLightDirections' | 'setKey' | 'fillLight'>) {
    const view = this.game.camera.matrixWorldInverse;
    this.rim.set(-this.direction.x, .38, -this.direction.z).transformDirection(view);
    this.key.copy(this.direction).transformDirection(view);
    weapon.setLightDirections(this.key, this.rim);
    weapon.setKey(this.power);
    weapon.fillLight.color.set(this.sun ? 0xbed2e5 : 0x9eb8cc);
    weapon.fillLight.intensity = this.sun ? .20 : .15;
  }
}
