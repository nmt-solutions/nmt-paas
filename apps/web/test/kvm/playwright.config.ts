import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: ".",
  testMatch: "execution.kvm.ts",
  workers: 1,
  retries: 0,
  outputDir: "../../.next/kvm-results",
});
