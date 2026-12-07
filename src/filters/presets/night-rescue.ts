import type { FilterPreset } from '../types'

const preset: FilterPreset = {
  id: 'night-rescue',
  name: '夜拍救援',
  description: '太暗、逆光的照片用這個',
  order: 40,
  defaultStrength: 70,
  params: {
    exposure: 0.7,
    shadowLift: 0.8,
    faceLight: 1,
    skinSmooth: 0.5,
    contrast: 0.05,
  },
}

export default preset
