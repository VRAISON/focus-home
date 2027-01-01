import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { PACK_DIR, parseMode, readPack, resolveLogoPack } from '../scripts/logo-pack.mjs'
import { ICON_IDS } from '../shared/icon-ids.generated.ts'
import { IconGlyph } from '../src/icons/AppIcon.tsx'
import { hasLogo, loadCatalog, logoColor, logoCount, logoPackMode } from '../src/icons/logos.ts'

const pack = readPack()

describe.skipIf(!pack)('logo pack', () => {
  it('lists every logo file with a matching checksum and a review status', () => {
    for (const icon of pack!.icons) {
      const buf = fs.readFileSync(path.join(PACK_DIR, icon.file))
      expect(crypto.createHash('sha256').update(buf).digest('hex'), icon.id).toBe(icon.sha256)
      expect(['cleared', 'restricted', 'unresolved']).toContain(icon.status)
      if (icon.status !== 'cleared') expect(icon.reasons.length, icon.id).toBeGreaterThan(0)
    }
    expect(pack!.counts.cleared + pack!.counts.restricted + pack!.counts.unresolved).toBe(pack!.counts.total)
    // An exported tree may hold part of the pack; the server's list of names stays complete.
    const ids = pack!.icons.map((i) => i.id)
    if ((pack as { partial?: string }).partial) expect(ICON_IDS).toEqual(expect.arrayContaining(ids))
    else expect(ICON_IDS).toEqual(ids)
  })

  it('includes everything, only cleared logos, or nothing, depending on the mode', () => {
    expect(resolveLogoPack({ mode: 'full' }).icons).toHaveLength(pack!.counts.total)
    const cleared = resolveLogoPack({ mode: 'cleared' })
    expect(cleared.icons).toHaveLength(pack!.counts.cleared)
    expect(cleared.icons.every((i) => i.status === 'cleared')).toBe(true)
    expect(cleared.left.restricted + cleared.left.unresolved).toBe(pack!.counts.total - pack!.counts.cleared)
    const none = resolveLogoPack({ mode: 'none' })
    expect(none.icons).toHaveLength(0)
    expect(none.mode).toBe('none')
  })
})

describe('logo pack switch', () => {
  it('defaults to cleared and refuses unknown values', () => {
    expect(parseMode(undefined)).toBe('cleared')
    expect(parseMode('')).toBe('cleared')
    expect(parseMode(' FULL ')).toBe('full')
    expect(() => parseMode('everything')).toThrow(/FOCUS_LOGO_PACK/)
  })

  it('builds without logos when the source tree has no pack', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-assets-nopack-'))
    try {
      const r = resolveLogoPack({ root: empty, mode: 'full' })
      expect(r).toMatchObject({ present: false, mode: 'none', icons: [] })
    } finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('icons in this build', () => {
  const glyph = (icon: string, name = 'Plex Media') =>
    renderToStaticMarkup(createElement(IconGlyph, { icon, name, size: 20 }))

  it('knows exactly the logos the build mode allows', async () => {
    const expected = resolveLogoPack({ mode: process.env.FOCUS_LOGO_PACK }).icons
    expect(logoCount).toBe(expected.length)
    expect(logoPackMode).toBe(expected.length ? parseMode(process.env.FOCUS_LOGO_PACK) : 'none')
    const catalog = await loadCatalog()
    expect(catalog.map((c) => c.id)).toEqual(expected.map((i) => i.id))
    for (const i of expected) expect(logoColor(i.id)).toBe(i.color)
  })

  it('shows initials, never a broken image, for a logo that is not in the build', () => {
    for (const missing of ['di:not-a-real-logo', 'si:not-a-real-logo']) {
      expect(hasLogo(missing)).toBe(false)
      const html = glyph(missing)
      expect(html).not.toContain('<img')
      expect(html).not.toContain('icon-mask')
      expect(html).toContain('>PM<')
    }
    const left = pack?.icons.find((i) => !hasLogo(i.id))
    if (left) expect(glyph(left.id)).toContain('>PM<')
  })

  it('shows the logo when it is in the build, and line icons always', () => {
    const di = pack?.icons.find((i) => i.id.startsWith('di:') && hasLogo(i.id))
    if (di) expect(glyph(di.id)).toContain(`src="/icons/${di.file}"`)
    const si = pack?.icons.find((i) => i.id.startsWith('si:') && hasLogo(i.id))
    if (si) expect(glyph(si.id)).toContain(`/icons/${si.file}`)
    expect(glyph('lucide:server')).toContain('<svg')
    expect(glyph('')).toContain('>PM<')
  })
})
