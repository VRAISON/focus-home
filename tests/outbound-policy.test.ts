import { describe, expect, it } from 'vitest'
import { OutboundError, redactUrl } from '../server/outbound/errors.ts'
import { validateLaunchLink } from '../server/outbound/launch.ts'
import {
  allowListPermits,
  classifyAddress,
  createApproval,
  createPolicy,
  decideAddress,
  MemoryApprovalStore,
  parseAllowList,
  parseOutboundUrl,
} from '../server/outbound/policy.ts'

const code = (fn: () => unknown): string => {
  try {
    fn()
  } catch (err) {
    if (err instanceof OutboundError) return err.code
    throw err
  }
  return 'no error'
}

const lan = createApproval({
  scheme: 'https',
  host: 'nas.home.example',
  port: 8443,
  allowPrivate: true,
  approvedBy: 'owner',
})

describe('address parsing', () => {
  it('accepts plain http and https addresses and fills in the port', () => {
    expect(parseOutboundUrl('http://photos.home.example/path?x=1')).toMatchObject({
      scheme: 'http',
      host: 'photos.home.example',
      port: 80,
      destination: 'http://photos.home.example:80',
      isAddress: false,
    })
    expect(parseOutboundUrl('https://Photos.Home.Example.:8443/')).toMatchObject({
      host: 'photos.home.example',
      port: 8443,
    })
    expect(parseOutboundUrl('https://[2001:DB8::1]/')).toMatchObject({ host: '2001:db8::1', isAddress: true })
  })

  it.each([
    ['ftp://files.home.example/', 'denied_scheme'],
    ['file:///etc/passwd', 'denied_scheme'],
    ['javascript:alert(1)', 'denied_scheme'],
    ['gopher://192.0.2.1/', 'denied_scheme'],
    ['data:text/html,hello', 'denied_scheme'],
    ['https://owner:secret@photos.home.example/', 'credentials_in_url'],
    ['https://owner@photos.home.example/', 'credentials_in_url'],
    ['https://@photos.home.example/', 'credentials_in_url'],
    ['http://photos.home.example:0/', 'denied_port'],
    ['http://photos.home.example:70000/', 'invalid_url'],
    ['http://photos.home .example/', 'invalid_url'],
    ['http://photos.home.example/\npath', 'invalid_url'],
    ['http://photos.home.example\\@192.0.2.1/', 'invalid_url'],
    ['http:photos.home.example', 'invalid_url'],
    ['http:/photos.home.example', 'invalid_url'],
    ['//photos.home.example', 'invalid_url'],
    ['photos.home.example', 'invalid_url'],
    ['', 'invalid_url'],
    [`http://photos.home.example/${'a'.repeat(3000)}`, 'invalid_url'],
  ])('refuses %s', (input, expected) => {
    expect(code(() => parseOutboundUrl(input))).toBe(expected)
  })

  it.each([
    'http://2130706433/',
    'http://0x7f000001/',
    'http://0x7f.1/',
    'http://0x7f.0x0.0x0.0x1/',
    'http://017700000001/',
    'http://0177.0.0.1/',
    'http://127.1/',
    'http://127.0.1/',
    'http://10.0x0.0.5/',
    'http://192.168.050.10/',
    'http://127.0.0.1./',
    'http://%31%32%37.0.0.1/',
    'http://photos%2ehome.example/',
    'http://0xA9FEA9FE/',
    'http://2852039166:80/',
  ])('refuses the odd address spelling %s instead of interpreting it', (spelling) => {
    expect(code(() => parseOutboundUrl(spelling))).toBe('invalid_url')
    expect(code(() => createPolicy().checkUrl(spelling, 'icon'))).toBe('invalid_url')
  })

  it('accepts plain addresses, and reads IPv4 written inside IPv6 for what it is', () => {
    expect(parseOutboundUrl('http://192.168.50.10:8080/').host).toBe('192.168.50.10')
    expect(parseOutboundUrl('http://[::ffff:127.0.0.1]/').host).toBe('::ffff:7f00:1')
    expect(parseOutboundUrl('http://[64:FF9B::169.254.169.254]/').host).toBe('64:ff9b::a9fe:a9fe')
  })

  it('refuses addresses that different parsers read differently', () => {
    for (const tricky of [
      'http://photos.home.example\\@192.0.2.1/',
      'http://192.0.2.1\\@photos.home.example/',
      'http://photos.home.example:80\\@192.0.2.1/',
      'http://photos.home.example#@192.0.2.1/',
      'http://192.0.2.1@photos.home.example/',
      'http://photos.home.example:80@192.0.2.1/',
      'http://photos.home.example\tevil.test/',
      'http:\\\\photos.home.example/',
      'http://[::1]photos.home.example/',
    ]) {
      expect(['invalid_url', 'credentials_in_url']).toContain(code(() => parseOutboundUrl(tricky)))
    }
    // A fragment that merely looks like credentials is harmless once parsed one way only.
    expect(parseOutboundUrl('http://photos.home.example/#@192.0.2.1').host).toBe('photos.home.example')
  })
})

