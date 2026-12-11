import { defineConfig } from "oxlint";

export default defineConfig({
  categories: { correctness: "error", suspicious: "warn" },
  rules: {
    "typescript/consistent-type-definitions": ["error", "type"],
    "func-style": ["error", "expression"],
  },
  ignorePatterns: ["data/**"],
});
