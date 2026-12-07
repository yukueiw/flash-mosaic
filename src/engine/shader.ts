export const MAX_FACES = 16

export const VERTEX = /* glsl */ `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`

// One pass that applies every effect in a fixed order. Each effect is a no-op
// at its neutral value, so presets only pay for the look they ask for.
export const FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vUv;

uniform sampler2D uImage;
uniform vec2 uSize;          // image size in px
uniform vec4 uFaces[${MAX_FACES}]; // center.xy, radius.xy in uv
uniform int uFaceCount;
uniform float uStrength;     // 0..1 mix with the original

uniform float uExposure;
uniform float uShadowLift;
uniform float uFaceLight;
uniform float uSkinSmooth;
uniform float uGlow;
uniform float uWarmth;
uniform float uTint;
uniform float uContrast;
uniform float uSaturation;
uniform float uBgDarken;
uniform float uVignette;
uniform float uGrain;

float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

// Soft ellipse: 1 inside, fading to 0 outside.
float ellipseMask(vec2 uv, vec4 f, float inner, float outer, vec2 shift) {
  vec2 d = (uv - (f.xy + shift)) / f.zw;
  return 1.0 - smoothstep(inner, outer, length(d));
}

float faceMask(vec2 uv) {
  float m = 0.0;
  for (int i = 0; i < ${MAX_FACES}; i++) {
    if (i >= uFaceCount) break;
    m = max(m, ellipseMask(uv, uFaces[i], 0.55, 1.0, vec2(0.0)));
  }
  return m;
}

// Head + upper body, used to keep people bright when the background is darkened.
float personMask(vec2 uv) {
  float m = 0.0;
  for (int i = 0; i < ${MAX_FACES}; i++) {
    if (i >= uFaceCount) break;
    vec4 f = uFaces[i];
    vec4 body = vec4(f.xy, f.z * 2.6, f.w * 3.2);
    m = max(m, ellipseMask(uv, body, 0.8, 1.6, vec2(0.0, f.w * 1.6)));
  }
  return m;
}

// Edge-preserving blur for skin: neighbours that look different count less.
vec3 smoothSkin(vec2 uv, vec3 c) {
  float r = max(1.5, min(uSize.x, uSize.y) * 0.004);
  vec2 px = r / uSize;
  vec3 sum = c;
  float wsum = 1.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5236;
    for (int k = 1; k <= 2; k++) {
      vec2 o = vec2(cos(a), sin(a)) * px * float(k);
      vec3 s = texture2D(uImage, uv + o).rgb;
      vec3 d = s - c;
      float w = exp(-dot(d, d) * 60.0);
      sum += s * w;
      wsum += w;
    }
  }
  return sum / wsum;
}

vec3 glowAt(vec2 uv) {
  float r = min(uSize.x, uSize.y) * 0.015;
  vec2 px = r / uSize;
  vec3 sum = vec3(0.0);
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 0.5236;
    vec3 s = texture2D(uImage, uv + vec2(cos(a), sin(a)) * px).rgb;
    sum += s * smoothstep(0.55, 0.95, luma(s));
  }
  return sum / 12.0;
}

// Screen-style brighten: lifts darks a lot, highlights barely, so faces do not blow out.
vec3 brighten(vec3 c, float amount) {
  return 1.0 - pow(1.0 - clamp(c, 0.0, 1.0), vec3(1.0 + amount));
}

float hash(vec2 p) {
  return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
  vec2 uv = vec2(vUv.x, 1.0 - vUv.y);
  vec3 orig = texture2D(uImage, uv).rgb;
  vec3 c = orig;

  bool hasFaces = uFaceCount > 0;
  float face = hasFaces ? faceMask(uv) : 0.0;

  if (uSkinSmooth > 0.0 && hasFaces && face > 0.01) {
    c = mix(c, smoothSkin(uv, c), face * uSkinSmooth);
  }

  c = brighten(c, uExposure * 1.5);
  // No face found: still give the whole photo some of the flash.
  float lightAmt = hasFaces ? face : 0.35;
  c = brighten(c, uFaceLight * lightAmt * 1.4);
  c += uShadowLift * 0.25 * (1.0 - smoothstep(0.0, 0.45, luma(c))) * (1.0 - c);

  if (uGlow > 0.0) c = 1.0 - (1.0 - c) * (1.0 - glowAt(uv) * uGlow);

  c.r += uWarmth * 0.06;
  c.b -= uWarmth * 0.06;
  c.g += uTint * 0.04;

  c = (c - 0.5) * (1.0 + uContrast * 0.6) + 0.5;
  c = mix(vec3(luma(c)), c, 1.0 + uSaturation);

  if (uBgDarken > 0.0 && hasFaces) {
    c *= 1.0 - uBgDarken * 0.5 * (1.0 - personMask(uv));
  }

  vec2 v = (uv - 0.5) * vec2(uSize.x / max(uSize.x, uSize.y), uSize.y / max(uSize.x, uSize.y));
  c *= 1.0 - uVignette * 0.6 * smoothstep(0.25, 0.75, length(v));

  if (uGrain > 0.0) {
    c += (hash(uv * uSize) - 0.5) * uGrain * 0.12;
  }

  gl_FragColor = vec4(clamp(mix(orig, c, uStrength), 0.0, 1.0), 1.0);
}
`
