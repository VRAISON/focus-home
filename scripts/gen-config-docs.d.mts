export interface EnvVarDoc {
  name: string
  default: string
  about: string
  secret?: boolean
  private?: boolean
}
export const DOC: string
export const BEGIN: string
export const END: string
export function renderTable(vars: readonly EnvVarDoc[]): string
export function withTable(page: string, table: string): string
export function loadEnvVars(): Promise<readonly EnvVarDoc[]>
/** Returns true when docs/CONFIGURATION.md is up to date. With `write`, brings it up to date first. */
export function run(options: { write: boolean }): Promise<boolean>
