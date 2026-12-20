import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  hookGrade,
  insertDisplayGrade,
  looksLikeSoftwareRenderer,
  prepareEquirect,
  shouldUseScreenSpaceAO,
  tuneShadow,
  tuneStandardMaterial,
  ensureAoUv,
} from '../src/engine/renderRealism';
import { GradeShader } from '../src/engine/look';

describe('display grade', () => {
  it('grades built-in materials after tone mapping and leaves the render-target path alone', () => {
    const src = 'void main(){\n  #include <tonemapping_fragment>\n  #include <colorspace_fragment>\n}';
    const out = insertDisplayGrade(src);
    expect(out).toContain('anantDisplayGrade(');
    expect(out.indexOf('#include <tonemapping_fragment>')).toBeLessThan(out.indexOf('anantDisplayGrade(gl_FragColor'));
    expect(out.indexOf('anantDisplayGrade(gl_FragColor')).toBeLessThan(out.indexOf('#include <colorspace_fragment>'));
    expect(out).toContain('#ifdef TONE_MAPPING');
    expect(insertDisplayGrade(out)).toBe(out);
  });

  it('tone-maps a custom shader only when drawing to the screen or a headset', () => {
    const src = 'void main(){ gl_FragColor = vec4(vec3(1.0), 1.0); }';
    const out = insertDisplayGrade(src);
    expect(out).toContain('toneMapping(gl_FragColor.rgb)');
    expect(out).toContain('linearToOutputTexel(gl_FragColor)');
    expect(out).toContain('#ifdef TONE_MAPPING');
  });

  it('does not rewrite custom shader materials', () => {
    const m = new THREE.ShaderMaterial({ fragmentShader: 'void main(){ gl_FragColor = vec4(1.0); }' });
    const before = m.onBeforeCompile;
    hookGrade(m);
    expect(m.onBeforeCompile).toBe(before);
  });

  it('keeps lens effects out of the headset grade', () => {
    expect(GradeShader.fragmentShader).toContain('uComfort');
    expect(GradeShader.fragmentShader).toContain('(1.0 - comfort)');
    expect(GradeShader.uniforms.uComfort.value).toBe(0);
  });
});

describe('PBR maps', () => {
  it('does not treat an ARM occlusion map as metal on stone or plaster', () => {
    const arm = new THREE.Texture({} as HTMLImageElement);
    const m = new THREE.MeshStandardMaterial({ metalness: 0 });
    m.aoMap = arm;
    m.roughnessMap = arm;
    tuneStandardMaterial(m);
    expect(m.metalnessMap).toBeNull();
    expect(m.metalness).toBe(0);
  });

  it('marks untouched colour maps as sRGB and leaves data maps linear', () => {
    const m = new THREE.MeshStandardMaterial();
    m.map = new THREE.Texture({} as HTMLImageElement);
    m.normalMap = new THREE.Texture({} as HTMLImageElement);
    m.normalMap.colorSpace = THREE.SRGBColorSpace;
    const mapV = m.map.version;
    const nrmV = m.normalMap.version;
    tuneStandardMaterial(m);
    expect(m.map.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(m.map.version).toBeGreaterThan(mapV);
    expect(m.normalMap.colorSpace).toBe(THREE.NoColorSpace);
    expect(m.normalMap.version).toBeGreaterThan(nrmV);
    expect(m.envMapIntensity).toBe(1);
    expect(m.dithering).toBe(true);
  });

  it('smooths faceted shading so lighting reads as a continuous surface', () => {
    const m = new THREE.MeshStandardMaterial({ flatShading: true });
    tuneStandardMaterial(m);
    expect(m.flatShading).toBe(false);
  });

  it('gives aoMap a uv2 channel', () => {
    const g = new THREE.PlaneGeometry(1, 1);
    const m = new THREE.MeshStandardMaterial();
    m.aoMap = new THREE.Texture({} as HTMLImageElement);
    ensureAoUv(g, [m]);
    expect(g.getAttribute('uv2')).toBe(g.getAttribute('uv'));
    ensureAoUv(g, [m]);
    expect(g.getAttribute('uv2')).toBe(g.getAttribute('uv'));
  });
});

describe('lighting', () => {
  it('prepares an HDR environment as linear equirectangular radiance', () => {
    const tex = new THREE.DataTexture(new Float32Array(4), 1, 1);
    tex.colorSpace = THREE.SRGBColorSpace;
    prepareEquirect(tex);
    expect(tex.mapping).toBe(THREE.EquirectangularReflectionMapping);
    expect(tex.colorSpace).toBe(THREE.LinearSRGBColorSpace);
  });

  it('sets shadow bias only when a light has not chosen one', () => {
    const sun = new THREE.DirectionalLight();
    sun.castShadow = true;
    tuneShadow(sun);
    expect(sun.shadow.bias).toBeLessThan(0);
    expect(sun.shadow.normalBias).toBeGreaterThan(0);
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.04;
    tuneShadow(sun);
    expect(sun.shadow.bias).toBeCloseTo(-0.0004);
    expect(sun.shadow.normalBias).toBeCloseTo(0.04);
  });

  it('keeps screen-space AO off software renderers, the low tier, and automation', () => {
    expect(shouldUseScreenSpaceAO({ low: false, renderer: 'ANGLE (NVIDIA, Vulkan)', webdriver: false })).toBe(true);
    expect(shouldUseScreenSpaceAO({ low: true, renderer: 'ANGLE (NVIDIA, Vulkan)', webdriver: false })).toBe(false);
    expect(shouldUseScreenSpaceAO({ low: false, renderer: 'Google SwiftShader', webdriver: false })).toBe(false);
    expect(looksLikeSoftwareRenderer('llvmpipe')).toBe(true);
    expect(shouldUseScreenSpaceAO({ low: false, renderer: 'ANGLE (NVIDIA, Vulkan)', webdriver: true })).toBe(false);
  });
});

describe('portals', () => {
  it('samples the portal view in screen pixels, not in the smaller portal texture', async () => {
    const { PortalView } = await import('../src/engine/Portal');
    const view = new PortalView({ id: 'p', from: 'nexus', to: 'atom', position: [0, 1, 0], yaw: 0, linkedPortalId: 'q', createdAt: 0 }, 64, 32);
    view.resize(80, 40);
    view.setScreenSize(1600, 900);
    expect(view.discMat.uniforms.uRes.value.x).toBe(1600);
    expect(view.discMat.uniforms.uRes.value.y).toBe(900);
    expect(view.rt.width).toBe(80);
    view.dispose();
  });
});
