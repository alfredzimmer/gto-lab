import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests of the study page in a real browser: the threaded WASM
 * solver, the COOP/COEP headers it needs, the flop dialogs and the solve
 * flow. They run against a production build (`pnpm build` first):
 *   pnpm build && pnpm test:e2e
 * Needs `pnpm exec playwright install chromium` once, or PW_CHROME=1 to use
 * the installed Google Chrome.
 */
export default defineConfig({
  testDir: "e2e",
  outputDir: "e2e/results",
  timeout: 180_000,
  expect: { timeout: 20_000 },
  fullyParallel: false,
  workers: 1, // each solve uses every core
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [["github"], ["list"]] : "list",
  use: {
    baseURL: "http://localhost:3100",
    trace: "retain-on-failure",
    viewport: { width: 1500, height: 900 },
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1500, height: 900 },
        // PW_CHROME=1 uses the installed Chrome instead of Playwright's download.
        ...(process.env.PW_CHROME ? { channel: "chrome" } : {}),
      },
    },
  ],
  webServer: {
    command: "pnpm exec next start -p 3100",
    url: "http://localhost:3100",
    reuseExistingServer: !process.env.CI,
    timeout: 60_000,
  },
});
