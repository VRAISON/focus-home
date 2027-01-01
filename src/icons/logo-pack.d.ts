// Modules provided at build time by scripts/vite-logo-pack.mjs from the optional brand logo pack.
declare module 'virtual:focus-logo-pack/index' {
  /** What this build contains: every logo, only cleared logos, or none. */
  export const LOGO_PACK_MODE: 'full' | 'cleared' | 'none'
  /** Logo id ("di:plex") to the colour used to light its tile. Only logos in this build are listed. */
  export const LOGO_COLORS: Record<string, string>
}

declare module 'virtual:focus-logo-pack/catalog' {
  export const CATALOG: { id: string; title: string; color: string }[]
}