describe('address classes', () => {
  it.each([
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['::1', 'loopback'],
    ['169.254.10.20', 'link_local'],
    ['fe80::1', 'link_local'],
    ['fe80::1%eth0', 'link_local'],
    ['febf::1', 'link_local'],
    ['169.254.169.254', 'metadata'],
    ['169.254.170.2', 'metadata'],
    ['100.100.100.200', 'metadata'],
    ['192.0.0.192', 'metadata'],
    ['168.63.129.16', 'metadata'],
    ['fd00:ec2::254', 'metadata'],
    ['fe80::a9fe:a9fe', 'metadata'],
    ['0.0.0.0', 'unspecified'],
    ['0.1.2.3', 'unspecified'],
    ['::', 'unspecified'],
    ['224.0.0.251', 'multicast'],
    ['239.255.255.250', 'multicast'],
    ['ff02::fb', 'multicast'],
    ['255.255.255.255', 'broadcast'],
    ['10.1.2.3', 'private'],
    ['172.16.0.1', 'private'],
    ['172.31.255.255', 'private'],
    ['192.168.50.10', 'private'],
    ['fd12:3456:789a::1', 'unique_local'],
    ['fc00::1', 'unique_local'],
    ['100.64.0.1', 'cgnat'],
    ['100.127.255.255', 'cgnat'],
    ['192.0.2.10', 'reserved'],
    ['198.51.100.7', 'reserved'],
    ['203.0.113.9', 'reserved'],
    ['198.18.0.1', 'reserved'],
    ['240.0.0.1', 'reserved'],
    ['2001:db8::1', 'reserved'],
    ['2002:7f00:1::', 'reserved'],
    ['2001:0:4136:e378:8000:63bf:3fff:fdd2', 'reserved'],
    ['fec0::1', 'reserved'],
    ['::7f00:1', 'reserved'],
    ['64:ff9b:1::1', 'reserved'],
    ['64:ff9b:1::a9fe:a9fe', 'reserved'],
    ['169.254.170.23', 'metadata'],
    ['4000::1', 'reserved'],
    ['172.32.0.1', 'public'],
    ['8.8.8.8', 'public'],
    ['100.128.0.1', 'public'],
    ['2606:4700::1111', 'public'],
  ])('%s is %s', (address, expected) => {
    expect(classifyAddress(address).class).toBe(expected)
  })

  it('judges IPv4 written inside IPv6 by the IPv4 address', () => {
    expect(classifyAddress('::ffff:127.0.0.1')).toMatchObject({
      class: 'loopback',
      embedded: { kind: 'ipv4_mapped', address: '127.0.0.1' },
    })
    expect(classifyAddress('::ffff:169.254.169.254').class).toBe('metadata')
    expect(classifyAddress('::ffff:10.1.2.5').class).toBe('private')
    expect(classifyAddress('::ffff:0.0.0.0').class).toBe('unspecified')
    expect(classifyAddress('::ffff:8.8.8.8').class).toBe('public')
    expect(classifyAddress('64:ff9b::a9fe:a9fe')).toMatchObject({
      class: 'metadata',
      embedded: { kind: 'nat64', address: '169.254.169.254' },
    })
    expect(classifyAddress('64:ff9b::7f00:1').class).toBe('loopback')
    expect(classifyAddress('64:ff9b::c0a8:1').class).toBe('private')
    expect(classifyAddress('64:ff9b::808:808').class).toBe('public')
  })

  it('accepts only plain address text', () => {
    for (const bad of ['127.1', '0x7f.0.0.1', '2130706433', 'localhost', '1.2.3.4.5', '', '::g']) {
      expect(code(() => classifyAddress(bad))).toBe('invalid_url')
    }
  })

  it('allows private ranges only with an approval, and loopback only in development', () => {
    const dev = { ...lan, allowLoopback: true }
    expect(decideAddress('public', null, false)).toEqual({ ok: true })
    for (const kind of ['private', 'unique_local', 'cgnat'] as const) {
      expect(decideAddress(kind, null, false)).toMatchObject({ ok: false, code: 'not_approved' })
      expect(decideAddress(kind, { ...lan, allowPrivate: false }, false)).toMatchObject({
        ok: false,
        code: 'denied_address',
      })
      expect(decideAddress(kind, lan, false)).toEqual({ ok: true })
    }
    expect(decideAddress('loopback', lan, true)).toMatchObject({ ok: false })
    expect(decideAddress('loopback', dev, false)).toMatchObject({ ok: false })
    expect(decideAddress('loopback', dev, true)).toEqual({ ok: true })
    for (const kind of ['link_local', 'metadata', 'unspecified', 'multicast', 'broadcast', 'reserved'] as const) {
      expect(decideAddress(kind, dev, true)).toMatchObject({ ok: false, code: 'denied_address' })
    }
  })
})

