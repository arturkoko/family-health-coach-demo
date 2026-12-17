import { defineConfig, devices } from '@playwright/test'

export default defineConfig({
  testDir: 'tests/e2e',
  fullyParallel: false,
  use: {
    ...devices['iPhone 13'],
    browserName: 'chromium',
    defaultBrowserType: 'chromium',
    baseURL: 'http://127.0.0.1:3000',
    launchOptions: {
      executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream'],
    },
  },
  webServer: {
    command: process.env.CI ? 'npm start -- --hostname 127.0.0.1' : 'npm run dev -- --hostname 127.0.0.1',
    url: 'http://127.0.0.1:3000',
    reuseExistingServer: !process.env.CI,
  },
})
