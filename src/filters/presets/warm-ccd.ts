import type { FilterPreset } from '../types'

const preset: FilterPreset = {
  id: 'warm-ccd',
  name: '暖光 CCD',
  description: '舊數位相機的暖色閃光和柔光',
  order: 20,
  defaultStrength: 60,
  params: {
    exposure: 0.3,
    faceLight: 0.7,
    skinSmooth: 0.4,
    glow: 0.35,
    warmth: 0.45,
    contrast: 0.1,
    saturation: 0.05,
    vignette: 0.2,
    grain: 0.25,
  },
}

export default preset
