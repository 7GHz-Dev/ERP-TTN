import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 60000,
  workers: 1,
  use: { baseURL: 'http://localhost:4173', locale: 'th-TH', timezoneId: 'Asia/Bangkok' },
  webServer: { command: 'node scripts/dev-server.mjs', url: 'http://localhost:4173/', reuseExistingServer: true },
});
