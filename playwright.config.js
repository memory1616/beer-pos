const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: 'tests/visual',
  testMatch: '**/*.visual.js',
  timeout: 180000,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:3037',
    ignoreHTTPSErrors: true,
  },
  webServer: {
    command: 'node scripts/visual/serve.js',
    url: 'http://127.0.0.1:3037/login',
    timeout: 180000,
    reuseExistingServer: false,
  },
});
