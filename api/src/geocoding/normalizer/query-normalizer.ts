/**
 * Query clean-up before searching. Only spelling-level changes that cannot change which place is
 * meant: Unicode form, digits, invisible characters, house-number markers and a short list of
 * abbreviations that are unambiguous in Cambodian addresses.
 */
const KHMER_DIGITS = '០១២៣៤៥៦៧៨៩';
const ZERO_WIDTH = /[​-‍⁠﻿]/g;
const KHMER = /[ក-៿᧠-᧿]/;

/** Whole-word abbreviations (case-insensitive) → the name used in OSM. */
export const ALIASES: [RegExp, string][] = [
  [/(^|[\s,])p\.?\s?p\.?(?=$|[\s,])/giu, '$1Phnom Penh'],
  [/(^|[\s,])shv(?=$|[\s,])/giu, '$1Sihanoukville'],
  [/(^|[\s,])ភ\.?ព\.?(?=$|[\s,])/gu, '$1ភ្នំពេញ']
];

export function isKhmer(text: string): boolean {
  return KHMER.test(text);
}

export function khmerDigitsToAscii(text: string): string {
  return text.replace(/[០-៩]/g, d => String(KHMER_DIGITS.indexOf(d)));
}

export function normalizeQuery(input: string): string {
  let q = khmerDigitsToAscii(input.normalize('NFC').replace(ZERO_WIDTH, ''));
  // House-number markers: "ផ្ទះលេខ 12", "# 12", "No. 12" → "12". The number itself stays.
  q = q.replace(/ផ្ទះ\s*លេខ\s*/gu, ' ').replace(/#\s*(?=\d)/g, ' ').replace(/(^|\s)no\.?\s*(?=\d)/giu, '$1');
  // "St. 130", "st130" → "Street 130" (how OSM names numbered streets).
  q = q.replace(/(^|[\s,])st\.?\s*(?=\d)/giu, '$1Street ');
  for (const [pattern, replacement] of ALIASES) q = q.replace(pattern, replacement);
  return q.replace(/\s+/g, ' ').trim();
}

/**
 * The name to show in `lang`, from OSM name tags. `name` is used when it is in the requested
 * script; otherwise the other language's tag, then `name`. Never transliterated or translated.
 */
export function pickName(names: Record<string, string | undefined> | null | undefined, lang: 'km' | 'en'): string | null {
  if (!names) return null;
  const base = names['name'];
  if (lang === 'km') {
    return names['name:km'] ?? (base && isKhmer(base) ? base : null) ?? base ?? names['name:en'] ?? null;
  }
  return names['name:en'] ?? (base && !isKhmer(base) ? base : null) ?? names['int_name'] ?? base ?? names['name:km'] ?? null;
}

/** The name in exactly this language (tagged, or `name` written in that script), else null. */
export function nameIn(names: Record<string, string | undefined> | null | undefined, lang: 'km' | 'en'): string | null {
  if (!names) return null;
  const base = names['name'];
  if (lang === 'km') return names['name:km'] ?? (base && isKhmer(base) ? base : null);
  return names['name:en'] ?? (base && !isKhmer(base) ? base : null);
}
