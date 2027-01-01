// Guesses a friendly name, an icon and a category for a service from its name and address.
// Used by the import wizard and by the "add application" form.
import { ICON_IDS } from './icon-ids.generated.ts'

interface Known {
  match: RegExp
  name: string
  icon: string
  category: string
  tags?: string[]
}

const KNOWN: Known[] = [
  { match: /unifi|ubiquiti|udm/, name: 'UniFi Network', icon: 'di:unifi', category: 'network' },
  { match: /truenas|freenas|\bnas\b/, name: 'TrueNAS', icon: 'di:truenas-scale', category: 'network', tags: ['nas'] },
  { match: /pi-?hole/, name: 'Pi-hole', icon: 'di:pi-hole', category: 'network', tags: ['dns'] },
  { match: /adguard/, name: 'AdGuard Home', icon: 'di:adguard-home', category: 'network', tags: ['dns'] },
  {
    match: /nginx-?proxy-?manager|\bnpm\b/,
    name: 'Nginx Proxy Manager',
    icon: 'di:nginx-proxy-manager',
    category: 'network',
    tags: ['proxy'],
  },
  { match: /traefik|caddy|nginx|haproxy/, name: '', icon: 'di:nginx', category: 'network', tags: ['proxy'] },
  { match: /uptime-?kuma|status/, name: 'Uptime Kuma', icon: 'di:uptime-kuma', category: 'network' },
  { match: /home-?assistant|hass/, name: 'Home Assistant', icon: 'di:home-assistant', category: 'network' },
  { match: /grafana/, name: 'Grafana', icon: 'di:grafana', category: 'network', tags: ['dashboards'] },
  { match: /prometheus/, name: 'Prometheus', icon: 'di:prometheus', category: 'network' },
  { match: /netdata/, name: 'Netdata', icon: 'di:netdata', category: 'network' },
  { match: /portainer/, name: 'Portainer', icon: 'di:portainer', category: 'compute', tags: ['docker'] },
  { match: /proxmox|pve/, name: 'Proxmox', icon: 'di:proxmox', category: 'compute' },
  { match: /dozzle/, name: 'Dozzle', icon: 'di:dozzle', category: 'compute' },
  { match: /open-?webui/, name: 'Open WebUI', icon: 'di:open-webui', category: 'ai' },
  { match: /ollama/, name: 'Ollama', icon: 'di:ollama', category: 'ai' },
  { match: /comfy/, name: 'ComfyUI', icon: 'di:comfyui', category: 'ai' },
  { match: /jupyter/, name: 'JupyterLab', icon: 'di:jupyter', category: 'ai' },
  { match: /chatgpt|openai/, name: 'ChatGPT', icon: 'di:chatgpt', category: 'external' },
  { match: /claude|anthropic/, name: 'Claude', icon: 'di:claude-ai', category: 'external' },
  { match: /github/, name: 'GitHub', icon: 'di:github-light', category: 'dev' },
  { match: /gitlab/, name: 'GitLab', icon: 'di:gitlab', category: 'dev' },
  { match: /gitea|forgejo|\bgit\b/, name: 'Gitea', icon: 'di:gitea', category: 'dev' },
  { match: /jenkins|woodpecker|drone|\bci\b/, name: '', icon: 'di:jenkins', category: 'dev' },
  { match: /code-?server|vscode/, name: 'VS Code Server', icon: 'di:vscode', category: 'dev' },
  { match: /swagger|openapi|redoc/, name: 'API Documentation', icon: 'di:swagger', category: 'dev' },
  {
    match: /pgadmin|adminer|cloudbeaver|redis-?insight/,
    name: '',
    icon: 'di:pgadmin',
    category: 'dev',
    tags: ['database'],
  },
  { match: /registry|harbor/, name: 'Container Registry', icon: 'di:harbor', category: 'dev' },
  { match: /supabase/, name: 'Supabase', icon: 'di:supabase', category: 'dev' },
  { match: /n8n/, name: 'n8n', icon: 'di:n8n', category: 'dev', tags: ['automation'] },
  { match: /temporal/, name: 'Temporal', icon: 'si:temporal', category: 'dev' },
  { match: /minio|\bs3\b/, name: 'MinIO', icon: 'di:minio', category: 'storage' },
  { match: /file-?browser|files/, name: 'File Browser', icon: 'di:filebrowser', category: 'storage' },
  { match: /nextcloud/, name: 'Nextcloud', icon: 'di:nextcloud', category: 'storage' },
  { match: /syncthing/, name: 'Syncthing', icon: 'di:syncthing', category: 'storage' },
  { match: /duplicati|kopia|backup/, name: '', icon: 'di:duplicati', category: 'storage' },
  { match: /drive\.google/, name: 'Google Drive', icon: 'di:google-drive', category: 'storage' },
  { match: /dropbox/, name: 'Dropbox', icon: 'di:dropbox', category: 'storage' },
  { match: /plex/, name: 'Plex', icon: 'di:plex', category: 'media' },
  { match: /jellyfin/, name: 'Jellyfin', icon: 'di:jellyfin', category: 'media' },
  { match: /navidrome|music/, name: '', icon: 'di:navidrome', category: 'media' },
  { match: /immich|photoprism|photos/, name: '', icon: 'di:immich', category: 'media' },
  { match: /sonarr|radarr|overseerr|tautulli/, name: '', icon: 'di:overseerr', category: 'media' },
  { match: /postiz/, name: 'Postiz', icon: 'di:postiz', category: 'media' },
  { match: /vaultwarden|bitwarden/, name: 'Vaultwarden', icon: 'di:vaultwarden', category: 'security' },
  { match: /\bvault\b/, name: 'Vault', icon: 'di:vault', category: 'security' },
  { match: /authentik|authelia|keycloak|\bauth\b|sso/, name: '', icon: 'di:authentik', category: 'security' },
  { match: /crowdsec|wazuh/, name: '', icon: 'di:crowdsec', category: 'security' },
  { match: /mail\.google|gmail/, name: 'Gmail', icon: 'di:gmail', category: 'external' },
  { match: /calendar\.google/, name: 'Google Calendar', icon: 'di:google-calendar', category: 'external' },
  { match: /youtube/, name: 'YouTube', icon: 'di:youtube', category: 'external' },
]

