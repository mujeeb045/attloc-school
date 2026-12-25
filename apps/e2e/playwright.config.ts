import { defineConfig, devices } from '@playwright/test';

/* Browser tests of the web app against a real API and database (G3 automated tests). */
export default defineConfig({
  testDir: 'tests',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 60_000,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: 'http://localhost:5173',
    ...devices['Desktop Chrome'],
    screenshot: 'only-on-failure',
  },
  webServer: [
    {
      command: 'pnpm exec tsx server.ts',
      url: 'http://localhost:3000/health',
      reuseExistingServer: false,
      timeout: 120_000,
    },
    {
      command: 'pnpm --filter @attloc/web exec vite --port 5173 --strictPort',
      url: 'http://localhost:5173',
      reuseExistingServer: false,
      timeout: 120_000,
    },
  ],
});
