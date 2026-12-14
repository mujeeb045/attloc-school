import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { conditions: ['development'] },
  test: {
    globalSetup: ['./test/global-setup.ts'],
    fileParallelism: false,
  },
});
