// The language and the look the page is shown in, and its words in each language. The words are written in Chinese
// in the code and looked up in the other languages' tables (en.ts); a page in Chinese uses them as they are.

import { EN } from './en';

export type Lang = 'zh' | 'en';
export type LangChoice = Lang | 'auto';
export type Look = 'light' | 'dark' | 'auto';

const LANG_KEY = 'akl-bus-lang';
const LOOK_KEY = 'akl-bus-look';
const TABLES: Record<Exclude<Lang, 'zh'>, Record<string, string>> = { en: EN };

function stored(key: string): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private browsing without storage: the choice lasts until the page is closed.
  }
}

/** The phone's language: WeChat's own setting first (its user agent says Language/zh_CN), then the system's. */
export function phoneLang(ua: string, langs: readonly string[]): Lang {
  const wx = /\bLanguage\/([A-Za-z]+)/.exec(ua);
  for (const l of wx ? [wx[1], ...langs] : langs) {
    const s = (l || '').toLowerCase();
    if (s.startsWith('zh')) return 'zh';
    if (s) return 'en';
  }
  return 'en';
}

export function langChoice(): LangChoice {
  const v = stored(LANG_KEY);
  return v === 'zh' || v === 'en' ? v : 'auto';
}

function resolve(): Lang {
  const c = langChoice();
  if (c !== 'auto') return c;
  // Outside a browser (the offline checks) the page's own language.
  if (!('document' in globalThis) || typeof navigator === 'undefined') return 'zh';
  return phoneLang(navigator.userAgent, navigator.languages?.length ? navigator.languages : [navigator.language]);
}

let lang: Lang = resolve();

export function currentLang(): Lang {
  return lang;
}

/** For the checks; the page itself changes language by reloading after saveLang. */
export function setLang(next: Lang): void {
  lang = next;
}

/** Keeps the choice for the next load; the page reloads, so every word and date is made again in the new language. */
export function saveLang(choice: LangChoice): void {
  store(LANG_KEY, choice === 'auto' ? null : choice);
}

/** BCP 47 tag for the page and for dates. */
export function locale(): string {
  return lang === 'zh' ? 'zh-CN' : 'en-NZ';
}

/**
 * Text in the current language. Placeholders are {name}; {name:one|many} picks a word by the number (English plurals).
 * A text missing from a table falls back to the Chinese (the checks list any that are).
 */
export function t(zh: string, params?: Record<string, string | number>): string {
  const text = lang === 'zh' ? zh : (TABLES[lang][zh] ?? zh);
  return params ? fill(text, params) : text;
}

/**
 * The same Chinese said of something else, where other languages need other words ("在 X 上车": board at X, or
 * boarded at X): the table's key is "context|text".
 */
export function tx(context: string, zh: string, params?: Record<string, string | number>): string {
  const text = lang === 'zh' ? zh : (TABLES[lang][context + '|' + zh] ?? zh);
  return params ? fill(text, params) : text;
}

export function fill(text: string, params: Record<string, string | number>): string {
  return text.replace(/\{(\w+)(?::([^|}]*)\|([^}]*))?\}/g, (all, key: string, one?: string, many?: string) => {
    const v = params[key];
    if (v === undefined) return all;
    return one === undefined ? String(v) : Number(v) === 1 ? one : (many ?? '');
  });
}

/** A list as the language writes it: 35、351 in Chinese, 35, 351 in English. */
export function list(items: string[]): string {
  return items.join(lang === 'zh' ? '、' : ', ');
}

/** Whether the place names and the Chinese names of stops are shown (they mean nothing to someone reading English). */
export function showChinese(): boolean {
  return lang === 'zh';
}

// ---- the look: the phone's own, or always light or always dark

export function lookChoice(): Look {
  const v = stored(LOOK_KEY);
  return v === 'light' || v === 'dark' ? v : 'auto';
}

export function saveLook(choice: Look): void {
  store(LOOK_KEY, choice === 'auto' ? null : choice);
}
