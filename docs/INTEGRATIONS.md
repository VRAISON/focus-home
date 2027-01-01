# Writing an integration

An integration reads figures from one system and hands them to the dashboard. It runs on the
server, on a timer. The browser only ever sees the resulting numbers.

Built in: **This server** (CPU, memory, uptime of the machine running FOCUS Home),
**Internet check**, **UniFi**, **TrueNAS**, **Portainer**, **Prometheus**, and **JSON over HTTP**.
The last two need no code: you describe the figures in the settings form.

> TrueNAS and UniFi follow the vendors' published interfaces and are tested against made-up
> answers only, never against real hardware: they are **experimental**. TrueNAS 24.04 and 24.10 are
> read through the REST API, 25.04 to 27 through JSON-RPC over WebSocket (`ctx.jsonRpc`, when the
> server supplies it). UniFi Network 9.1 and later on a UniFi OS console is read through the official
> UniFi Network API, which has no internet state, latency or internet throughput. Versions,
> least-access setup, sources and the operator smoke test are in [COMPATIBILITY.md](COMPATIBILITY.md).

## The interface

```ts
// server/integrations/types.ts
export interface Integration {
  type: string // unique id, for example "pihole"
  name: string // shown in Settings > Monitoring
  description: string
  fields: IntegrationField[] // the settings form
  provides: { key: string; label: string; unit?: string }[]
  intervalSec?: number // seconds between polls (default 30)
  poll(config, ctx): Promise<Metric[]>
}
```

`fields` types are `text`, `url`, `number`, `boolean` and `secret`. A `secret` is stored
encrypted on the server and replaced by `hasSecret: true` in everything sent to a browser.

`ctx` gives you `getJson(url, options)` and `getText(url, options)`. Use them instead of `fetch`.
They go through the server's one outbound client, so every request:

- reaches only a destination (scheme, host and port) the owner approved for this integration;
- never reaches this machine itself, link-local or cloud-metadata addresses;
- honours `FOCUS_ALLOWED_HOSTS`;
- verifies the certificate (the system's authorities, the owner's own in `<data>/ca`, or the one
  certificate the owner confirmed for that destination). There is no option to skip this;
- has a time limit and a size limit, and does not follow redirects.

An answer outside 200 to 299 is thrown as an error with a numeric `status`.

`ctx.jsonRpc(wsUrl, calls, options)` sends JSON-RPC 2.0 calls over one WebSocket connection under
the same rules (see `server/integrations/types.ts`; `truenas.ts` uses it). `ctx.memory` is an
object kept between polls of the same instance (for example to turn a byte counter into a rate).

An integration is not polled until its destination is approved. The owner is shown what it would
contact when they save or test it. Your code does not need to handle that: until then `poll` is
simply not called.

## An example

```ts
// server/integrations/pihole.ts
import type { Integration } from './types.ts'
import { baseUrl } from './types.ts'

export const pihole: Integration = {
  type: 'pihole',
  name: 'Pi-hole',
  intervalSec: 60,
  description: 'Queries blocked today.',
  fields: [
    { key: 'url', label: 'Address', type: 'url', required: true, placeholder: 'http://pi.hole' },
    { key: 'token', label: 'API token', type: 'secret', required: true },
  ],
  provides: [{ key: 'dns.blocked', label: 'Blocked today', unit: '%' }],
  async poll(c, ctx) {
    const d = await ctx.getJson(`${baseUrl(c)}/api/stats/summary`, { headers: { sid: String(c.token) } })
    return [
      {
        key: 'dns.blocked',
        label: 'Blocked today',
        unit: '%',
        max: 100,
        value: Math.round(d.queries.percent_blocked * 10) / 10,
      },
    ]
  },
}
```

Then add it to the list in `server/integrations/index.ts` and rebuild. It appears under
Settings > Monitoring with a form generated from `fields`.

## Metric keys the overview understands

A metric with one of these keys fills the matching tile. Any other key can still be shown on an
application's card, chosen when editing the application.
<!-- verify wording after wave 3: the name of the "live number on the card" control in the edit dialog -->

| Key                        | Tile                 | Unit   |
| -------------------------- | -------------------- | ------ |
| `internet.up`              | Internet             | 1 or 0 |
| `internet.latency`         | Latency              | `ms`   |
| `wan.down`, `wan.up`       | Download, Upload     | `bps`  |
| `clients.count`            | Devices              |        |
| `cpu`, `memory`, `storage` | CPU, Memory, Storage | `%`    |
| `gpu.util`, `gpu.memory`   | GPU, GPU memory      | `%`    |
| `uptime`                   | Uptime               | `s`    |
| `containers.running`       | Containers           |        |

Return `value: null` when a figure is unavailable; the tile then shows a dash. Throw an error
when the system cannot be reached; the integration is marked "not answering" with your message.
Never return an estimate.

## Rules

- Ask for a read-only key or account wherever the system has one, and say so in the field's `help`.
- Only contact the address the user entered. A request to any other host or port is refused,
  because the owner did not approve it.
- Never ask the user to switch certificate checking off, and do not add a field for it.
- Keep `poll` quick. Each request made through `ctx` has its own timeout (8 seconds unless you pass `timeoutMs`).
- Add a test in `tests/` that feeds `poll` a recorded response through a fake `ctx`
  (`tests/fixtures/integrations/ctx.ts`; see `tests/integrations-*.test.ts`).
- For a vendor API, check every answer with a schema and turn errors into plain messages with
  `read` and `classify` from `server/integrations/failures.ts`, as `truenas.ts` and `unifi.ts` do.
