/**
 * Central brand configuration.
 *
 * "FIND" is a working name. Every user-visible occurrence of the product
 * name, wordmark and default metadata must read from here so the brand can be
 * replaced in one place.
 */
export const BRAND = {
  /** Product name used in titles, metadata and the OpenAPI document. */
  name: "FIND",
  /** Wordmark text rendered by the Logo component (lower-case by design). */
  wordmark: "find",
  /** Accent glyph that follows the wordmark. */
  wordmarkAccent: ".",
} as const;

export type Brand = typeof BRAND;
