// What Settings, Diagnostics says about the key for saved secrets: red only when something saved is lost.
import { describe, expect, it } from 'vitest'
import { secretsKeyLine } from '../src/components/health/text.ts'

const none = { total: 0, enabled: 0, byType: {}, withStoredSecrets: 0 }

describe('the key for saved secrets', () => {
  it('is not a problem on a new installation where nothing has been saved', () => {
    const line = secretsKeyLine({ secretsKey: false, integrationState: none })
    expect(line).toEqual({
      state: 'not-made',
      text: 'Not made yet (it is made the first time you save a key)',
      problem: false,
    })
    expect(
      secretsKeyLine({ secretsKey: false, secrets: { key: false, stored: 0, unreadable: 0 }, integrationState: null })
        .problem,
    ).toBe(false)
  })

  it('is present and fine when everything saved can be read', () => {
    expect(
      secretsKeyLine({ secretsKey: true, secrets: { key: true, stored: 3, unreadable: 0 }, integrationState: none }),
    ).toEqual({
      state: 'present',
      text: 'Present',
      problem: false,
    })
  })

  it('is a problem, with what to do, when saved secrets have no key', () => {
    const line = secretsKeyLine({
      secretsKey: false,
      secrets: { key: false, stored: 2, unreadable: 0 },
      integrationState: none,
    })
    expect(line.state).toBe('missing')
    expect(line.problem).toBe(true)
    expect(line.text).toBe(
      'Missing: 2 saved keys cannot be read. Put the key file back from a copy of the data folder, or enter those keys again in Settings, Monitoring.',
    )
    // An older server says only how many integrations hold a secret.
    expect(secretsKeyLine({ secretsKey: false, integrationState: { ...none, withStoredSecrets: 1 } }).text).toMatch(
      /^Missing: 1 saved key cannot be read\. .* enter that key again/,
    )
  })

  it('is a problem when the key that is there does not open what was saved', () => {
    const line = secretsKeyLine({
      secretsKey: true,
      secrets: { key: true, stored: 2, unreadable: 2 },
      integrationState: none,
    })
    expect(line.state).toBe('wrong')
    expect(line.problem).toBe(true)
    expect(line.text).toMatch(/^Does not match: 2 saved keys cannot be read\./)
  })
})
