import * as THREE from 'three';
import { DISPLAY_GRADE_FN } from './renderRealism';

/**
 * Per-realm cinematic grade. Bloom runs on linear HDR, before tone mapping.
 * Colour grade runs on the tone-mapped image in linear light. Vignette, grain,
 * chromatic aberration and letterboxing are flat-screen only (`uComfort`).
 */
export interface Look {
  exposure: number;
  bloom: [strength: number, radius: number, threshold: number];
  contrast: number;
  saturation: number;
  /** colour pushed into shadows / highlights (split toning) */
  shadows: string;
  highlights: string;
  vignette: number;
  godRays: number;
}

export const DEFAULT_LOOK: Look = { exposure: 1.05, bloom: [0.22, 0.55, 1.15], contrast: 1.04, saturation: 1.0, shadows: '#0c1018', highlights: '#fff6ea', vignette: 0.28, godRays: 0 };

/** Film grade + warp + chromatic aberration + grain, in one pass. */
export const GradeShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uAmt: { value: 0 },
    uFlash: { value: 0 },
    uColor: { value: new THREE.Color('#b388ff') },
    uContrast: { value: 1.08 },
    uSat: { value: 1 },
    uShadows: { value: new THREE.Color('#0a1020') },
    uHighlights: { value: new THREE.Color('#fff2e0') },
    uVignette: { value: 0.55 },
    uBars: { value: 0 },
    /** 1 in a headset: keep the colour grade, drop lens effects that cause discomfort. */
    uComfort: { value: 0 },
  },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform float uTime, uAmt, uFlash, uContrast, uSat, uVignette, uBars, uComfort;
    uniform vec3 uColor, uShadows, uHighlights; varying vec2 vUv;
    ${DISPLAY_GRADE_FN}
    float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898,78.233)))*43758.5453); }
    vec3 srgbToLinear(vec3 c){
      return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(vec3(0.04045), c));
    }
    vec3 linearToSrgb(vec3 c){
      c = max(c, vec3(0.0));
      return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(vec3(0.0031308), c));
    }
    void main(){
      vec2 c = vUv - 0.5; float r = length(c);
      float comfort = clamp(uComfort, 0.0, 1.0);
      float amt = uAmt * uAmt * (1.0 - comfort);
      // subtle lens chromatic aberration at the edges, stronger while warping. Off in a headset.
      float ca = (0.00045 * r * r * 4.0 + amt * 0.02) * (1.0 - comfort);
      vec3 col;
      if (amt > 0.001) {
        col = vec3(0.0);
        for (int i = 0; i < 10; i++) {
          float k = float(i)/9.0; vec2 o = c*(1.0 - amt*0.35*k);
          col.r += texture2D(tDiffuse, 0.5 + o*(1.0+ca)).r; col.g += texture2D(tDiffuse, 0.5 + o).g; col.b += texture2D(tDiffuse, 0.5 + o*(1.0-ca)).b;
        }
        col /= 10.0;
        float a = atan(c.y, c.x);
        col += uColor * pow(h(vec2(floor(a*70.0), 0.0)), 10.0) * smoothstep(0.1, 0.7, r) * amt * 2.0;
      } else {
        col = vec3(texture2D(tDiffuse, 0.5 + c*(1.0+ca)).r, texture2D(tDiffuse, vUv).g, texture2D(tDiffuse, 0.5 + c*(1.0-ca)).b);
      }
      // OutputPass wrote display-encoded sRGB. Grade in linear light, then encode again.
      col = anantDisplayGrade(srgbToLinear(clamp(col, 0.0, 1.0)), uContrast, uSat, uShadows, uHighlights);
      col = mix(col, uColor * 1.4 + 0.5, uFlash * (1.0 - comfort));
      col = linearToSrgb(col);
      float vig = uVignette * (1.0 - comfort);
      col *= 1.0 - smoothstep(0.35, 0.95, r) * (vig + amt * 0.4);
      col += (h(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 91.0) - 0.5) * 0.004 * (1.0 - comfort);
      float bar = uBars * 0.11 * (1.0 - comfort);
      if (vUv.y < bar || vUv.y > 1.0 - bar) col = vec3(0.0);
      gl_FragColor = vec4(col, 1.0);
    }`,
};

/** Screen-space light scattering (god rays) from a sun position, applied in HDR. */
export const GodRayShader = {
  uniforms: { tDiffuse: { value: null }, uSun: { value: new THREE.Vector2(0.5, 0.5) }, uStrength: { value: 0 }, uTint: { value: new THREE.Color('#ffb070') } },
  vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }`,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse; uniform vec2 uSun; uniform float uStrength; uniform vec3 uTint; varying vec2 vUv;
    void main(){
      vec4 base = texture2D(tDiffuse, vUv);
      if (uStrength <= 0.001) { gl_FragColor = base; return; }
      vec2 d = (uSun - vUv) / 64.0;
      vec2 uv = vUv; float w = 1.0; vec3 acc = vec3(0.0);
      for (int i = 0; i < 64; i++) {
        uv += d;
        vec3 s = texture2D(tDiffuse, uv).rgb;
        float lum = dot(s, vec3(0.2126,0.7152,0.0722));
        acc += s * smoothstep(1.05, 3.4, lum) * w;
        w *= 0.962;
      }
      gl_FragColor = vec4(base.rgb + acc/64.0 * uStrength * uTint * 1.8, base.a);
    }`,
};
