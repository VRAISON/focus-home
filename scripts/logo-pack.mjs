// The optional brand logo pack: where it lives, which build modes exist, and which logos a mode includes.
// Used by the web build (scripts/vite-logo-pack.mjs), the public export and the inventory scripts.
// No dependencies, so it also runs in a source tree without node_modules.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

/** Folder with the pack, relative to the repository root. It is absent in an export made without logos. */
export const PACK_DIR = 'assets/logo-pack'
export const MODES = ['full', 'cleared', 'none']
/**
 * What a build includes when FOCUS_LOGO_PACK is not set: only logos whose review status is "cleared".
 * Logos that an upstream project flags (brand rules, a restrictive licence, a removal) stay out
 * unless the person building asks for them with FOCUS_LOGO_PACK=full.
 */
export const DEFAULT_MODE = 'cleared'

export function parseMode(value) {
  const mode = (value ?? '').trim().toLowerCase() || DEFAULT_MODE
  if (!MODES.includes(mode)) {
    throw new Error(`FOCUS_LOGO_PACK must be one of ${MODES.join(', ')} (got "${value}")`)
  }
  return mode
}

/** The pack's manifest, or null when this source tree has no logo pack. */
export function readPack(root = process.cwd()) {
  const file = path.join(root, PACK_DIR, 'pack.json')
  if (!fs.existsSync(file)) return null
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

/** True when a logo with this review status is part of the given mode. */
export function inMode(status, mode) {
  if (mode === 'full') return true
  if (mode === 'cleared') return status === 'cleared'
  return false
}

/**
 * The logos a build in this mode ships. A logo is only listed when its file is present, so a tree
 * exported with fewer logos than the mode asks for simply builds with what it has.
 */
export function resolveLogoPack({ root = process.cwd(), mode } = {}) {
  const requested = parseMode(mode ?? process.env.FOCUS_LOGO_PACK)
  const pack = readPack(root)
  const icons = []
  const left = { restricted: 0, unresolved: 0, missing: 0 }
  if (pack && requested !== 'none') {
    for (const icon of pack.icons) {
      if (!inMode(icon.status, requested)) {
        if (icon.status in left) left[icon.status]++
        continue
      }
      const abs = path.join(root, PACK_DIR, icon.file)
      if (!fs.existsSync(abs)) {
        left.missing++
        continue
      }
      icons.push({ ...icon, abs })
    }
  }
  return { requested, mode: icons.length ? requested : 'none', present: !!pack, icons, left }
}

/**
 * Lays generated text out the way the project's formatter would, so the format check stays quiet and
 * "--check" compares like with like. Without the formatter (an exported tree before `npm ci`) the text
 * is returned as it is.
 */
export function formatted(root, file, text) {
  const biome = path.join(root, 'node_modules/@biomejs/biome/bin/biome')
  if (!fs.existsSync(biome)) return text
  try {
    const out = execFileSync(process.execPath, [biome, 'format', `--stdin-file-path=${file}`], {
      cwd: root,
      input: text,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'ignore'],
    }).toString('utf8')
    return out.trim() ? out : text
  } catch {
    return text
  }
}

/** Writes generated files, or with `check` only reports the ones that are out of date. Returns that count. */
export function writeGenerated(root, files, { check = false } = {}) {
  let stale = 0
  for (const [file, raw] of files) {
    const text = formatted(root, file, raw)
    if (fs.existsSync(file) && fs.readFileSync(file, 'utf8') === text) continue
    if (check) {
      stale++
      console.error(`out of date: ${path.relative(root, file)}`)
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, text)
    }
  }
  return stale
}
