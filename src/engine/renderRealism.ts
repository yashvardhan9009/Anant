/**
 * Rendering realism shared by every realm.
 *
 * Flat screens grade a single image after tone mapping. A headset draws two
 * eyes straight to the XR framebuffer, so the same grade has to live in the
 * material shader (no vignette, grain, or chromatic aberration — those read
 * as a filter on the lens and make people sick). Screen-space bloom, god rays
 * and ambient occlusion stay on the flat-screen path: they are monoscopic.
 */
import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';

/** Shared with every material that opts into the per-eye grade. */
export const gradeUniforms = {
  uGradeContrast: { value: 1.08 },
  uGradeSat: { value: 1 },
  uGradeShadow: { value: new THREE.Color('#0a1020') },
  uGradeHi: { value: new THREE.Color('#fff2e0') },
};

export function applyGradeUniforms(look: { contrast: number; saturation: number; shadows: string; highlights: string }) {
  gradeUniforms.uGradeContrast.value = look.contrast;
  gradeUniforms.uGradeSat.value = look.saturation;
  gradeUniforms.uGradeShadow.value.set(look.shadows);
  gradeUniforms.uGradeHi.value.set(look.highlights);
}

export const GRADE_UNIFORM_DECL = /* glsl */ `
uniform float uGradeContrast;
uniform float uGradeSat;
uniform vec3 uGradeShadow;
uniform vec3 uGradeHi;
`;

/**
 * Display-referred grade in linear light, matched to the old sRGB pivots
 * (0.35 / 0.45 / 0.5) so realm grades keep their character.
 * 0.35 sRGB ≈ 0.10 linear, 0.45 ≈ 0.17, 0.5 ≈ 0.214.
 */
export const DISPLAY_GRADE_FN = /* glsl */ `
vec3 anantDisplayGrade(vec3 col, float contrast, float sat, vec3 sh, vec3 hi) {
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, sat);
  col = mix(col, col * sh * 6.0 + col, (1.0 - smoothstep(0.0, 0.10, l)) * 0.18);
  col = mix(col, col * hi, smoothstep(0.17, 1.0, l) * 0.35);
  col = (col - 0.214) * contrast + 0.214;
  return max(col, vec3(0.0));
}
`;

/** Insert the grade so it runs once, after tone mapping, on screen and in a headset. */
export function insertDisplayGrade(fragment: string): string {
  if (fragment.includes('anantDisplayGrade(')) return fragment;
  const mainAt = fragment.indexOf('void main');
  const block = GRADE_UNIFORM_DECL + DISPLAY_GRADE_FN;
  let src = mainAt >= 0 ? fragment.slice(0, mainAt) + block + '\n' + fragment.slice(mainAt) : block + '\n' + fragment;
  if (src.includes('#include <tonemapping_fragment>')) {
    return src.replace(
      '#include <tonemapping_fragment>',
      `#include <tonemapping_fragment>
#ifdef TONE_MAPPING
  gl_FragColor.rgb = anantDisplayGrade(gl_FragColor.rgb, uGradeContrast, uGradeSat, uGradeShadow, uGradeHi);
#endif`,
    );
  }
  return src.replace(
    /\}\s*$/,
    `
#ifdef TONE_MAPPING
  gl_FragColor.rgb = toneMapping(gl_FragColor.rgb);
  gl_FragColor.rgb = anantDisplayGrade(gl_FragColor.rgb, uGradeContrast, uGradeSat, uGradeShadow, uGradeHi);
  gl_FragColor = linearToOutputTexel(gl_FragColor); // anantDisplayGrade
#endif
}
`,
  );
}

type CompileHook = THREE.Material['onBeforeCompile'] & { __anantGrade?: boolean };

/** Per-eye colour grade. No-op on a render target, so the flat-screen pass is not applied twice. */
export function hookGrade(mat: THREE.Material) {
  // Custom ShaderMaterials (skies, orbitals, volumes) write their own colour.
  // Rewriting those programs has blown out the atom and the Milky Way.
  if ((mat as THREE.ShaderMaterial).isShaderMaterial) return;
  const current = mat.onBeforeCompile as CompileHook;
  if (current.__anantGrade) return;
  const prev = current;
  const prevKey = mat.customProgramCacheKey.bind(mat);
  const next: CompileHook = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    if (shader.fragmentShader.includes('anantDisplayGrade(')) return;
    shader.uniforms.uGradeContrast = gradeUniforms.uGradeContrast;
    shader.uniforms.uGradeSat = gradeUniforms.uGradeSat;
    shader.uniforms.uGradeShadow = gradeUniforms.uGradeShadow;
    shader.uniforms.uGradeHi = gradeUniforms.uGradeHi;
    shader.fragmentShader = insertDisplayGrade(shader.fragmentShader);
  };
  next.__anantGrade = true;
  mat.onBeforeCompile = next;
  mat.customProgramCacheKey = () => prevKey() + '|anant-grade';
  mat.needsUpdate = true;
}