describe('approvals', () => {
  it('normalises what the owner approved', () => {
    const a = createApproval({
      scheme: 'https',
      host: 'NAS.Home.Example.',
      allowPrivate: true,
      tlsPinSha256: `AB:${'cd'.repeat(31)}`,
      approvedBy: 'owner',
      approvedAt: '2027-01-01T00:00:00.000Z',
    })
    expect(a).toEqual({
      scheme: 'https',
      host: 'nas.home.example',
      port: 443,
      allowPrivate: true,
      tlsPinSha256: `ab${'cd'.repeat(31)}`,
      approvedAt: '2027-01-01T00:00:00.000Z',
      approvedBy: 'owner',
    })
    expect(createApproval({ scheme: 'http', host: '[FD12::1]', allowPrivate: true, approvedBy: 'owner' }).host).toBe(
      'fd12::1',
    )
  })

  it('refuses approvals that are not well formed', () => {
    const base = { host: 'nas.home.example', allowPrivate: true, approvedBy: 'owner' }
    expect(code(() => createApproval({ ...base, scheme: 'ftp' as any }))).toBe('denied_scheme')
    expect(code(() => createApproval({ ...base, scheme: 'http', port: 0 }))).toBe('denied_port')
    expect(code(() => createApproval({ ...base, scheme: 'http', port: 65536 }))).toBe('denied_port')
    expect(code(() => createApproval({ ...base, scheme: 'http', host: 'nas/evil' }))).toBe('invalid_url')
    expect(code(() => createApproval({ ...base, scheme: 'http', host: 'owner@nas' }))).toBe('credentials_in_url')
    expect(code(() => createApproval({ ...base, scheme: 'https', tlsPinSha256: 'abc' }))).toBe('invalid_request')
    expect(code(() => createApproval({ ...base, scheme: 'https', approvedBy: '' }))).toBe('invalid_request')
  })

  it('looks approvals up by scheme, host and port', () => {
    const store = new MemoryApprovalStore()
    store.approve({ scheme: 'https', host: 'nas.home.example', port: 8443, allowPrivate: true, approvedBy: 'owner' })
    expect(store.lookup('https', 'NAS.home.example.', 8443)?.allowPrivate).toBe(true)
    expect(store.lookup('http', 'nas.home.example', 8443)).toBeUndefined()
    expect(store.lookup('https', 'nas.home.example', 443)).toBeUndefined()
    expect(store.lookup('https', 'other.home.example', 8443)).toBeUndefined()
    expect(store.list()).toHaveLength(1)
    expect(store.revoke('https', 'nas.home.example', 8443)).toBe(true)
    expect(store.lookup('https', 'nas.home.example', 8443)).toBeUndefined()
  })
})

