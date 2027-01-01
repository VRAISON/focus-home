// Synthetic fixtures for the TrueNAS provider. Nothing here was recorded from a real system:
// host names, serial numbers and sizes are invented.
//
// Shapes follow the vendor's published schemas (read 2026-12-31):
//   system.info, pool.query, app.query   https://api.truenas.com/v25.10/ (API v25.10.5) and v27.1
//   REST routing and auth answers        truenas/middleware, src/middlewared/middlewared/restful.py,
//                                        branches stable/dragonfish (24.04) to stable/goldeye (25.10)
//   chart.release.query (24.04)          truenas/middleware stable/dragonfish,
//                                        plugins/chart_releases_linux/chart_release.py
// The REST API returns the same documents as the methods of the same name: GET /api/v2.0/system/info,
// /pool, /app and /chart/release. The exact text of `version` differs between releases; the values
// below are illustrative and the provider only reads the first "NN.NN" in it.

const GiB = 1024 ** 3

/** GET /api/v2.0/system/info on a 25.10 system. */
export const systemInfo = {
  version: '25.10.1',
  buildtime: '2026-01-14T09:12:44+00:00',
  hostname: 'attic-nas.home.example',
  physmem: 64 * GiB,
  model: 'Example CPU 8-Core Processor',
  cores: 16,
  physical_cores: 8,
  loadavg: [1.234, 0.98, 0.75],
  uptime: '12 days, 3:04:05',
  uptime_seconds: 1047845.67,
  system_serial: 'FIXTURE-SN-0001',
  system_product: 'Example Board',
  system_product_version: '1.0',
  license: null,
  boottime: '2026-12-19T06:00:00+00:00',
  datetime: '2026-12-31T09:04:05+00:00',
  timezone: 'Etc/UTC',
  system_manufacturer: 'Example Maker',
  ecc_memory: true,
}

/** The same document from 24.04, where apps are still chart releases. */
export const systemInfo2404 = { ...systemInfo, version: 'TrueNAS-SCALE-24.04.2.5' }
/** A release that no longer has the REST API (for the unlikely case that it still answers). */
export const systemInfo27 = { ...systemInfo, version: '27.0.0' }
/** TrueNAS CORE, which this provider was never written for. */
export const systemInfoCore = { ...systemInfo, version: 'TrueNAS-13.0-U6.1' }

const pool = (name: string, over: Record<string, unknown> = {}) => ({
  id: 1,
  name,
  guid: '1234567890123456789',
  path: `/mnt/${name}`,
  status: 'ONLINE',
  scan: null,
  is_upgraded: true,
  healthy: true,
  warning: false,
  status_code: 'OK',
  status_detail: null,
  size: 1000 * GiB,
  allocated: 250 * GiB,
  free: 750 * GiB,
  freeing: 0,
  fragmentation: '3',
  size_str: '1073741824000',
  allocated_str: '268435456000',
  free_str: '805306368000',
  freeing_str: '0',
  autotrim: { value: 'off', rawvalue: 'off', parsed: 'off', source: 'DEFAULT' },
  topology: { data: [], log: [], cache: [], spare: [], special: [], dedup: [] },
  ...over,
})

/** GET /api/v2.0/pool: two pools, one degraded. */
export const pools = [
  pool('tank'),
  pool('archive', {
    id: 2,
    status: 'DEGRADED',
    healthy: false,
    warning: true,
    size: 3000 * GiB,
    allocated: 2750 * GiB,
    free: 250 * GiB,
  }),
]

/** A pool that is offline reports null sizes (the schema allows null for size, allocated and free). */
export const poolsOneOffline = [
  pool('tank'),
  pool('cold', { id: 3, status: 'OFFLINE', healthy: false, size: null, allocated: null, free: null }),
]

/** GET /api/v2.0/app on 24.10 and later. */
export const apps = [
  {
    id: 'photos',
    name: 'photos',
    state: 'RUNNING',
    upgrade_available: false,
    version: '1.0.1',
    human_version: '2.3_1.0.1',
  },
  {
    id: 'notes',
    name: 'notes',
    state: 'RUNNING',
    upgrade_available: true,
    version: '1.2.0',
    human_version: '5.1_1.2.0',
  },
  {
    id: 'recipes',
    name: 'recipes',
    state: 'STOPPED',
    upgrade_available: false,
    version: '1.0.0',
    human_version: '0.9_1.0.0',
  },
  {
    id: 'wiki',
    name: 'wiki',
    state: 'DEPLOYING',
    upgrade_available: false,
    version: '2.0.0',
    human_version: '7.0_2.0.0',
  },
  {
    id: 'feeds',
    name: 'feeds',
    state: 'CRASHED',
    upgrade_available: false,
    version: '1.1.0',
    human_version: '3.3_1.1.0',
  },
]

/** GET /api/v2.0/chart/release on 24.04. */
export const chartReleases = [
  { id: 'photos', name: 'photos', status: 'ACTIVE', update_available: false },
  { id: 'notes', name: 'notes', status: 'DEPLOYING', update_available: false },
  { id: 'recipes', name: 'recipes', status: 'STOPPED', update_available: false },
]

/** GET /api/versions on 25.04 and later (truenas/middleware main.py, `api_versions_handler`). The
 *  exact entries are illustrative; the provider only needs a JSON list to come back. */
export const apiVersions = ['v25.04.0', 'v25.04.1', 'v25.04.2', 'v25.10.0', 'v25.10.1', 'v25.10.2', 'v27.0.0']

/** Result of auth.login_ex with mechanism API_KEY_PLAIN (https://api.truenas.com/v27.1/api_methods_auth.login_ex.html). */
export const loginSuccess = {
  response_type: 'SUCCESS',
  user_info: { pw_name: 'focus-readonly', pw_uid: 3001, privilege: { roles: { $set: ['READONLY_ADMIN'] } } },
  authenticator: 'LEVEL_1',
}
