import { defineConfig } from '@playwright/test'

const PORT = Number(process.env.E2E_PORT) || 5199

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  // Each test opens a full Leaflet page against the Vite dev server. More
  // workers than this starve the dev server and cause navigation timeouts.
  workers: 3,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    // The dev server is required: the map handle (window.__campscoutMap) only
    // exists in dev builds.
    command: `npm run dev -- --port ${PORT} --strictPort`,
    url: `http://localhost:${PORT}`,
    reuseExistingServer: true,
    timeout: 60_000,
  },
})
