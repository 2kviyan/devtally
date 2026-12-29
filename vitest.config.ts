import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.ts'],
    // End-to-end tests start several real processes, which is slow on Windows.
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
