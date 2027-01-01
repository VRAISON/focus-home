// The YAML layout file kept beside the database. It is rewritten after every change and read back
// when someone edits it by hand, so layouts can be kept in version control or edited in a text editor.
import fs from 'node:fs'
import YAML from 'yaml'
import { normalizeProfile, slug } from '../shared/defaults.ts'
import type { Store } from './db/index.ts'

export interface LayoutFile {
  /** Every layout as YAML text. */
  toYaml(): string
  /** Every layout as a plain object, for the JSON export. */
  toDocument(): { version: 1; default: string | undefined; profiles: unknown[] }
  /** Writes the file (does nothing when the file is switched off). */
  write(): void
  /** Loads layouts from YAML text into the database. Returns how many were read. Throws on unusable text. */
  load(text: string, replace: boolean): number
  /** Reads the file if it differs from what was last written. Returns true when layouts changed. */
  readIfChanged(): boolean
  /** Starts looking for hand edits every few seconds. */
  watch(): void
  stop(): void
}

interface Options {
  store: Store
  /** Path of the file. Undefined switches it off. */
  file?: string
  warn(err: unknown, message: string): void
  /** Called after layouts were loaded from the file. */
  onLoaded(): void
}

export function createLayoutFile({ store, file, warn, onLoaded }: Options): LayoutFile {
  let last = ''
  let timer: NodeJS.Timeout | null = null
  const toDocument = () => ({
    version: 1 as const,
    default: store.defaultProfileId(),
    profiles: store.allProfiles().map(clean),
  })
  const toYaml = () => YAML.stringify(toDocument(), { lineWidth: 120 })

  const load = (text: string, replace: boolean): number => {
    const doc = YAML.parse(text)
    const list: any[] = Array.isArray(doc?.profiles) ? doc.profiles : doc?.apps || doc?.categories ? [doc] : []
    if (!list.length) throw new Error('No profiles found in this file.')
    const profiles = list.map((p, i) => normalizeProfile(p, p?.id ?? slug(p?.name ?? '') ?? `profile-${i}`))
    if (replace)
      for (const p of store.listProfiles()) if (!profiles.some((n) => n.id === p.id)) store.deleteProfile(p.id)
    for (const p of profiles) store.saveProfile(p)
    if (doc?.default && profiles.some((p) => p.id === doc.default))
      store.setMeta('default_profile', String(doc.default))
    return profiles.length
  }

  const self: LayoutFile = {
    toYaml,
    toDocument,
    load,
    write() {
      if (!file) return
      try {
        last = toYaml()
        fs.writeFileSync(`${file}.tmp`, last)
        fs.renameSync(`${file}.tmp`, file)
      } catch (err) {
        warn(err, 'could not write the YAML file')
      }
    },
    readIfChanged() {
      if (!file || !fs.existsSync(file)) return false
      const text = fs.readFileSync(file, 'utf8')
      if (text === last) return false
      try {
        load(text, true)
        last = text
        onLoaded()
        return true
      } catch (err) {
        warn(err, 'the YAML file could not be read; keeping the stored configuration')
        last = text
        return false
      }
    },
    watch() {
      if (!file || timer) return
      timer = setInterval(() => self.readIfChanged(), 5000)
      timer.unref?.()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    },
  }
  return self
}

/** Drops empty values so the YAML file stays short and readable. */
function clean<T>(v: T): T {
  if (Array.isArray(v)) return v.map(clean) as any
  if (v && typeof v === 'object')
    return Object.fromEntries(
      Object.entries(v)
        .filter(([, x]) => x !== undefined && x !== null && !(Array.isArray(x) && !x.length))
        .map(([k, x]) => [k, clean(x)]),
    ) as any
  return v
}
