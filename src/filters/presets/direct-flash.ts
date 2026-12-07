import type { FilterPreset } from '../types'

const preset: FilterPreset = {
  id: 'direct-flash',
  name: '直閃',
  description: '像開了手機閃光燈，臉亮、偏冷白',
  order: 10,
  defaultStrength: 60,
  params: {
    exposure: 0.35,
    faceLight: 0.9,
    skinSmooth: 0.45,
    contrast: 0.15,
    saturation: -0.08,
    warmth: -0.25,
    vignette: 0.15,
  },
}

export default preset
