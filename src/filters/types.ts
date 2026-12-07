import type { EffectParams } from '../engine/effects'

export interface FilterPreset {
  /** Stable id, also the file name. kebab-case. */
  id: string
  /** Name shown to users (繁中). Never a real person's name or another brand. */
  name: string
  /** One short line shown under the name. */
  description: string
  /** Order in the picker; lower comes first. */
  order: number
  /** Starting strength, 0..100. */
  defaultStrength: number
  /** The look at 100% strength. Unset effects stay neutral. */
  params: Partial<EffectParams>
}
