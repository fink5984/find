// Shared flat ESLint config for all FIND workspaces.
import js from "@eslint/js";
import tseslint from "typescript-eslint";
import globals from "globals";

export const ignores = {
  ignores: ["**/dist/**", "**/.next/**", "**/node_modules/**", "**/generated/**", "**/coverage/**", "**/playwright-report/**", "**/test-results/**", "**/next-env.d.ts"],
};

/** @type {import("typescript-eslint").ConfigArray} */
export const base = tseslint.config(
  ignores,
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: { globals: { ...globals.node } },
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_" }],
      "@typescript-eslint/consistent-type-imports": ["error", { fixStyle: "inline-type-imports" }],
      "no-console": ["error", { allow: ["warn", "error"] }],
      eqeqeq: ["error", "smart"],
    },
  },
);

export default base;

/** Adds browser globals for React/TSX source. */
export const browser = {
  files: ["**/*.tsx"],
  languageOptions: { globals: { ...globals.browser } },
};
