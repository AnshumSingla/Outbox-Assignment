import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 20_000,
    hookTimeout: 20_000,
    // Integration tests share one Redis and one Postgres, so run files one after another.
    fileParallelism: false,
    env: { NODE_ENV: 'test' },
  },
});
