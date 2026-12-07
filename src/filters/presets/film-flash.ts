import type { FilterPreset } from '../types'

const preset: FilterPreset = {
  id: 'film-flash',
  name: '底片閃光',
  description: '低飽和、帶顆粒的底片感',
  order: 30,
  defaultStrength: 60,
  params: {
    exposure: 0.2,
    faceLight: 0.7,
    skinSmooth: 0.3,
    contrast: 0.2,
    saturation: -0.15,
    warmth: 0.15,
    tint: 0.1,
    vignette: 0.3,
    grain: 0.5,
  },
}

export default preset
