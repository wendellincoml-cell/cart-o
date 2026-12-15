import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./test/e2e",
  testMatch: "**/*.spec.js",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:3018",
    browserName: "chromium"
  },
  webServer: {
    command: "node server.js",
    url: "http://127.0.0.1:3018/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      PORT: "3018",
      SEED_DEMO_DATA: "true",
      SEED_DEMO_PASSWORD: process.env.SEED_DEMO_PASSWORD,
      NODE_ENV: "test"
    }
  }
});
