// Internet reachability: times a request to an address you choose.
import { httpStatus } from './failures.ts'
import type { Integration } from './types.ts'

/** Outbound refusals: nothing was contacted, so nothing was learned about the internet. */
const REFUSED = new Set([
  'invalid_url',
  'denied_scheme',
  'credentials_in_url',
  'denied_port',
  'denied_address',
  'denied_host',
  'not_approved',
  'invalid_request',
])

export const internet: Integration = {
  type: 'internet',
  name: 'Internet check',
  intervalSec: 30,
  description:
    "Checks that the internet is reachable by timing a request to an address you choose, for example your ISP's home page or https://1.1.1.1. Nothing is contacted until you enter one and approve it.",
  fields: [{ key: 'url', label: 'Address to time', type: 'url', required: true, placeholder: 'https://1.1.1.1' }],
  provides: [
    { key: 'internet.up', label: 'Internet' },
    { key: 'internet.latency', label: 'Latency', unit: 'ms' },
  ],
  async poll(c, ctx) {
    const started = performance.now()
    const reached = () => [
      { key: 'internet.up', label: 'Internet', value: 1 },
      { key: 'internet.latency', label: 'Latency', value: Math.round(performance.now() - started), unit: 'ms' },
    ]
    try {
      await ctx.getText(String(c.url), { method: 'HEAD', timeoutMs: 5000 })
      return reached()
    } catch (err) {
      // Any answer at all, even "not found", means the far end was reached.
      if (httpStatus(err) !== undefined) return reached()
      // The address is not approved or not allowed: that is a setting to fix, not the internet being down.
      if (REFUSED.has(String((err as { code?: unknown })?.code))) throw err
      return [
        { key: 'internet.up', label: 'Internet', value: 0 },
        { key: 'internet.latency', label: 'Latency', value: null, unit: 'ms' },
      ]
    }
  },
}
