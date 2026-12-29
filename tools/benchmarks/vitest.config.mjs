import codspeedPlugin from "@codspeed/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [codspeedPlugin()],
  test: {
    environment: "node",
    // CPU simulation runs code many times slower than native.
    testTimeout: 15 * 60 * 1000,
    // Run the package sources as native ES modules. Vite's module runner turns
    // every cross-module binding into a getter, which adds a cost to calls
    // that do not have it in a Meteor app. meteor-env.js resolves the imports.
    experimental: { viteModuleRunner: false },
  },
});
