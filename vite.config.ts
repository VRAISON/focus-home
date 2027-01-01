import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'
import { logoPack } from './scripts/vite-logo-pack.mjs'

export default defineConfig({
  plugins: [react(), tailwindcss(), logoPack()],
  build: { outDir: 'dist/web', emptyOutDir: true },
  server: { port: 5183, proxy: { '/api': 'http://127.0.0.1:8090' } },
  // The time limits are a guard against a hung test, not a measure of speed: they are generous so
  // that a busy machine (other builds, browser tests) does not fail tests that are merely waiting.
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    setupFiles: ['tests/setup.ts'],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
})
