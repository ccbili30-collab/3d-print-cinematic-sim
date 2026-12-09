import * as THREE from 'three';

export type MaterialMode = 'pla' | 'silk' | 'resin' | 'jade';
export type GrowthMode = 'layer' | 'wave';

/**
 * Shared uniforms for every printed mesh (and its shadow / DOF depth pass),
 * so the print frontier is perfectly consistent across color, shadow and blur.
 */
export interface PrintUniforms {
  uPrintHeight: { value: number };
  uLayerH: { value: number };
  uInfill: { value: number }; // 0 gyroid, 1 grid, 2 honeycomb
  uMaterialMode: { value: number }; // 0 pla, 1 silk, 2 resin, 3 jade
  uXray: { value: number }; // 0..1 smooth shell x-ray
  uGrowthMode: { value: number }; // 0 layer (Z-slice), 1 wave (non-planar radial wave)
  uModelHeight: { value: number }; // model height in world units
  uTime: { value: number }; // elapsed seconds
  uSnow: { value: number }; // 0..1 winter snow dusting on upward surfaces
}

export function makePrintUniforms(): PrintUniforms {
  return {
    uPrintHeight: { value: 0 },
    uLayerH: { value: 0.009 },
    uInfill: { value: 0 },
    uMaterialMode: { value: 0 },
    uXray: { value: 0 },
    uGrowthMode: { value: 0 },
    uModelHeight: { value: 2.0 },
    uTime: { value: 0 },
    uSnow: { value: 0 },
  };
}

const GROWTH_GLSL = /* glsl */ `
float evalGrowthDist(vec3 p) {
  if (uGrowthMode < 0.5) {
    return p.y - uPrintHeight;
  } else {
    float r = length(p.xz);
    return (p.y + r * 0.42) - uPrintHeight * 1.48;
  }
}
`;

const INFILL_GLSL = /* glsl */ `
float lineAA(float d, float w) {
  float f = fwidth(d) + 1e-5;
  return 1.0 - smoothstep(w - f, w + f, d);
}

// 4x4 Bayer ordered dithering threshold in (0, 1), branchless and driver-safe.
float bayer4x4(vec2 p) {
  vec2 c = mod(floor(p), 4.0);
  vec2 c2 = mod(c, 2.0);
  vec2 c1 = floor(c * 0.5);
  float v0 = mod(c2.x * 3.0 + c2.y * 2.0, 4.0);
  float v1 = mod(c1.x * 3.0 + c1.y * 2.0, 4.0);
  return (v0 * 4.0 + v1 + 0.5) / 16.0;
}

// Hue rotation helper for dual-color iridescent silk PLA.
vec3 shiftHue(vec3 col, float angle) {
  const vec3 k = vec3(0.57735027);
  float ca = cos(angle);
  return col * ca + cross(k, col) * sin(angle) + k * dot(k, col) * (1.0 - ca);
}

// Prefiltered infill evaluation: smoothly blends toward average density (~0.45)
// when screen-space derivatives are large or at grazing angles to eliminate Moire shimmer.
float evalInfill(vec3 p, float style, float absRdY) {
  float fw = length(fwidth(p));
  float detailFade = 1.0 - smoothstep(0.016, 0.068, fw);
  detailFade *= smoothstep(0.06, 0.28, absRdY);
  float raw;
  if (style < 0.5) {
    // Gyroid slice at the current print plane
    vec3 q = p * 27.0;
    float g = sin(q.x) * cos(q.y) + sin(q.y) * cos(q.z) + sin(q.z) * cos(q.x);
    raw = lineAA(abs(g), 0.42);
  } else if (style < 1.5) {
    // Rectilinear 45deg grid
    vec2 r = mat2(0.7071, -0.7071, 0.7071, 0.7071) * p.xz * 7.0;
    vec2 d = abs(fract(r) - 0.5);
    raw = max(lineAA(d.x, 0.07), lineAA(d.y, 0.07));
  } else {
    // Honeycomb
    vec2 q = p.xz * 9.0;
    vec2 s = vec2(1.0, 1.7320508);
    vec2 a = mod(q, s) - s * 0.5;
    vec2 b = mod(q - s * 0.5, s) - s * 0.5;
    vec2 gv = dot(a, a) < dot(b, b) ? a : b;
    float d = max(abs(gv.x), dot(abs(gv), normalize(s)));
    raw = lineAA(0.5 - d, 0.07);
  }
  return mix(0.45, raw, detailFade);
}
`;

