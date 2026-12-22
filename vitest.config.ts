import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)), '@contracts': fileURLToPath(new URL('./contracts', import.meta.url)), '@rovix/sdk/node': fileURLToPath(new URL('./packages/sdk/src/node.ts', import.meta.url)), '@rovix/sdk': fileURLToPath(new URL('./packages/sdk/src/index.ts', import.meta.url)) } },
  test: { testTimeout: 60_000, hookTimeout: 90_000, fileParallelism: false, include: ['tests/**/*.test.ts'] },
});
