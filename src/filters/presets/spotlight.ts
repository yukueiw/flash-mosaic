import type { FilterPreset } from '../types'

const preset: FilterPreset = {
  id: 'spotlight',
  name: '聚光',
  description: '人亮、背景暗，像真的閃光燈打在人身上',
  order: 50,
  defaultStrength: 60,
  params: {
    exposure: 0.15,
    faceLight: 1,
    skinSmooth: 0.4,
    bgDarken: 0.6,
    contrast: 0.2,
    warmth: -0.15,
  },
}

export default preset
