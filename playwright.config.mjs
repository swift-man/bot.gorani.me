import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4393';

export default defineConfig({
  testDir: './e2e',
  outputDir: './node_modules/.cache/playwright-results',
  use: { baseURL, serviceWorkers: 'block', trace: 'retain-on-failure' },
  webServer: {
    command: 'npm run preview -- --host 127.0.0.1 --port 4393',
    url: baseURL,
  },
});
