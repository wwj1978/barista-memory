/**
 * The languages receipts, captions and the web UI speak. One place, so a
 * fourth language is a dictionary and a table row, not a hunt for `=== "cs"`.
 */
export type Lang = "cs" | "en" | "pl";

export const LANGS: readonly Lang[] = ["cs", "en", "pl"];

/** Anything else (an unset option, a typo, a language we do not have) falls back. */
export function asLang(value: unknown, fallback: Lang): Lang {
  return LANGS.includes(value as Lang) ? (value as Lang) : fallback;
}

/** Locale for Intl formatting. */
export const LOCALE: Record<Lang, string> = { cs: "cs-CZ", en: "en-GB", pl: "pl-PL" };

/** The language's name in English, for prompts. */
export const LANG_NAME: Record<Lang, string> = { cs: "Czech", en: "English", pl: "Polish" };