const ICONS = new Set(ICON_IDS)

export interface Suggestion {
  name: string
  icon: string
  categoryId: string
  tags: string[]
}

export function suggest(rawName: string, url: string): Suggestion {
  let host = ''
  let path = ''
  try {
    const u = new URL(url)
    host = u.hostname
    path = u.pathname
  } catch {
    /* not a URL */
  }
  // The name says more than the address: "Plex" on a host called "nas" is Plex, not the NAS.
  const known =
    KNOWN.find((k) => k.match.test(rawName.toLowerCase())) ?? KNOWN.find((k) => k.match.test(host.toLowerCase()))
  const name = friendlyName(rawName, host, known?.name, path)
  let icon = known?.icon ?? ''
  if (!icon || !ICONS.has(icon)) {
    const base = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
    const compact = base.replace(/-/g, '')
    icon =
      [`di:${base}`, `di:${compact}`, `si:${compact}`, `di:${host.split('.')[0]}`, `si:${host.split('.')[0]}`].find(
        (i) => ICONS.has(i),
      ) ?? (known && ICONS.has(known.icon) ? known.icon : '')
  }
  const local = isLocalHost(host)
  return { name, icon, categoryId: known?.category ?? (local ? 'network' : 'external'), tags: known?.tags ?? [] }
}

/** Path words that say nothing about what the application is. */
const PLAIN_PATH =
  /^(api|app|apps|admin|dashboard|health|healthz|home|index|login|metrics|ping|ready|readyz|status|ui|web|v\d+)$/i

const isAddress = (host: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(':')

function friendlyName(raw: string, host: string, known?: string, path = ''): string {
  const r = raw.trim()
  // A real title wins, unless it is just the address again or a machine-style name ("jellyfin", "ix-plex-1").
  if (
    r &&
    !/^https?:\/\//.test(r) &&
    r.toLowerCase() !== host.toLowerCase() &&
    !/^[a-z0-9]+([-_][a-z0-9]+)*(-\d+)?$/.test(r)
  )
    return r.replace(/\s+/g, ' ').slice(0, 60)
  if (known) return known
  // A bare address has no name in it ("192" would be no help). A word in the path may be one
  // ("/recipes"); otherwise nothing is suggested, and the owner types the name.
  if (isAddress(host) && !(r && !/^https?:\/\//.test(r) && r.toLowerCase() !== host.toLowerCase())) {
    const word = path
      .split('/')
      .map((part) => part.replace(/\.[a-z0-9]+$/i, ''))
      .find((part) => /^[a-z][a-z0-9_-]{2,}$/i.test(part) && !PLAIN_PATH.test(part))
    if (!word) return ''
    return word
      .split(/[-_]/)
      .filter(Boolean)
      .map((w) => w[0].toUpperCase() + w.slice(1))
      .join(' ')
  }
  const label = (r && !/^https?:\/\//.test(r) ? r : host.replace(/^www\./, '').split('.')[0]) || host || 'Untitled'
  return label
    .replace(/^ix-/, '')
    .replace(/-\d+$/, '')
    .split(/[-_]/)
    .filter(Boolean)
    .map((w) => (w.length <= 3 ? w.toUpperCase() : w[0].toUpperCase() + w.slice(1)))
    .join(' ')
}

export function isLocalHost(host: string): boolean {
  return (
    /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host) ||
    /\.(local|lan|home|internal|home\.arpa)$/.test(host) ||
    (!!host && !host.includes('.'))
  )
}

/** Normalises an address for duplicate detection: scheme, "www." and a trailing slash are ignored. */
export function urlKey(url: string): string {
  try {
    const u = new URL(url)
    return (u.host.replace(/^www\./, '') + u.pathname.replace(/\/+$/, '') + u.search).toLowerCase()
  } catch {
    return url.trim().toLowerCase()
  }
}
