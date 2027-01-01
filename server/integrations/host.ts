// The machine FOCUS Home itself runs on. Needs no configuration and contacts nothing.
import fs from 'node:fs'
import os from 'node:os'
import type { Integration } from './types.ts'
import { pct } from './types.ts'

function cpuTimes() {
  let idle = 0,
    total = 0
  for (const c of os.cpus()) {
    idle += c.times.idle
    total += c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle
  }
  return { idle, total }
}

/** Memory in use as a percentage, counting reclaimable cache as free. Only Linux reports this
 *  reliably; elsewhere "free" memory leaves out cache and would read as nearly full, so nothing is shown. */
export function memoryUsed(meminfo?: string): number | null {
  let text = meminfo
  if (text === undefined) {
    try {
      text = fs.readFileSync('/proc/meminfo', 'utf8')
    } catch {
      return null
    }
  }
  const kb = (name: string) => {
    const m = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text!)
    return m ? Number(m[1]) : null
  }
  const total = kb('MemTotal'),
    available = kb('MemAvailable')
  return total && available !== null ? pct(total - available, total) : null
}

export const host: Integration = {
  type: 'host',
  name: 'This server',
  intervalSec: 10,
  description:
    "Processor, memory and uptime of the machine FOCUS Home runs on. In a container this is the host's processor and memory as the container sees them.",
  fields: [],
  provides: [
    { key: 'cpu', label: 'CPU', unit: '%' },
    { key: 'memory', label: 'Memory', unit: '%' },
    { key: 'uptime', label: 'Uptime', unit: 's' },
    { key: 'load', label: 'Load (1 min)' },
  ],
  async poll(_c, ctx) {
    const now = cpuTimes(),
      prev = ctx.memory.cpu as ReturnType<typeof cpuTimes> | undefined
    ctx.memory.cpu = now
    const cpu =
      prev && now.total > prev.total
        ? Math.round((1 - (now.idle - prev.idle) / (now.total - prev.total)) * 1000) / 10
        : null
    return [
      { key: 'cpu', label: 'CPU', value: cpu, unit: '%', max: 100 },
      { key: 'memory', label: 'Memory', value: memoryUsed(), unit: '%', max: 100 },
      { key: 'uptime', label: 'Uptime', value: Math.round(os.uptime()), unit: 's' },
      { key: 'load', label: 'Load (1 min)', value: Math.round(os.loadavg()[0] * 100) / 100 },
    ]
  },
}
