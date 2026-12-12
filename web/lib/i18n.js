// Tiny i18n: dictionaries are flat JSON keyed by dotted paths, with {name}
// placeholders. The language is remembered per browser. Without a choice yet
// it is the server's language option (add-on: language), when one was set,
// then the browser's own preference, with Czech as the last fallback.

export const LANGS = ["cs", "en", "pl"];
const LOCALES = { cs: "cs-CZ", en: "en-GB", pl: "pl-PL" };

let dict = {};
let lang = "cs";

async function serverLang() {
  try {
    const res = await fetch("api/version", { cache: "no-cache" });
    const { lang: l } = await res.json();
    return LANGS.includes(l) ? l : null;
  } catch { return null; }
}

function browserLang() {
  const l = navigator.language?.slice(0, 2);
  return LANGS.includes(l) ? l : "cs";
}

export async function initI18n() {
  const saved = localStorage.getItem("lang");
  lang = LANGS.includes(saved) ? saved : (await serverLang()) || browserLang();
  await load();
}

/** The language after this one, for the toggle button. */
export function nextLang() { return LANGS[(LANGS.indexOf(lang) + 1) % LANGS.length]; }

async function load() {
  const res = await fetch(`i18n/${lang}.json`, { cache: "no-cache" });
  dict = await res.json();
}

export function currentLang() { return lang; }

export function setLang(next) {
  lang = next;
  localStorage.setItem("lang", next);
  // Synchronous switch for the caller; the dictionary is small.
  const xhr = new XMLHttpRequest();
  xhr.open("GET", `i18n/${lang}.json`, false);
  xhr.send();
  dict = JSON.parse(xhr.responseText);
}

export function t(key, vars = {}) {
  let s = dict[key];
  if (s === undefined) return key;
  for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
  return s;
}

/** Locale for Intl formatting, from the UI language. */
export function locale() { return LOCALES[lang]; }