describe('policy decisions', () => {
  const policy = createPolicy()

  it('needs an approval for health checks and integrations', () => {
    for (const purpose of ['probe', 'integration'] as const) {
      expect(code(() => policy.checkUrl('https://status.example.org/', purpose))).toBe('not_approved')
      expect(policy.checkUrl('https://nas.home.example:8443/api', purpose, lan).approval).toBe(lan)
    }
    expect(policy.checkUrl('https://status.example.org/icon.png', 'icon').approval).toBeNull()
    expect(policy.checkUrl('https://weather.example.org/v1', 'weather').approval).toBeNull()
  })

  it('refuses an approval for a different scheme, host or port', () => {
    expect(code(() => policy.checkUrl('http://nas.home.example:8443/', 'probe', lan))).toBe('not_approved')
    expect(code(() => policy.checkUrl('https://nas.home.example/', 'probe', lan))).toBe('not_approved')
    expect(code(() => policy.checkUrl('https://nas2.home.example:8443/', 'probe', lan))).toBe('not_approved')
    expect(code(() => policy.checkUrl('https://nas.home.example.evil.test:8443/', 'probe', lan))).toBe('not_approved')
  })

  it('keeps unapproved requests to ports 80 and 443', () => {
    expect(code(() => policy.checkUrl('https://status.example.org:8443/icon.png', 'icon'))).toBe('not_approved')
    expect(code(() => policy.checkUrl('http://status.example.org:22/', 'icon'))).toBe('not_approved')
  })

  it.each([
    'http://127.0.0.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://localhost/',
    'http://app.localhost/',
    'http://169.254.169.254/latest/meta-data/',
    'http://[fd00:ec2::254]/',
    'http://[64:ff9b::a9fe:a9fe]/',
    'http://metadata.google.internal/',
    'http://169.254.1.1/',
    'http://[fe80::1]/',
    'http://0.0.0.0/',
    'http://[::]/',
    'http://224.0.0.1/',
    'http://[ff02::1]/',
    'http://255.255.255.255/',
    'http://192.0.2.1/',
    'http://[2002:c000:201::]/',
  ])('refuses %s even for an icon', (url) => {
    expect(code(() => policy.checkUrl(url, 'icon'))).toBe('denied_address')
  })

  it('refuses denied addresses even when the owner approved private access', () => {
    for (const host of ['127.0.0.1', '169.254.169.254', '[fd00:ec2::254]', '0.0.0.0', '[fe80::1]', 'localhost']) {
      const approval = createApproval({
        scheme: 'http',
        host,
        allowPrivate: true,
        allowLoopback: true,
        approvedBy: 'owner',
      })
      expect(code(() => policy.checkUrl(`http://${host}/`, 'probe', approval))).toBe('denied_address')
    }
  })

  it('reaches private addresses only for an approved destination', () => {
    expect(code(() => policy.checkUrl('http://192.168.50.10/', 'icon'))).toBe('not_approved')
    expect(code(() => policy.checkUrl('http://[fd12::5]/', 'icon'))).toBe('not_approved')
    expect(code(() => policy.checkUrl('http://100.64.0.9/', 'icon'))).toBe('not_approved')
    const byAddress = createApproval({ scheme: 'http', host: '192.168.50.10', allowPrivate: true, approvedBy: 'owner' })
    expect(policy.checkUrl('http://192.168.50.10/', 'probe', byAddress).isAddress).toBe(true)
    const publicOnly = { ...byAddress, allowPrivate: false }
    expect(code(() => policy.checkUrl('http://192.168.50.10/', 'probe', publicOnly))).toBe('denied_address')
  })

  it('judges every address a name resolved to', () => {
    const target = policy.checkUrl('https://nas.home.example:8443/', 'probe', lan)
    expect(policy.checkAddresses(target, ['192.168.50.10', 'fd12::5']).map((a) => a.class)).toEqual([
      'private',
      'unique_local',
    ])
    expect(code(() => policy.checkAddresses(target, ['192.168.50.10', '127.0.0.1']))).toBe('denied_address')
    expect(code(() => policy.checkAddresses(target, ['169.254.169.254']))).toBe('denied_address')
    expect(code(() => policy.checkAddresses(target, ['::ffff:169.254.169.254']))).toBe('denied_address')
    expect(code(() => policy.checkAddresses(target, []))).toBe('dns')
    const unapproved = policy.checkUrl('https://cdn.example.org/logo.png', 'icon')
    expect(policy.checkAddresses(unapproved, ['8.8.8.8'])).toHaveLength(1)
    expect(code(() => policy.checkAddresses(unapproved, ['8.8.8.8', '10.1.2.5']))).toBe('not_approved')
  })

  it('honours loopback approvals only in development mode', () => {
    const dev = createPolicy({ allowLoopback: true })
    const local = createApproval({
      scheme: 'http',
      host: '127.0.0.1',
      port: 18120,
      allowPrivate: false,
      allowLoopback: true,
      approvedBy: 'owner',
    })
    expect(dev.checkUrl('http://127.0.0.1:18120/', 'probe', local).port).toBe(18120)
    expect(code(() => policy.checkUrl('http://127.0.0.1:18120/', 'probe', local))).toBe('denied_address')
    expect(code(() => dev.checkUrl('http://127.0.0.1:18120/', 'probe', { ...local, allowLoopback: false }))).toBe(
      'denied_address',
    )
  })
})

