import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: [
      'packages/*/src/**/*.test.ts',
      'packages/*/test/**/*.test.ts',
      'apps/*/src/**/*.test.ts',
    ],
    environment: 'node',
    // Signing and key derivation are slow when all files run in parallel.
    testTimeout: 20_000,
  },
});
