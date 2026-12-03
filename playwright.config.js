// End-to-end smoke tests: the real server, started in fixture mode, driven through a real browser.
//
// Fixture mode (see Services/FixtureHttpHandler.cs) answers every Steam and Skinport request from
// the files under fixtures/, so this needs no Steam accounts, no network, and gives the same
// inventory on every run - which is what lets the tests pin exact counts and hold budgets.
const { defineConfig, devices } = require('@playwright/test');

const PORT = 5199;

module.exports = defineConfig({
  testDir: 'e2e',
  // One server, one inventory, and the tests only read it: safe to run side by side.
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
  ],
  webServer: {
    command: 'npm run dev:fixtures',
    url: `http://127.0.0.1:${PORT}/health`,
    // Locally, a fixture server already running (npm run dev:fixtures) is used as it is.
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
    // Asked to stop rather than killed, so the server removes its scratch database on the way out.
    // (One that is killed anyway is cleared up by the next fixture server to start.)
    gracefulShutdown: { signal: 'SIGTERM', timeout: 5_000 },
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