describe('FOCUS_ALLOWED_HOSTS', () => {
  it('matches exact names, *.domain and ranges', () => {
    const list = parseAllowList('nas.home.example, *.lab.test, 192.168.50.0/24, fd12::/48, 10.0.')
    expect(allowListPermits(list, 'NAS.home.example')).toBe(true)
    expect(allowListPermits(list, 'a.b.lab.test')).toBe(true)
    expect(allowListPermits(list, 'lab.test')).toBe(true)
    expect(allowListPermits(list, 'evillab.test')).toBe(false)
    expect(allowListPermits(list, 'lab.test.evil.example')).toBe(false)
    expect(allowListPermits(list, '192.168.50.77')).toBe(true)
    expect(allowListPermits(list, '192.168.51.77')).toBe(false)
    expect(allowListPermits(list, 'fd12::9')).toBe(true)
    expect(allowListPermits(list, 'fd13::9')).toBe(false)
    expect(allowListPermits(list, '10.0.9.9')).toBe(true)
    expect(allowListPermits(list, '10.1.9.9')).toBe(false)
    expect(allowListPermits(list, 'other.home.example')).toBe(false)
    expect(allowListPermits(list, 'other.home.example', ['192.168.50.4'])).toBe(true)
    expect(allowListPermits(list, 'other.home.example', ['192.168.50.4', '192.168.60.4'])).toBe(false)
    expect(allowListPermits(parseAllowList(''), 'anything.example')).toBe(true)
    expect(allowListPermits(parseAllowList(undefined), 'anything.example')).toBe(true)
    expect(code(() => parseAllowList('10.1.0.0/99'))).toBe('invalid_request')
  })

  it('is a further restriction, never a way in', () => {
    const policy = createPolicy({ allowedHosts: ['*.home.example', '127.0.0.0/8', '169.254.0.0/16'] })
    // With a range in the list the answer for a name waits until its addresses are known.
    const cdn = policy.checkUrl('https://cdn.example.org/logo.png', 'icon')
    expect(code(() => policy.checkAddresses(cdn, ['8.8.8.8']))).toBe('denied_host')
    const namesOnly = createPolicy({ allowedHosts: '*.home.example' })
    expect(code(() => namesOnly.checkUrl('https://cdn.example.org/logo.png', 'icon'))).toBe('denied_host')
    expect(code(() => namesOnly.checkUrl('https://8.8.8.8/logo.png', 'icon'))).toBe('denied_host')
    expect(code(() => policy.checkUrl('http://127.0.0.1/', 'icon'))).toBe('denied_address')
    expect(code(() => policy.checkUrl('http://169.254.169.254/', 'icon'))).toBe('denied_address')
    expect(policy.checkUrl('https://nas.home.example:8443/', 'probe', lan).host).toBe('nas.home.example')
    const ranged = createPolicy({ allowedHosts: '192.168.50.0/24' })
    const target = ranged.checkUrl('https://nas.home.example:8443/', 'probe', lan)
    expect(ranged.checkAddresses(target, ['192.168.50.10'])).toHaveLength(1)
    expect(code(() => ranged.checkAddresses(target, ['192.168.60.10']))).toBe('denied_host')
  })
})

