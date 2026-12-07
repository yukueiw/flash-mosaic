import { NEUTRAL, type EffectParams } from '../engine/effects'
import type { FilterPreset } from './types'

// Every file in ./presets is a filter. Drop in a new file and it shows up.
const modules = import.meta.glob<{ default: FilterPreset }>('./presets/*.ts', { eager: true })

export const FILTERS: FilterPreset[] = Object.values(modules)
  .map((m) => m.default)
  .sort((a, b) => a.order - b.order)

export function resolveParams(preset: FilterPreset): EffectParams {
  return { ...NEUTRAL, ...preset.params }
}

export type { FilterPreset }
