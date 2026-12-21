import { defineConfig } from '@playwright/test';

// The end-to-end tests drive a real browser against a running Mixer that has
// Studio embedded. They do not start one: see e2e/README.md.
//
//   FLUXRIG_STUDIO_URL   where the Mixer listens (default http://localhost:8090)
//   FLUXRIG_API_TOKEN     its api.auth_token
//   PW_CHANNEL            a browser channel, such as "chrome", when the
//                         Playwright browsers are not installed
export default defineConfig({
  testDir: 'e2e',
  testMatch: '*.e2e.ts',
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  outputDir: 'e2e/results',
  use: {
    baseURL: process.env.FLUXRIG_STUDIO_URL ?? 'http://localhost:8090',
    channel: process.env.PW_CHANNEL || undefined,
    screenshot: 'only-on-failure',
  },
});