describe('error text', () => {
  it('shows only scheme, host and port', () => {
    expect(redactUrl('https://owner:hunter2@nas.home.example:8443/api/v2?token=abc123#frag')).toBe(
      'https://nas.home.example:8443',
    )
    expect(redactUrl('not an address with secret=abc123')).toBe('(address not shown)')
    try {
      parseOutboundUrl('https://owner:hunter2@nas.home.example:8443/api?token=abc123')
      throw new Error('should have been refused')
    } catch (err) {
      const text = `${(err as Error).message} ${JSON.stringify(err)}`
      expect(text).not.toContain('hunter2')
      expect(text).not.toContain('abc123')
      expect(text).not.toContain('owner:')
    }
  })
})

describe('launch links', () => {
  it('accepts http and https links exactly as written', () => {
    const link = 'https://Photos.home.example:8443/albums?sort=new#top'
    expect(validateLaunchLink(link)).toEqual({ ok: true, url: link, scheme: 'https', host: 'photos.home.example' })
    expect(validateLaunchLink('http://192.168.50.10:8080/')).toMatchObject({ ok: true, scheme: 'http' })
    expect(validateLaunchLink('http://localhost:3000/')).toMatchObject({ ok: true })
  })

  it.each([
    ['javascript:alert(1)', 'scheme'],
    ['JaVaScRiPt:alert(1)', 'scheme'],
    ['java\nscript:alert(1)', 'whitespace'],
    ['java\tscript:alert(1)', 'whitespace'],
    [' javascript:alert(1)', 'whitespace'],
    ['\u0001javascript:alert(1)', 'whitespace'],
    ['data:text/html,<script>alert(1)</script>', 'scheme'],
    ['file:///etc/passwd', 'scheme'],
    ['vbscript:msgbox(1)', 'scheme'],
    ['blob:https://photos.home.example/1234', 'scheme'],
    ['about:blank', 'scheme'],
    ['view-source:https://photos.home.example', 'scheme'],
    ['ssh://nas.home.example', 'scheme'],
    ['ftp://files.home.example', 'scheme'],
    ['photos.home.example', 'not_a_link'],
    ['//photos.home.example', 'not_a_link'],
    ['/relative/path', 'not_a_link'],
    ['https:photos.home.example', 'not_a_link'],
    ['https://', 'not_a_link'],
    ['https://photos.home.example\\@evil.test/', 'not_a_link'],
    ['https://owner:secret@photos.home.example/', 'credentials'],
    ['https://photos.home.example /', 'whitespace'],
    ['', 'empty'],
    [`https://photos.home.example/${'a'.repeat(3000)}`, 'too_long'],
  ])('refuses %j with a reason', (link, expected) => {
    const result = validateLaunchLink(link)
    expect(result).toMatchObject({ ok: false, code: expected })
    if (!result.ok) expect(result.reason.length).toBeGreaterThan(10)
  })

  it('refuses anything that is not text', () => {
    expect(validateLaunchLink(undefined)).toMatchObject({ ok: false, code: 'empty' })
    expect(validateLaunchLink(42)).toMatchObject({ ok: false, code: 'empty' })
  })

  it('allows an extra scheme only when the owner chose it, and never a dangerous one', () => {
    expect(validateLaunchLink('ssh://nas.home.example', { extraSchemes: ['ssh'] })).toMatchObject({ ok: true })
    expect(validateLaunchLink('javascript:alert(1)', { extraSchemes: ['javascript'] })).toMatchObject({
      ok: false,
      code: 'scheme',
    })
    expect(validateLaunchLink('data:text/html,x', { extraSchemes: ['data'] })).toMatchObject({ ok: false })
    expect(validateLaunchLink('file:///etc/passwd', { extraSchemes: ['file'] })).toMatchObject({ ok: false })
  })
})