type Finish = 'matte' | 'silk' | 'dark';

function classifyFinish(name: string): Finish {
  const n = name.toLowerCase();
  if (/(gold|silver|steel|metal|neon|trim|titan)/.test(n)) return 'silk';
  if (/(window|glass|shade|shadow|louvre|vault)/.test(n)) return 'dark';
  return 'matte';
}

/**
 * Converts any loaded material into a believable 3D-printed material that
 * grows layer-by-layer or as a non-planar radial wave, shows anti-aliased
 * layer lines under raking light, supports 4 material modes (PLA, Silk, Resin, Jade),
 * and supports X-Ray dissection to reveal internal Gyroid infill.
 */
export function createFilamentMaterial(src: THREE.Material, u: PrintUniforms): THREE.MeshStandardMaterial {
  const anySrc = src as THREE.MeshStandardMaterial;
  const color = anySrc.color ? anySrc.color.clone() : new THREE.Color(0xdddddd);
  const finish = classifyFinish(src.name || '');

  // Real filament is more saturated than the reference-style model colors
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  hsl.s = Math.min(1, hsl.s * 1.0);
  if (finish === 'dark') hsl.l *= 0.75;
  color.setHSL(hsl.h, hsl.s, hsl.l);

  // Real extruded infill walls are plain geometry: they must never get the "cap" treatment
  const noCap = /^infill/i.test(src.name || '');

  const mat = new THREE.MeshStandardMaterial({
    color,
    map: anySrc.map ?? null,
    vertexColors: !!anySrc.vertexColors,
    roughness: finish === 'silk' ? 0.3 : finish === 'dark' ? 0.42 : 0.46,
    metalness: finish === 'silk' ? 0.3 : 0.0,
    side: THREE.DoubleSide,
    envMapIntensity: finish === 'silk' ? 0.6 : 0.2,
  });
  mat.name = src.name;
  mat.customProgramCacheKey = () => `filament-v5-${noCap ? 1 : 0}`;

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPrintHeight = u.uPrintHeight;
    shader.uniforms.uLayerH = u.uLayerH;
    shader.uniforms.uInfill = u.uInfill;
    shader.uniforms.uMaterialMode = u.uMaterialMode;
    shader.uniforms.uXray = u.uXray;
    shader.uniforms.uGrowthMode = u.uGrowthMode;
    shader.uniforms.uModelHeight = u.uModelHeight;
    shader.uniforms.uTime = u.uTime;
    shader.uniforms.uSnow = u.uSnow;

    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPW;\nvarying vec3 vWN;')
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
vPW = (modelMatrix * vec4(transformed, 1.0)).xyz;
vWN = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uPrintHeight;
uniform float uLayerH;
uniform float uInfill;
uniform float uMaterialMode;
uniform float uXray;
uniform float uGrowthMode;
uniform float uModelHeight;
uniform float uTime;
uniform float uSnow;
varying vec3 vPW;
varying vec3 vWN;
${GROWTH_GLSL}
${INFILL_GLSL}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        `#include <clipping_planes_fragment>
float growDist = evalGrowthDist(vPW);
if (growDist > 0.0) discard;
float frontier = smoothstep(-0.025, 0.0, growDist);
vec3 capP = vPW;
vec3 capRd = normalize(vPW - cameraPosition);
float capAbsRdY = abs(capRd.y);
bool isCap = ${
  noCap
    ? 'false'
    : '(!gl_FrontFacing && uPrintHeight < uModelHeight - 0.015 && cameraPosition.y > uPrintHeight + 0.005 && capRd.y < -0.08 && (uPrintHeight - vPW.y) < uModelHeight * 0.45)'
};
if (isCap && uGrowthMode < 0.5) {
  // Looking into the open top in layer mode: clamped projection onto print plane
  float tProj = clamp((uPrintHeight - cameraPosition.y) / capRd.y, 0.0, 6.0);
  capP = cameraPosition + capRd * tProj;
}
${
  noCap
    ? ''
    : `if (uXray > 0.01) {
  vec3 xViewW = normalize(cameraPosition - vPW);
  vec3 xNormW = normalize(vWN);
  if (!gl_FrontFacing) xNormW = -xNormW;
  float xRim = pow(1.0 - clamp(abs(dot(xNormW, xViewW)), 0.0, 1.0), 1.85);
  float keepProb = isCap
    ? mix(1.0, 0.0, uXray)
    : mix(1.0, clamp(0.05 + xRim * 0.93, 0.0, 1.0), uXray);
  if (bayer4x4(gl_FragCoord.xy) > keepProb) discard;
}`
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  // Material mode albedo alchemy (0 pla, 1 silk, 2 resin, 3 jade)
  vec3 viewW = normalize(cameraPosition - vPW);
  vec3 normW = normalize(vWN);
  if (!gl_FrontFacing) normW = -normW;
  float viewAlign = clamp(abs(dot(normW, viewW)), 0.0, 1.0);

  if (uMaterialMode > 0.5 && uMaterialMode < 1.5) {
    // Mode 1: Dual-color iridescent Silk PLA
    vec3 shifted = clamp(shiftHue(diffuseColor.rgb, 0.85), 0.0, 1.0);
    // Boost slight saturation on grazing silk tint
    float shiftAmt = smoothstep(0.18, 0.88, 1.0 - viewAlign);
    diffuseColor.rgb = mix(diffuseColor.rgb, shifted * 1.08 + vec3(0.03, 0.01, 0.04), shiftAmt * 0.65);
  } else if (uMaterialMode >= 1.5 && uMaterialMode < 2.5) {
    // Mode 2: Translucent amber/tinted SLA Resin
    vec3 amberTint = vec3(0.86, 0.42, 0.09);
    diffuseColor.rgb = mix(diffuseColor.rgb, amberTint, 0.52) * 0.92;
  } else if (uMaterialMode >= 2.5) {
    // Mode 3: Translucent Celadon/Porcelain Jade
    float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
    vec3 jadeCol = mix(vec3(0.30, 0.52, 0.43), vec3(0.76, 0.89, 0.79), clamp(lum * 1.15, 0.0, 1.0));
    diffuseColor.rgb = mix(diffuseColor.rgb, jadeCol, 0.82);
  }

  if (isCap) {
    float wallD = uGrowthMode < 0.5 ? length(capP - vPW) : abs(growDist);
    float perim = 1.0 - smoothstep(0.016, 0.024, wallD);
    float inf = evalInfill(capP, uInfill, uGrowthMode < 0.5 ? capAbsRdY : 0.6);
    float capDepthFade = 1.0 - smoothstep(uModelHeight * 0.30, uModelHeight * 0.45, max(0.0, uPrintHeight - vPW.y));
    float capShade = mix(0.26, 1.0, max(inf, perim));
    diffuseColor.rgb *= mix(1.0, capShade, capDepthFade);
  }
  if (uSnow > 0.005 && !isCap) {
    float drift = 0.14 * sin(vPW.x * 5.2 + vPW.z * 3.7) * cos(vPW.z * 6.1 - vPW.x * 2.3);
    float upMask = smoothstep(0.46, 0.84, normW.y + drift);
    float roofBoost = smoothstep(0.05, 0.55, vPW.y);
    float snowCov = clamp(upMask * mix(0.52, 0.82, roofBoost) * uSnow, 0.0, 0.82);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.96, 0.98, 1.0), snowCov);
  }
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
if (isCap) {
  roughnessFactor = 0.72;
} else if (uMaterialMode > 0.5 && uMaterialMode < 1.5) {
  roughnessFactor = 0.24;
} else if (uMaterialMode >= 1.5 && uMaterialMode < 2.5) {
  roughnessFactor = 0.14;
} else if (uMaterialMode >= 2.5) {
  roughnessFactor = 0.22;
}
// Freshly extruded molten bead is momentarily glossier
roughnessFactor = mix(roughnessFactor, 0.18, frontier * 0.65);`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
if (isCap) {
  metalnessFactor *= 0.4;
} else if (uMaterialMode > 0.5 && uMaterialMode < 1.5) {
  metalnessFactor = 0.35;
} else if (uMaterialMode >= 1.5 && uMaterialMode < 2.5) {
  metalnessFactor = 0.02;
} else if (uMaterialMode >= 2.5) {
  metalnessFactor = 0.0;
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
{
  vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  if (isCap && uGrowthMode < 0.5) {
    normal = upV;
  } else if (!isCap) {
    // FDM layer lines: tightened AA footprint so mid/far surfaces never Moire-shimmer
    float lp = vPW.y / max(uLayerH, 1e-4);
    float aa = 1.0 - smoothstep(0.06, 0.22, fwidth(lp));
    float side = 1.0 - abs(dot(normal, upV));
    float ridgeStrength = 0.28;
    if (uMaterialMode >= 1.5 && uMaterialMode < 2.5) ridgeStrength = 0.06; // fine SLA layers
    else if (uMaterialMode >= 2.5) ridgeStrength = 0.05; // smooth ceramic jade
    normal = normalize(normal + upV * sin(fract(lp) * 6.2831853) * ridgeStrength * aa * side);
  }
}`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
{
  vec3 viewDirE = normalize(vViewPosition);
  float ndotvE = clamp(dot(normalize(normal), viewDirE), 0.0, 1.0);
  float fresnelE = pow(1.0 - ndotvE, 2.4);

  // Subtle freshly extruded frontier (warm molten filament sheen + perimeter trace)
  if (frontier > 0.001) {
    float ang = atan(vPW.z, vPW.x);
    float trace = 0.5 + 0.5 * sin(ang * 3.0 + uTime * 7.0);
    trace = trace * trace;
    vec3 warmFrontier = mix(diffuseColor.rgb * 0.45 + vec3(0.42, 0.22, 0.08), vec3(1.0, 0.64, 0.28), 0.35 + 0.45 * trace);
    totalEmissiveRadiance += warmFrontier * frontier * (0.16 + 0.26 * trace);
  }

  // X-Ray Dissection Mode
  if (uXray > 0.01) {
    ${
      noCap
        ? `// Internal Gyroid infill shines like an architectural jewel
    vec3 jewelGlow = mix(diffuseColor.rgb, vec3(1.0, 0.66, 0.28), 0.55) * (0.30 + 0.24 * fresnelE);
    totalEmissiveRadiance += jewelGlow * uXray;`
        : `// Frosted-glass cool silhouette rim on outer shell
    totalEmissiveRadiance += vec3(0.55, 0.72, 0.88) * fresnelE * uXray * 0.42;`
    }
  }
}`
      )
      .replace(
        '#include <lights_fragment_end>',
        `#include <lights_fragment_end>
{
  vec3 V = geometryViewDir;
  vec3 N = geometryNormal;
  vec3 upV = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);
  float NdotV = clamp(dot(N, V), 0.0, 1.0);
  float fresnel = pow(1.0 - NdotV, 3.0);

  #if NUM_SPOT_LIGHTS > 0
    vec3 L = normalize(spotLights[0].position - geometryPosition);
    vec3 keyCol = clamp(spotLights[0].color * 0.004, vec3(0.0), vec3(1.8));
  #else
    vec3 L = normalize((viewMatrix * vec4(0.6, 0.7, 0.5, 0.0)).xyz);
    vec3 keyCol = vec3(1.0, 0.82, 0.62);
  #endif

  float NdotL = dot(N, L);
  float wrap = clamp((NdotL + 0.55) / 1.55, 0.0, 1.0);
  float backScatter = pow(clamp(dot(V, -L + N * 0.45), 0.0, 1.0), 3.0);

  // Vertical anisotropic sheen perpendicular to horizontal FDM layer ridges
  vec3 H = normalize(L + V);
  vec3 T = normalize(cross(N, upV) + vec3(1e-4, 0.0, 0.0));
  vec3 B = cross(N, T);
  float TdotH = dot(T, H);
  float BdotH = dot(B, H);
  float sideMask = 1.0 - abs(dot(N, upV));
  float aniso = exp(-(TdotH * TdotH * 28.0 + BdotH * BdotH * 5.5)) * sideMask * max(NdotL, 0.0);

  if (uMaterialMode < 0.5) {
    // Mode 0: Realistic Bambu PLA — warm Fake SSS + rim translucency + subtle layer anisotropy
    vec3 sssTint = mix(diffuseColor.rgb, vec3(1.0, 0.68, 0.36), 0.35);
    float sssBoost = ${noCap ? '1.35' : '1.0'};
    reflectedLight.directDiffuse += sssTint * keyCol * (wrap * 0.08 + backScatter * (0.14 + 0.20 * fresnel)) * sssBoost;
    if (!isCap) {
      reflectedLight.directSpecular += keyCol * aniso * 0.11;
    }
  } else if (uMaterialMode < 1.5) {
    // Mode 1: Dual-color Silk PLA — crisp vertical anisotropic silk sheen
    vec3 silkSpecTint = mix(vec3(1.0), diffuseColor.rgb * 1.25, 0.45);
    if (!isCap) {
      reflectedLight.directSpecular += keyCol * silkSpecTint * aniso * 0.28;
    }
    reflectedLight.indirectSpecular += silkSpecTint * fresnel * 0.12;
  } else if (uMaterialMode < 2.5) {
    // Mode 2: Translucent Amber/Tinted SLA Resin — strong warm SSS + bright Fresnel rim
    vec3 resinGlow = mix(diffuseColor.rgb, vec3(1.0, 0.50, 0.12), 0.65);
    float resinWrap = clamp((NdotL + 0.75) / 1.75, 0.0, 1.0);
    reflectedLight.directDiffuse += resinGlow * keyCol * (resinWrap * 0.22 + backScatter * 0.52);
    reflectedLight.indirectSpecular += vec3(1.0, 0.80, 0.52) * fresnel * 0.42;
  } else {
    // Mode 3: Translucent Celadon/Porcelain Jade — creamy soft SSS + silky ceramic rim
    float jadeWrap = clamp((NdotL + 0.85) / 1.85, 0.0, 1.0);
    vec3 jadeInner = mix(vec3(0.45, 0.76, 0.60), vec3(0.86, 0.94, 0.82), jadeWrap);
    reflectedLight.directDiffuse += jadeInner * keyCol * (jadeWrap * 0.18 + backScatter * 0.34);
    reflectedLight.indirectSpecular += vec3(0.86, 0.96, 0.90) * pow(1.0 - NdotV, 2.5) * 0.30;
  }
}`
      );
  };
  return mat;
}

/** Patches a depth material so shadows / DOF depth also ignore the not-yet-printed part. */
export function patchDepthMaterial(mat: THREE.Material, u: PrintUniforms): THREE.Material {
  mat.side = THREE.DoubleSide;
  mat.customProgramCacheKey = () => 'filament-depth-v3';
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uPrintHeight = u.uPrintHeight;
    shader.uniforms.uGrowthMode = u.uGrowthMode;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vPW;')
      .replace(
        '#include <project_vertex>',
        '#include <project_vertex>\nvPW = (modelMatrix * vec4(transformed, 1.0)).xyz;'
      );
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float uPrintHeight;
uniform float uGrowthMode;
varying vec3 vPW;
${GROWTH_GLSL}`
      )
      .replace(
        '#include <clipping_planes_fragment>',
        '#include <clipping_planes_fragment>\nif (evalGrowthDist(vPW) > 0.0) discard;'
      );
  };
  return mat;
}

export function createShadowDepthMaterial(u: PrintUniforms): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  patchDepthMaterial(m, u);
  return m;
}
