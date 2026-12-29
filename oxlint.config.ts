import { defineConfig } from "oxlint";
import core from "ultracite/oxlint/core";
import react from "ultracite/oxlint/react";

export default defineConfig({
  env: core.env,
  extends: [core, react],
  ignorePatterns: core.ignorePatterns,
  overrides: [
    {
      files: ["src/**/*.tsx"],
      rules: {
        "unicorn/filename-case": "off",
      },
    },
    {
      files: ["src/App.tsx"],
      rules: {
        "react/no-danger": "off",
      },
    },
    {
      files: ["worker/env.ts"],
      rules: {
        "typescript/no-empty-interface": "off",
        "typescript/no-empty-object-type": "off",
        "typescript/no-namespace": "off",
      },
    },
  ],
});
