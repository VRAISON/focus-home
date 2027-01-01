// Generic JSON endpoint: pick values out of any JSON document by path.
import type { Integration } from './types.ts'

/** Reads "a.b[0].c" out of an object. */
export function pick(obj: any, path: string): any {
  return path
    .split(/[.[\]]+/)
    .filter(Boolean)
    .reduce((o, k) => (o == null ? undefined : o[k]), obj)
}

export const httpJson: Integration = {
  type: 'http-json',
  name: 'JSON endpoint',
  intervalSec: 30,
  description: 'Reads numbers from any address that returns JSON, for services without an integration of their own.',
  fields: [
    {
      key: 'url',
      label: 'Address',
      type: 'url',
      required: true,
      placeholder: 'http://server.home.example:8080/api/stats',
    },
    {
      key: 'authorization',
      label: 'Authorization header (optional)',
      type: 'secret',
      help: 'For example "Bearer abc123".',
    },
    {
      key: 'mappings',
      label: 'Metrics',
      type: 'text',
      required: true,
      help: 'One per line: key | label | unit | max | path.in.json',
      placeholder: 'cpu | CPU | % | 100 | system.cpu_percent',
    },
  ],
  provides: [],
  async poll(c, ctx) {
    const doc = await ctx.getJson<any>(String(c.url), {
      headers: c.authorization ? { Authorization: String(c.authorization) } : {},
    })
    return String(c.mappings ?? '')
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))
      .map((l) => {
        const p = l.split('|').map((s) => s.trim())
        if (p.length < 5) throw new Error(`Each line needs five parts separated by "|": ${l}`)
        const v = pick(doc, p[4])
        return {
          key: p[0],
          label: p[1],
          unit: p[2] || undefined,
          max: p[3] ? Number(p[3]) : undefined,
          value: typeof v === 'number' || typeof v === 'string' ? v : v == null ? null : String(v),
        }
      })
  },
}
