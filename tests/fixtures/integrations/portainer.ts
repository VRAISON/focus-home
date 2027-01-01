// Synthetic fixtures for the Portainer provider. Shapes follow the Portainer CE HTTP API
// (GET /api/endpoints) and the Docker Engine API that Portainer proxies
// (GET /api/endpoints/{id}/docker/containers/json?all=1, Docker Engine API v1.4x "ContainerSummary").
// Every name, id and address is invented.

export const endpoints = [
  { Id: 3, Name: 'attic-docker', Type: 1, URL: 'unix:///var/run/docker.sock', Status: 1 },
  { Id: 7, Name: 'garage-docker', Type: 2, URL: 'tcp://192.168.50.21:9001', Status: 1 },
]

export const containers = [
  {
    Id: 'a1'.repeat(32),
    Names: ['/photos'],
    Image: 'example/photos:1',
    State: 'running',
    Status: 'Up 3 days (healthy)',
  },
  {
    Id: 'b2'.repeat(32),
    Names: ['/notes'],
    Image: 'example/notes:2',
    State: 'running',
    Status: 'Up 2 hours (unhealthy)',
  },
  { Id: 'c3'.repeat(32), Names: ['/recipes'], Image: 'example/recipes:3', State: 'running', Status: 'Up 5 minutes' },
  {
    Id: 'd4'.repeat(32),
    Names: ['/old-wiki'],
    Image: 'example/wiki:1',
    State: 'exited',
    Status: 'Exited (0) 2 weeks ago',
  },
]

/** Entries with the fields this provider reads left out. */
export const containersMissingFields = [
  { Id: 'e5'.repeat(32), Names: ['/bare'] },
  { Id: 'f6'.repeat(32), State: 'running' },
]
