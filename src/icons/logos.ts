// What this build knows about brand logos. The logo pack is optional: a build may hold every logo,
// only the cleared ones, or none. Only a small colour index is loaded with the page; the catalogue
// with names, used by the icon picker, is fetched when it is first needed.
import { LOGO_COLORS, LOGO_PACK_MODE } from 'virtual:focus-logo-pack/index'

export interface CatalogIcon {
  id: string
  title: string
  color: string
}

/** 'full', 'cleared' or 'none'. */
export const logoPackMode = LOGO_PACK_MODE
export const logoCount = Object.keys(LOGO_COLORS).length

/** True when the logo ("di:plex", "si:temporal") is part of this build. */
export function hasLogo(id?: string): boolean {
  return !!id && Object.hasOwn(LOGO_COLORS, id)
}

/** The brand colour of a logo in this build, if any. */
export function logoColor(id: string): string | undefined {
  return Object.hasOwn(LOGO_COLORS, id) ? LOGO_COLORS[id] : undefined
}

let catalog: Promise<CatalogIcon[]> | undefined

/** The logos that can be picked, with their names. Loaded once, on first use. */
export function loadCatalog(): Promise<CatalogIcon[]> {
  if (!logoCount) return Promise.resolve([])
  catalog ??= import('virtual:focus-logo-pack/catalog').then(
    (m) => m.CATALOG,
    (err) => {
      // Let a later attempt try again (for example after the connection comes back).
      catalog = undefined
      throw err
    },
  )
  return catalog
}
