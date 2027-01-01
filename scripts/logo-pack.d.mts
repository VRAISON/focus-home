export const PACK_DIR: string
export const MODES: readonly ['full', 'cleared', 'none']
export const DEFAULT_MODE: 'full' | 'cleared' | 'none'
export type LogoStatus = 'cleared' | 'restricted' | 'unresolved'
export interface PackIcon {
  id: string
  file: string
  title: string
  color: string
  status: LogoStatus
  reasons: string[]
  collection: string
  sha256: string
}
export interface Pack {
  schema: number
  counts: { total: number; cleared: number; restricted: number; unresolved: number }
  icons: PackIcon[]
}
export function parseMode(value?: string | null): 'full' | 'cleared' | 'none'
export function readPack(root?: string): Pack | null
export function inMode(status: string, mode: string): boolean
export function resolveLogoPack(options?: { root?: string; mode?: string }): {
  requested: 'full' | 'cleared' | 'none'
  mode: 'full' | 'cleared' | 'none'
  present: boolean
  icons: (PackIcon & { abs: string })[]
  left: { restricted: number; unresolved: number; missing: number }
}
