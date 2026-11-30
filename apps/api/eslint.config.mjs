import base from "@find/config/eslint";

export default [
  ...base,
  {
    // NestJS dependency injection relies on runtime class references in constructor
    // parameters (emitDecoratorMetadata); type-only imports would break injection.
    files: ["src/**/*.ts"],
    rules: { "@typescript-eslint/consistent-type-imports": "off" },
  },
];
