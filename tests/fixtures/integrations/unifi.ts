// Synthetic fixtures for the UniFi provider. Nothing here was recorded from a real console:
// names, ids, MAC and IP addresses are invented (MACs use the locally administered 02:00:5e range).
//
// Shapes follow the official UniFi Network API description (OpenAPI 3.1) published at
// https://developer.ui.com/network/v11.1.69/openapi.json (Network 11.1.69, read 2026-12-31), and
// the earlier https://developer.ui.com/network/v9.1.120/openapi.json, which has the same fields
// for everything read here apart from `firmwareUpdatable`, `firmwareVersion` and `supported`.

export const SITE_ID = '11111111-1111-4111-8111-111111111111'
export const OTHER_SITE_ID = '22222222-2222-4222-8222-222222222222'
export const GATEWAY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

export const page = <T>(data: T[], totalCount = data.length, offset = 0, limit = 200) => ({
  offset,
  limit,
  count: data.length,
  totalCount,
  data,
})

/** GET /v1/info */
export const info = { applicationVersion: '11.1.69' }
export const info91 = { applicationVersion: '9.1.120' }
export const infoOld = { applicationVersion: '8.6.9' }

/** GET /v1/sites */
export const sites = page([{ id: SITE_ID, internalReference: 'default', name: 'Default' }])
export const twoSites = page([
  { id: SITE_ID, internalReference: 'default', name: 'Default' },
  { id: OTHER_SITE_ID, internalReference: 'k3x9f2ab', name: 'Garden Office' },
])
export const twoNamedSites = page([
  { id: SITE_ID, internalReference: 'p0q1r2s3', name: 'House' },
  { id: OTHER_SITE_ID, internalReference: 'k3x9f2ab', name: 'Garden Office' },
])

const device = (n: number, over: Record<string, unknown> = {}) => ({
  id: `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`,
  name: `Device ${n}`,
  model: 'Example AP',
  macAddress: `02:00:5e:00:00:${n.toString(16).padStart(2, '0')}`,
  ipAddress: `192.168.50.${10 + n}`,
  state: 'ONLINE',
  supported: true,
  firmwareVersion: '1.0.0',
  firmwareUpdatable: false,
  features: ['accessPoint'],
  interfaces: ['radios'],
  ...over,
})

/** GET /v1/sites/{siteId}/devices: a gateway, a switch, two access points (one offline). */
export const devices = page([
  device(1, {
    id: GATEWAY_ID,
    name: 'Hall Gateway',
    model: 'Example Gateway',
    features: ['switching', 'gateway'],
    interfaces: ['ports'],
  }),
  device(2, { name: 'Cupboard Switch', model: 'Example Switch', features: ['switching'], interfaces: ['ports'] }),
  device(3, { name: 'Landing AP' }),
  device(4, { name: 'Shed AP', state: 'OFFLINE' }),
])

/** A site with access points only: no device has the gateway feature. */
export const devicesNoGateway = page([device(3, { name: 'Landing AP' }), device(4, { name: 'Shed AP' })])

/** A full page of `count` devices, for paging tests. */
export const devicePage = (count: number, totalCount: number, offset: number) =>
  page(
    Array.from({ length: count }, (_, i) => device(offset + i + 10)),
    totalCount,
    offset,
  )

/** GET /v1/sites/{siteId}/clients?limit=1: one entry, 23 connected in all. */
export const clients = page(
  [
    {
      type: 'WIRELESS',
      id: 'cccccccc-cccc-4ccc-8ccc-000000000001',
      name: 'Kitchen Tablet',
      connectedAt: '2026-12-31T08:00:00Z',
      ipAddress: '192.168.50.101',
      access: { type: 'DEFAULT' },
      macAddress: '02:00:5e:00:01:01',
      uplinkDeviceId: 'bbbbbbbb-bbbb-4bbb-8bbb-000000000003',
    },
  ],
  23,
  0,
  1,
)

/** GET /v1/sites/{siteId}/devices/{deviceId}/statistics/latest for the gateway. */
export const gatewayStatistics = {
  uptimeSec: 864000,
  lastHeartbeatAt: '2026-12-31T09:00:00Z',
  nextHeartbeatAt: '2026-12-31T09:00:10Z',
  loadAverage1Min: 0.42,
  loadAverage5Min: 0.4,
  loadAverage15Min: 0.38,
  cpuUtilizationPct: 7.5,
  memoryUtilizationPct: 41.2,
  uplink: { txRateBps: 1_250_000, rxRateBps: 48_500_000 },
  interfaces: {},
}

/** The documented error body, as sent with 401. */
export const unauthorized = {
  statusCode: 401,
  statusName: 'UNAUTHORIZED',
  code: 'api.authentication.missing-credentials',
  message: 'Missing credentials',
  timestamp: '2026-12-31T09:00:00.000Z',
  requestPath: '/integration/v1/info',
}
