import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: { baseURL: "http://localhost:3100" },
  webServer: {
    command: "npm run start",
    url: "http://localhost:3100/api/items",
    reuseExistingServer: true,
  },
});
