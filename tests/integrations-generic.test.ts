// Fixture tests for the providers that need no vendor-specific client: Portainer, Prometheus and
// the generic JSON endpoint. No network connection is opened.
import { describe, expect, it } from 'vitest'
import { httpJson } from '../server/integrations/http-json.ts'
import { portainer } from '../server/integrations/portainer.ts'
import { prometheus } from '../server/integrations/prometheus.ts'
import { connectError, fails, fakeCtx, json, status, text, timeoutError } from './fixtures/integrations/ctx.ts'
import { statusDocument } from './fixtures/integrations/http-json.ts'
import { containers, containersMissingFields, endpoints } from './fixtures/integrations/portainer.ts'
import { badQuery, emptyVector, nanVector, vector } from './fixtures/integrations/prometheus.ts'

const byKey = (metrics: { key: string; value: unknown }[]) => Object.fromEntries(metrics.map((m) => [m.key, m.value]))

describe('portainer', () => {
  const config = { url: 'https://containers.home.example/', apiKey: 'ptr_fixture_token' }
  const list = '/api/endpoints/3/docker/containers/json?all=1'

  it('counts containers in the first environment with read-only requests', async () => {
    const { ctx, seen } = fakeCtx({ '/api/endpoints': json(endpoints), [list]: json(containers) })
    const m = byKey(await portainer.poll(config, ctx))
    expect(m).toEqual({
      'containers.running': 3,
      'containers.total': 4,
      'containers.stopped': 1,
      'containers.unhealthy': 1,
    })
    expect(seen.map((s) => s.path)).toEqual(['/api/endpoints', list])
    expect(seen.every((s) => s.method === 'GET' && s.headers['X-API-Key'] === 'ptr_fixture_token')).toBe(true)
    expect(seen.every((s) => s.url.startsWith('https://containers.home.example/api/'))).toBe(true)
  })

  it('uses the chosen environment and remembers a discovered one', async () => {
    const chosen = fakeCtx({ '/api/endpoints/7/docker/containers/json?all=1': json(containers) })
    await portainer.poll({ ...config, endpointId: 7 }, chosen.ctx)
    expect(chosen.seen.map((s) => s.path)).toEqual(['/api/endpoints/7/docker/containers/json?all=1'])

    const memory: Record<string, any> = {}
    const first = fakeCtx({ '/api/endpoints': json(endpoints), [list]: json(containers) }, memory)
    await portainer.poll(config, first.ctx)
    const second = fakeCtx({ [list]: json(containers) }, memory)
    await portainer.poll(config, second.ctx)
    expect(second.seen.map((s) => s.path)).toEqual([list])
  })

  it('does not count entries whose state is missing as running or unhealthy', async () => {
    const { ctx } = fakeCtx({ '/api/endpoints': json(endpoints), [list]: json(containersMissingFields) })
    const m = byKey(await portainer.poll(config, ctx))
    expect(m['containers.total']).toBe(2)
    expect(m['containers.running']).toBe(1)
    expect(m['containers.unhealthy']).toBe(0)
  })

  it('fails clearly when there is no environment', async () => {
    const { ctx } = fakeCtx({ '/api/endpoints': json([]) })
    await expect(portainer.poll(config, ctx)).rejects.toThrow('Portainer has no environments')
  })

  it('fails, and returns no figures, on a refused key, no answer or a body that is not JSON', async () => {
    await expect(portainer.poll(config, fakeCtx({ '/api/endpoints': status(401) }).ctx)).rejects.toThrow('HTTP 401')
    await expect(portainer.poll(config, fakeCtx({ '/api/endpoints': fails(timeoutError()) }).ctx)).rejects.toThrow(
      /timeout/,
    )
    await expect(portainer.poll(config, fakeCtx({ '/api/endpoints': fails(connectError()) }).ctx)).rejects.toThrow()
    await expect(portainer.poll(config, fakeCtx({ '/api/endpoints': text('<html>') }).ctx)).rejects.toThrow(SyntaxError)
  })
})

