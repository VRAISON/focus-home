// The parts of assistant access that live in the database: layout revisions kept by the database
// itself, credentials stored as a verifier only, and clean-up when a layout is deleted.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Catalog } from '../server/assistant/catalog.ts'
import { AssistantStore, RateLimiter } from '../server/assistant/store.ts'
import { Store } from '../server/db/store.ts'
import { CREDENTIAL_PATTERN } from '../shared/assistant-api.ts'
import { emptyProfile } from '../shared/defaults.ts'

const dirs: string[] = []
function open(now = () => Date.parse('2027-01-01T00:00:00Z')) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'focus-assistant-store-'))
  dirs.push(dir)
  const store = new Store(dir)
  const assistant = new AssistantStore(store, now)
  return { dir, store, assistant, catalog: new Catalog(store, assistant) }
}
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('layout revisions', () => {
  it('go up whenever a layout is created or really changed, and never otherwise', () => {
    const { store, catalog } = open()
    store.saveProfile(emptyProfile('one', 'One'))
    store.saveProfile(emptyProfile('two', 'Two'))
    const one = catalog.revisionOf('one') as number
    const two = catalog.revisionOf('two') as number
    expect(two).toBeGreaterThan(one)
    // Saving the same content again is not a change.
    store.saveProfile(store.getProfile('one')!)
    expect(catalog.revisionOf('one')).toBe(one)
    // A change is, and the new number has never been used by any layout.
    store.saveProfile({ ...store.getProfile('one')!, name: 'Uno' })
    const changed = catalog.revisionOf('one') as number
    expect(changed).toBeGreaterThan(two)
    expect(catalog.revisionOf('two')).toBe(two)
    // A layout deleted and made again under the same id does not get an old number back.
    store.deleteProfile('one')
    store.saveProfile(emptyProfile('one', 'One'))
    expect(catalog.revisionOf('one')).toBeGreaterThan(changed)
    store.close()
  })
})

describe('credentials', () => {
  it('are shown once, kept as a verifier, and checked again on every use', () => {
    let at = Date.parse('2027-01-01T00:00:00Z')
    const { store, assistant } = open(() => at)
    store.saveProfile(emptyProfile('home', 'Home'))
    const { credential, secret } = assistant.create({
      name: 'Laptop',
      scopes: ['status'],
      layouts: ['home'],
      expiresInDays: 30,
    })
    expect(secret).toMatch(CREDENTIAL_PATTERN)
    expect(JSON.stringify(credential)).not.toContain(secret)
    expect(JSON.stringify(assistant.list())).not.toContain('fha_')
    const raw = JSON.stringify(store.db.prepare('SELECT * FROM assistant_credentials').all())
    expect(raw).not.toContain(secret)
    expect(raw).not.toContain(secret.slice(4))

    expect(assistant.verify(secret)).toMatchObject({ ok: true })
    for (const wrong of ['', 'fha_', `${secret}x`, secret.slice(0, -1), secret.toUpperCase(), `fha_${'A'.repeat(43)}`])
      expect(assistant.verify(wrong)).toEqual({ ok: false, code: 'unauthorized' })

    // Rotating gives a new secret and the old one stops working at once.
    const rotated = assistant.rotate(credential.id)!
    expect(rotated.secret).not.toBe(secret)
    expect(assistant.verify(secret)).toEqual({ ok: false, code: 'unauthorized' })
    expect(assistant.verify(rotated.secret)).toMatchObject({ ok: true })

    at += 31 * 86_400_000
    expect(assistant.verify(rotated.secret)).toEqual({ ok: false, code: 'expired' })
    assistant.revoke(credential.id)
    expect(assistant.verify(rotated.secret)).toEqual({ ok: false, code: 'revoked' })
    store.close()
  })

  it('lose a layout from their grant when that layout is deleted, so a later layout with the same id is not exposed', () => {
    const { store, assistant } = open()
    store.saveProfile(emptyProfile('home', 'Home'))
    store.saveProfile(emptyProfile('guest', 'Guest'))
    const { credential } = assistant.create({ name: 'Laptop', scopes: ['status'], layouts: ['home', 'guest'] })
    expect(assistant.get(credential.id)!.layouts.sort()).toEqual(['guest', 'home'])
    store.deleteProfile('guest')
    expect(assistant.get(credential.id)!.layouts).toEqual(['home'])
    store.saveProfile(emptyProfile('guest', 'Something private'))
    expect(assistant.get(credential.id)!.layouts).toEqual(['home'])
    store.close()
  })

  it('public IDs are stable for one installation and different on another', () => {
    const a = open()
    const b = open()
    const id = a.assistant.publicId('app', 'home', 'file-share')
    expect(id).toMatch(/^app_[A-Za-z0-9_-]{22}$/)
    expect(a.assistant.publicId('app', 'home', 'file-share')).toBe(id)
    expect(new AssistantStore(a.store, Date.now).publicId('app', 'home', 'file-share')).toBe(id)
    expect(b.assistant.publicId('app', 'home', 'file-share')).not.toBe(id)
    expect(id).not.toContain('file')
    // A cursor sealed by one installation means nothing to another, or as another kind.
    const cursor = a.assistant.sealCursor({ k: 'changes', a: 7 })
    expect(a.assistant.openCursor(cursor, 'changes')).toMatchObject({ a: 7 })
    expect(a.assistant.openCursor(cursor, 'apps')).toBeNull()
    expect(b.assistant.openCursor(cursor, 'changes')).toBeNull()
    // Change one character in the middle: the last characters of this encoding carry spare bits, so
    // changing those can leave the bytes as they were.
    const mid = Math.floor(cursor.length / 2)
    const swapped = cursor[mid] === 'A' ? 'B' : 'A'
    expect(a.assistant.openCursor(cursor.slice(0, mid) + swapped + cursor.slice(mid + 1), 'changes')).toBeNull()
    a.store.close()
    b.store.close()
  })
})

describe('the request limit', () => {
  it('allows a fixed number a minute for each key and says how long to wait', () => {
    let at = 0
    const limiter = new RateLimiter(3, () => at)
    expect([limiter.take('a'), limiter.take('a'), limiter.take('a')]).toEqual([0, 0, 0])
    expect(limiter.take('a')).toBeGreaterThan(0)
    expect(limiter.take('b')).toBe(0)
    at += 61_000
    expect(limiter.take('a')).toBe(0)
  })
})
