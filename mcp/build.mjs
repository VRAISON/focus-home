// Bundles the bridge into one file: mcp/dist/focus-mcp.js
// Run: node mcp/build.mjs

import { chmodSync, readFileSync, renameSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const outfile = path.join(here, 'dist', 'focus-mcp.js')

export async function buildBridge() {
  const { version } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))
  // Build beside the target and move it into place, so a running client never sees half a file.
  const temp = `${outfile}.${process.pid}.tmp`
  await build({
    entryPoints: [path.join(here, 'src', 'main.ts')],
    outfile: temp,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    legalComments: 'none',
    logLevel: 'warning',
    define: { __FOCUS_MCP_VERSION__: JSON.stringify(version) },
    // The shebang makes the file runnable. The second line lets bundled CommonJS code call require().
    banner: {
      js: "#!/usr/bin/env node\nimport{createRequire as __focusCreateRequire}from'node:module';const require=__focusCreateRequire(import.meta.url);",
    },
  })
  chmodSync(temp, 0o755)
  renameSync(temp, outfile)
  return outfile
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = await buildBridge()
  console.log(`built ${path.relative(root, file)}`)
}
