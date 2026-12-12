import { defineConfig } from "oxlint";

const featureImport =
  "Features never import another feature: duplicate the code, or merge the features if they belong together.";

export default defineConfig({
  categories: { correctness: "error", suspicious: "warn" },
  rules: {
    "typescript/consistent-type-definitions": ["error", "type"],
    "func-style": ["error", "expression"],
    // `_` marks intentionally unused bindings, e.g. `await using _x = ...` held only for disposal.
    "no-underscore-dangle": "off",
  },
  // Vertical slices: only src/bin/ and config.ts import features. The regex engine has no lookahead.
  overrides: [
    {
      files: ["src/features/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [
              { regex: String.raw`^\.\./[^.]`, message: featureImport },
              { regex: String.raw`^\.\./\.\./features/`, message: featureImport },
              { regex: String.raw`^\.\./\.\./(bin/|[^/]+$)`, message: "Features never import the entry points." },
            ],
          },
        ],
      },
    },
    {
      files: ["src/shared/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          { patterns: [{ regex: String.raw`^\.\./`, message: "src/shared/ imports nothing outside itself." }] },
        ],
      },
    },
    {
      files: ["src/bin/**/*.ts"],
      rules: {
        "no-restricted-imports": [
          "error",
          {
            patterns: [{ regex: String.raw`^\./`, message: "Each entry point stands alone: share through features." }],
          },
        ],
      },
    },
  ],
  ignorePatterns: ["data/**"],
});
