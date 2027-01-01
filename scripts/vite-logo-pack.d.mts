import type { Plugin } from 'vite'

/** Serves and bundles the optional brand logo pack. See scripts/vite-logo-pack.mjs. */
export function logoPack(options?: { root?: string; mode?: string }): Plugin
