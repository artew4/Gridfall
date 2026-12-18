import * as THREE from 'three';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

/** Short-range ambient occlusion from the world depth, before the viewmodel
 * clears it. The spiral stays fixed over time, including on a paused frame. */
export function contactShade() {
  const pass = new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      tDepth: { value: null },
      uProjection: { value: new THREE.Vector4() },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0., 1.);
      }
    `,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      uniform sampler2D tDiffuse, tDepth;
      uniform vec4 uProjection; // tan of half FOV (x,y), near, far
      vec3 pointAt(vec2 uv) {
        float z = texture2D(tDepth, uv).x;
        return vec3((2. * uv - 1.) * uProjection.xy, -1.) *
          (uProjection.z / mix(1., uProjection.z / uProjection.w, z));
      }
      void main() {
        vec4 c = texture2D(tDiffuse, vUv);
        vec3 p = pointAt(vUv);
        vec3 n = cross(dFdx(p), dFdy(p));
        n *= inversesqrt(max(dot(n,n), 1.e-18));
        if (-p.z < 45.) {
          vec2 res = vec2(textureSize(tDepth, 0));
          float r = clamp(0.52 * res.y / (-2. * p.z * uProjection.y), 3., 48.);
          vec2 dir = vec2(.8, .6);
          float occ = 0.;
          for (int i = 0; i < 12; i++) {
            float t = (float(i) + .5) / 12.;
            vec2 uv = (floor(gl_FragCoord.xy + dir * (1. + r * t*t)) + .5) / res;
            vec3 d = pointAt(clamp(uv, 0.5/res, 1.-0.5/res)) - p;
            float d2 = dot(d, d);
            float horizon = max(0., dot(n, d) * inversesqrt(d2 + .00008) - .095);
            occ += horizon * (1. - smoothstep(.02, .38, d2));
            dir = mat2(-.73737, .67549, -.67549, -.73737) * dir;
          }
          // Limit the effect in deep corners and on distant scenery.
          c.rgb *= 1. - min(.59, occ * .158) * (1. - smoothstep(18., 45., -p.z));
        }
        gl_FragColor = c;
      }
    `,
  });
  pass.material.depthTest = pass.material.depthWrite = false;
  return pass;
}