describe('prometheus', () => {
  const q = (expr: string) => `/api/v1/query?query=${encodeURIComponent(expr)}`
  const config = {
    url: 'http://metrics.home.example:9090',
    queries: ['# comment', 'gpu.util | GPU | % | 100 | avg(gpu_util)', 'fans | Fans | | | count(fan_rpm)'].join('\n'),
  }

  it('runs one instant query per line and rounds to one decimal', async () => {
    const { ctx, seen } = fakeCtx({
      [q('avg(gpu_util)')]: json(vector('41.26')),
      [q('count(fan_rpm)')]: json(vector('3')),
    })
    const metrics = await prometheus.poll(config, ctx)
    expect(metrics).toEqual([
      { key: 'gpu.util', label: 'GPU', unit: '%', max: 100, value: 41.3 },
      { key: 'fans', label: 'Fans', unit: undefined, max: undefined, value: 3 },
    ])
    expect(seen.every((s) => s.method === 'GET' && !('Authorization' in s.headers))).toBe(true)
  })

  it('sends the bearer token when one is set', async () => {
    const { ctx, seen } = fakeCtx({ [q('avg(gpu_util)')]: json(vector('1')), [q('count(fan_rpm)')]: json(vector('1')) })
    await prometheus.poll({ ...config, token: 'prom_fixture_token' }, ctx)
    expect(seen.every((s) => s.headers.Authorization === 'Bearer prom_fixture_token')).toBe(true)
  })

  it('gives null, not zero, for an empty result or NaN', async () => {
    const { ctx } = fakeCtx({ [q('avg(gpu_util)')]: json(emptyVector), [q('count(fan_rpm)')]: json(nanVector) })
    expect((await prometheus.poll(config, ctx)).map((m) => m.value)).toEqual([null, null])
  })

  it('fails when Prometheus says the query is wrong, or answers with something else entirely', async () => {
    const bad = fakeCtx({ [q('avg(gpu_util)')]: json(badQuery), [q('count(fan_rpm)')]: json(vector('3')) })
    const err = await prometheus.poll(config, bad.ctx).catch((e) => e)
    expect(err).toMatchObject({ name: 'IntegrationFailure', kind: 'error' })
    expect(err.message).toBe('Prometheus could not run the query for "GPU". Check the expression.')
    expect(err.message).not.toContain('parse error') // the far end's own text is not repeated
    const odd = fakeCtx({ [q('avg(gpu_util)')]: json(vector('1')), [q('count(fan_rpm)')]: json({ unexpected: true }) })
    await expect(prometheus.poll(config, odd.ctx)).rejects.toMatchObject({ kind: 'shape' })
  })

  it('fails on a refused token, no answer, a body that is not JSON and a badly written line', async () => {
    const one = { ...config, queries: 'up | Up | | | up' }
    await expect(prometheus.poll(one, fakeCtx({ [q('up')]: status(401) }).ctx)).rejects.toThrow('HTTP 401')
    await expect(prometheus.poll(one, fakeCtx({ [q('up')]: fails(connectError()) }).ctx)).rejects.toThrow()
    await expect(prometheus.poll(one, fakeCtx({ [q('up')]: text('not json') }).ctx)).rejects.toThrow(SyntaxError)
    await expect(prometheus.poll({ ...config, queries: 'only | three | parts' }, fakeCtx({}).ctx)).rejects.toThrow(
      /five parts/,
    )
  })
})

describe('http-json', () => {
  const config = {
    url: 'http://printer.home.example:8080/status?verbose=1',
    mappings: [
      'cpu | CPU | % | 100 | system.cpu_percent',
      'name | Name | | | system.name',
      'wait | Waiting | | | queues[0].waiting',
      'fan | Fan | rpm | | system.fan',
      'gone | Gone | | | system.nothing.here',
      'ready | Ready | | | system.ready',
    ].join('\n'),
  }

  it('reads values by path; missing and null values stay null', async () => {
    const { ctx, seen } = fakeCtx({ '/status?verbose=1': json(statusDocument) })
    const m = byKey(await httpJson.poll(config, ctx))
    expect(m).toEqual({ cpu: 12.5, name: 'printer.home.example', wait: 4, fan: null, gone: null, ready: 'true' })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe(config.url)
    expect(seen[0].method).toBe('GET')
    expect(seen[0].headers).toEqual({})
  })

  it('sends the authorization header when one is set', async () => {
    const { ctx, seen } = fakeCtx({ '/status?verbose=1': json(statusDocument) })
    await httpJson.poll({ ...config, authorization: 'Bearer fixture' }, ctx)
    expect(seen[0].headers.Authorization).toBe('Bearer fixture')
  })

  it('fails on a refused request, no answer, a body that is not JSON and a badly written line', async () => {
    await expect(httpJson.poll(config, fakeCtx({ '/status?verbose=1': status(403) }).ctx)).rejects.toThrow('HTTP 403')
    await expect(httpJson.poll(config, fakeCtx({ '/status?verbose=1': fails(timeoutError()) }).ctx)).rejects.toThrow()
    await expect(httpJson.poll(config, fakeCtx({ '/status?verbose=1': text('{"a":') }).ctx)).rejects.toThrow(
      SyntaxError,
    )
    await expect(
      httpJson.poll({ ...config, mappings: 'a | b | c' }, fakeCtx({ '/status?verbose=1': json({}) }).ctx),
    ).rejects.toThrow(/five parts/)
  })
})
