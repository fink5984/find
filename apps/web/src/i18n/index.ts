import { type Locale } from "./config";
import { en } from "./dictionaries/en";
import { he, type Dictionary } from "./dictionaries/he";

const DICTIONARIES: Record<Locale, Dictionary> = { he, en };

export function getDictionary(locale: Locale): Dictionary {
  return DICTIONARIES[locale];
}

export type { Dictionary };
export * from "./config";
