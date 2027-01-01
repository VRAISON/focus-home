// Prometheus: one instant query per metric you define. This is how a machine that already runs a
// metrics exporter (for its processor, memory, disks or graphics cards) is shown.
import { IntegrationFailure } from './failures.ts'
import type { Integration } from './types.ts'
import { baseUrl } from './types.ts'

export interface QueryLine {
  key: string
  label: string
  unit?: string
  max?: number
  expr: string
}

/** One metric per line: key | label | unit | max | expression. Unit and max may be empty. */
export function parseLines(text: string): QueryLine[] {
  return String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => {
      const p = l.split('|').map((s) => s.trim())
      if (p.length < 5) throw new Error(`Each line needs five parts separated by "|": ${l}`)
      return {
        key: p[0],
        label: p[1],
        unit: p[2] || undefined,
        max: p[3] ? Number(p[3]) : undefined,
        expr: p.slice(4).join('|'),
      }
    })
}

export const GPU_EXAMPLE = [
  'gpu.util | GPU | % | 100 | avg(DCGM_FI_DEV_GPU_UTIL)',
  'gpu.memory | GPU memory | % | 100 | 100 * sum(DCGM_FI_DEV_FB_USED) / (sum(DCGM_FI_DEV_FB_USED) + sum(DCGM_FI_DEV_FB_FREE))',
  'gpu.temp | GPU temperature | °C | 100 | max(DCGM_FI_DEV_GPU_TEMP)',
  'cpu | CPU | % | 100 | 100 * (1 - avg(rate(node_cpu_seconds_total{mode="idle"}[1m])))',
  'memory | Memory | % | 100 | 100 * (1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes)',
].join('\n')

export const prometheus: Integration = {
  type: 'prometheus',
  name: 'Prometheus',
  intervalSec: 15,
  description:
    'Any number you can ask Prometheus for. Use the keys gpu.util, gpu.memory, cpu, memory and storage to fill the matching overview tiles and the compute widget.',
  fields: [
    {
      key: 'url',
      label: 'Prometheus address',
      type: 'url',
      required: true,
      placeholder: 'http://metrics.home.example:9090',
    },
    { key: 'token', label: 'Bearer token (optional)', type: 'secret' },
    {
      key: 'queries',
      label: 'Metrics',
      type: 'text',
      required: true,
      help: 'One per line: key | label | unit | max | expression',
      placeholder: GPU_EXAMPLE,
    },
  ],
  provides: [
    { key: 'gpu.util', label: 'GPU', unit: '%' },
    { key: 'gpu.memory', label: 'GPU memory', unit: '%' },
    { key: 'cpu', label: 'CPU', unit: '%' },
    { key: 'memory', label: 'Memory', unit: '%' },
  ],
  async poll(c, ctx) {
    const lines = parseLines(String(c.queries))
    const headers: Record<string, string> = c.token ? { Authorization: `Bearer ${c.token}` } : {}
    return Promise.all(
      lines.map(async (l) => {
        const r = await ctx.getJson<any>(`${baseUrl(c)}/api/v1/query?query=${encodeURIComponent(l.expr)}`, {
          headers,
        })
        // Prometheus answers a query it cannot run with status "error". That is a failure, not "no value".
        if (r?.status === 'error') {
          throw new IntegrationFailure(
            'error',
            `Prometheus could not run the query for "${l.label}". Check the expression.`,
          )
        }
        if (r?.status !== 'success') {
          throw new IntegrationFailure(
            'shape',
            `Prometheus sent an answer in a form that is not understood ("${l.label}").`,
          )
        }
        const v = r?.data?.result?.[0]?.value?.[1]
        const n = v === undefined ? null : Number(v)
        return {
          key: l.key,
          label: l.label,
          unit: l.unit,
          max: l.max,
          value: n === null || Number.isNaN(n) ? null : Math.round(n * 10) / 10,
        }
      }),
    )
  },
}
