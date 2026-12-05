import { build } from 'esbuild'

const shared = { bundle: true, logLevel: 'info' }

await build({
  ...shared,
  entryPoints: ['src/index.tsx'],
  platform: 'node',
  format: 'esm',
  target: 'node24',
  outfile: 'dist/index.js',
  jsx: 'automatic',
  jsxImportSource: 'hono/jsx',
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
})

await build({
  ...shared,
  entryPoints: ['src/checkout-client.ts'],
  platform: 'browser',
  format: 'esm',
  target: 'es2020',
  outfile: 'dist/checkout-client.js',
})
