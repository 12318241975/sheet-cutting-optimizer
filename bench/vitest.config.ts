import { defineConfig } from 'vitest/config'

// `npm run bench`: runs bench/*.run.ts once and prints a results table.
export default defineConfig({
  test: { include: ['bench/**/*.run.ts'], environment: 'node', testTimeout: 120_000 },
})
