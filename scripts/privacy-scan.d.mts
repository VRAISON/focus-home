export interface Finding {
  path: string
  line: number
  kind: string
  /** First characters of a checksum of the matched text. The text itself is never kept. */
  fp: string
  note: string | null
  hint: string
  /** Set on an allowed match in a built file: the source file whose rule covers the value. */
  inherited?: string
}
export interface ScanResult {
  root: string
  stats: {
    tracked: number
    untracked: number
    built: number
    image: number
    layers: number
    private: number
    terms: number | null
  }
  termsFile: string | null
  findings: Finding[]
  allowed: Finding[]
  imageOnly: boolean
  /** Matches in base-image files and installed packages: counted by kind, not failures. */
  base: { files: number; matches: number; byKind: Record<string, number> }
  unusedRules: string[]
}
export function sourcePathInImage(path: string): string
export function globToRegExp(glob: string): RegExp
export function loadPublicIgnore(root: string): (path: string) => boolean
export function gitFiles(root: string): { tracked: string[]; untracked: string[] }
export function runScan(options: {
  root?: string
  plain?: boolean
  terms?: string
  allow?: string
  includePrivate?: boolean
  imageTars?: string[]
  imageOnly?: boolean
}): Promise<ScanResult>
export function reportMarkdown(result: ScanResult): string