/** Albedo is sRGB. Data maps are not. An ARM texture also carries metalness in blue. */
export function tuneStandardMaterial(m: THREE.MeshStandardMaterial) {
  const retune = (tex: THREE.Texture | null, space: THREE.ColorSpace) => {
    if (!tex || tex.colorSpace === space) return;
    tex.colorSpace = space;
    tex.needsUpdate = true;
  };
  retune(m.map, THREE.SRGBColorSpace);
  retune(m.emissiveMap, THREE.SRGBColorSpace);
  for (const tex of [m.normalMap, m.roughnessMap, m.metalnessMap, m.aoMap, m.bumpMap]) {
    retune(tex, THREE.NoColorSpace);
  }
  // Faceted shading is the loudest "this is a game mesh" tell. Smooth the lighting.
  if (m.flatShading) {
    m.flatShading = false;
    m.needsUpdate = true;
  }
  m.dithering = true;
  if (m.envMapIntensity === 0) m.envMapIntensity = 1;
  if (m.metalness >= 0.55 && m.envMapIntensity <= 1) m.envMapIntensity = 1.45;
  const phys = m as THREE.MeshPhysicalMaterial;
  if (phys.isMeshPhysicalMaterial) {
    if (phys.ior === 1.5 && phys.metalness < 0.2 && phys.transmission === 0) phys.ior = 1.45;
    if (phys.clearcoat > 0 && phys.clearcoatRoughness === 0) phys.clearcoatRoughness = 0.08;
  }
  for (const tex of [m.map, m.normalMap, m.roughnessMap, m.aoMap, m.emissiveMap]) {
    if (tex && tex.anisotropy < 16) {
      tex.anisotropy = 16;
      tex.needsUpdate = true;
    }
  }
}

/** aoMap is sampled from uv2. Scanned materials were setting the map without that channel. */
export function ensureAoUv(geom: THREE.BufferGeometry | undefined, mats: THREE.Material[]) {
  if (!geom || geom.getAttribute('uv2') || !geom.getAttribute('uv')) return;
  if (mats.some((m) => (m as THREE.MeshStandardMaterial).aoMap)) geom.setAttribute('uv2', geom.getAttribute('uv'));
}

export function tuneShadow(light: THREE.Light) {
  const l = light as THREE.DirectionalLight;
  if (!l.castShadow || !l.shadow) return;
  if (l.shadow.bias === 0) l.shadow.bias = -0.00012;
  if (l.shadow.normalBias === 0) l.shadow.normalBias = 0.02;
  if (l.shadow.radius < 2) l.shadow.radius = 3;
  l.shadow.blurSamples = Math.max(l.shadow.blurSamples ?? 8, 16);
}

/** HDR environment maps are linear radiance with an equirectangular layout. */
export function prepareEquirect(tex: THREE.Texture) {
  tex.mapping = THREE.EquirectangularReflectionMapping;
  if (tex.colorSpace !== THREE.LinearSRGBColorSpace) tex.colorSpace = THREE.LinearSRGBColorSpace;
  return tex;
}

export function tuneScene(root: THREE.Object3D) {
  root.traverse((o) => {
    const asLight = o as THREE.DirectionalLight;
    if (asLight.isDirectionalLight || (o as THREE.SpotLight).isSpotLight || (o as THREE.PointLight).isPointLight) tuneShadow(o as THREE.Light);
    const drawable = o as THREE.Mesh;
    const material = drawable.material as THREE.Material | THREE.Material[] | undefined;
    if (!material) return;
    const mats = Array.isArray(material) ? material : [material];
    if (drawable.isMesh) ensureAoUv(drawable.geometry, mats);
    for (const m of mats) {
      if ((m as THREE.MeshStandardMaterial).isMeshStandardMaterial) tuneStandardMaterial(m as THREE.MeshStandardMaterial);
      hookGrade(m);
    }
  });
}

export function looksLikeSoftwareRenderer(renderer: string) {
  return /swiftshader|llvmpipe|softpipe|software raster/i.test(renderer);
}

/** Screen-space AO is a second full-screen pass. Skip it on CPU renderers and the low tier. */
export function shouldUseScreenSpaceAO(opts: { low: boolean; renderer: string; webdriver: boolean }) {
  if (opts.low || opts.webdriver) return false;
  if (looksLikeSoftwareRenderer(opts.renderer)) return false;
  return true;
}

/** Contact occlusion. Half resolution: the occlusion is low frequency, the beauty pass stays full res. */
export function makeAmbientOcclusion(scene: THREE.Scene, camera: THREE.Camera) {
  const pass = new GTAOPass(scene, camera, 512, 512);
  // Volumes, portals, and glass are not solid occluders. The stock pass hides
  // only points and lines, so a transparent sphere writes a fake contact shadow.
  pass.overrideVisibility = () => {
    const cache = (pass as unknown as { _visibilityCache: Map<THREE.Object3D, boolean> })._visibilityCache;
    pass.scene.traverse((object) => {
      cache.set(object, object.visible);
      if ((object as THREE.Points).isPoints || (object as THREE.Line).isLine) object.visible = false;
      const mesh = object as THREE.Mesh;
      if (!mesh.isMesh || !mesh.material) return;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      if (mats.some((m) => m.transparent)) object.visible = false;
    });
  };
  pass.output = GTAOPass.OUTPUT.Default;
  pass.blendIntensity = 0.78;
  pass.updateGtaoMaterial({ radius: 0.42, thickness: 0.85, distanceFallOff: 0.55, samples: 24, scale: 1.15 });
  pass.updatePdMaterial({ samples: 16, lumaPhi: 8, depthPhi: 2, normalPhi: 3.5, radius: 8 });
  const setSize = pass.setSize.bind(pass);
  pass.setSize = (w: number, h: number) => setSize(Math.max(1, Math.floor(w / 2)), Math.max(1, Math.floor(h / 2)));
  return pass;
}

export function readRendererString(gl: WebGLRenderingContext | WebGL2RenderingContext) {
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const raw = ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) ?? '') : '';
  return raw || String(gl.getParameter(gl.RENDERER) ?? '');
}
