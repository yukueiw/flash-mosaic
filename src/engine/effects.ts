// Every effect the engine can apply. A preset sets some of these; the rest stay
// at their neutral value. Values are roughly -1..1 or 0..1 as noted.

export interface EffectParams {
  /** Brighten the whole photo, shadows more than highlights. 0..1 */
  exposure: number
  /** Extra lift for the darkest areas only. 0..1 */
  shadowLift: number
  /** Flash light on detected faces (whole photo, weaker, if no face found). 0..1 */
  faceLight: number
  /** Soften small blemishes on faces while keeping edges. 0..1 */
  skinSmooth: number
  /** Soft glow around bright areas, like a cheap compact camera. 0..1 */
  glow: number
  /** -1 cooler (blue) .. 1 warmer (orange) */
  warmth: number
  /** -1 magenta .. 1 green */
  tint: number
  /** -1 flat .. 1 punchy */
  contrast: number
  /** -1 grey .. 1 vivid */
  saturation: number
  /** Darken around the people so they pop, like a real flash falloff. 0..1 */
  bgDarken: number
  /** Dark corners. 0..1 */
  vignette: number
  /** Film grain. 0..1 */
  grain: number
}

export const NEUTRAL: EffectParams = {
  exposure: 0,
  shadowLift: 0,
  faceLight: 0,
  skinSmooth: 0,
  glow: 0,
  warmth: 0,
  tint: 0,
  contrast: 0,
  saturation: 0,
  bgDarken: 0,
  vignette: 0,
  grain: 0,
}

export const EFFECT_KEYS = Object.keys(NEUTRAL) as (keyof EffectParams)[]
