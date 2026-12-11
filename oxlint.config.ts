import { defineConfig } from "oxlint";

export default defineConfig({
  categories: { correctness: "error", suspicious: "warn" },
  rules: {
    "typescript/consistent-type-definitions": ["error", "type"],
    "func-style": ["error", "expression"],
    // `_` marks intentionally unused bindings, e.g. `await using _x = ...` held only for disposal.
    "no-underscore-dangle": "off",
  },
  ignorePatterns: ["data/**"],
});
