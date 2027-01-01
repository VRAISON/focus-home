// Portainer: container counts for one Docker environment. Uses a read-only GET with an access token.
import type { Integration } from './types.ts'
import { baseUrl } from './types.ts'

export const portainer: Integration = {
  type: 'portainer',
  name: 'Portainer',
  intervalSec: 30,
  description:
    'Running, stopped and unhealthy containers from Portainer. Create an access token under My account > Access tokens.',
  fields: [
    {
      key: 'url',
      label: 'Portainer address',
      type: 'url',
      required: true,
      placeholder: 'https://portainer.home.example',
    },
    { key: 'apiKey', label: 'Access token', type: 'secret', required: true },
    { key: 'endpointId', label: 'Environment id', type: 'number', help: 'Leave empty to use the first environment.' },
  ],
  provides: [
    { key: 'containers.running', label: 'Running containers' },
    { key: 'containers.total', label: 'Containers' },
    { key: 'containers.stopped', label: 'Stopped containers' },
    { key: 'containers.unhealthy', label: 'Unhealthy containers' },
  ],
  async poll(c, ctx) {
    const o = { headers: { 'X-API-Key': String(c.apiKey) } }
    let id = Number(c.endpointId) || ctx.memory.endpointId
    if (!id) {
      const eps = await ctx.getJson<any[]>(`${baseUrl(c)}/api/endpoints`, o)
      id = ctx.memory.endpointId = eps?.[0]?.Id
      if (!id) throw new Error('Portainer has no environments')
    }
    const list = await ctx.getJson<any[]>(`${baseUrl(c)}/api/endpoints/${id}/docker/containers/json?all=1`, o)
    const running = list.filter((x) => x.State === 'running').length
    const unhealthy = list.filter((x) => /unhealthy/.test(x.Status ?? '')).length
    return [
      { key: 'containers.running', label: 'Running containers', value: running, max: list.length },
      { key: 'containers.total', label: 'Containers', value: list.length },
      { key: 'containers.stopped', label: 'Stopped containers', value: list.length - running },
      { key: 'containers.unhealthy', label: 'Unhealthy containers', value: unhealthy },
    ]
  },
}
