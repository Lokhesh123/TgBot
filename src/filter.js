/**
 * Text normalisation + banned-word matching.
 *
 * Handles Latin (English / romanised Tamil) and Tamil script, and is tolerant
 * of the usual evasion tricks: casing, repeated letters, leetspeak, zero-width
 * characters, and separators sprinkled inside a word (f.u.c.k, f u c k).
 */

// Soft hyphen, zero-width space/joiners, RTL/LTR marks, variation selectors, BOM
const INVISIBLE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufe00-\ufe0f\ufeff]/g;

const LEET = {
  0: 'o',
  1: 'i',
  3: 'e',
  4: 'a',
  5: 's',
  6: 'g',
  7: 't',
  8: 'b',
  9: 'g',
  '@': 'a',
  $: 's',
  '!': 'i',
  '|': 'i',
};

/** Anything that is not a letter or a number counts as a separator. */
const SEP = '[^\\p{L}\\p{N}]';
const NOT_WORD = '[\\p{L}\\p{N}]';

/**
 * Normalise text for matching. Applied identically to the message and to every
 * banned word, so both sides end up in the same shape.
 */
export function normalize(text = '') {
  let out = String(text).normalize('NFKC').replace(INVISIBLE, '').toLowerCase();

  // Leetspeak -> letters, so "f4ck" and "sh1t" normalise to the real word.
  out = out.replace(/[013456789@$!|]/g, (c) => LEET[c] ?? c);

  return out;
}

/**
 * Words that legitimately contain (or nearly contain) a banned word once
 * repeated letters are tolerated. Always allowed; merged with MOD_WHITELIST.
 */
export const SAFE_WORDS = [
  'shiitake',
  'assassin',
  'assassinate',
  'assessment',
  'classic',
  'cocktail',
  'cockpit',
  'cockroach',
  'peacock',
  'scunthorpe',
  'penistone',
  'analysis',
  'analyst',
  'therapist',
  'dickens',
  'dickinson',
  'titan',
  'titanium',
  'constitution',
  'document',
];

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Turn one banned word into a Unicode-aware, evasion-tolerant regex source.
 *  - whole-word only, so "class" never trips "ass"
 *  - "*" is a wildcard for a run of letters/digits
 *  - up to 2 separator characters are tolerated between letters
 */
function toPattern(word) {
  /** @type {{src: string, glue: boolean}[]} parts; glue = may take separators around it */
  const parts = [];

  for (const ch of [...normalize(word)]) {
    if (ch === '*') parts.push({ src: `${NOT_WORD}*`, glue: false });
    else if (/\s/.test(ch)) parts.push({ src: `${SEP}+`, glue: false }); // space inside a phrase
    // "x+" absorbs repeated letters ("fuuuck") without mangling the text we
    // search, so "ass" still needs two s's and never matches a plain "as".
    else parts.push({ src: `${escapeRe(ch)}+`, glue: true });
  }

  // Allow a couple of separator characters between letters, so "f.u.c.k",
  // "f-u-c-k" and "f u c k" all match — but never around a wildcard or space.
  let body = '';
  for (let i = 0; i < parts.length; i++) {
    if (i > 0 && parts[i - 1].glue && parts[i].glue) body += `${SEP}{0,2}`;
    body += parts[i].src;
  }

  return `(?<!${NOT_WORD})(?:${body})(?!${NOT_WORD})`;
}

export class WordFilter {
  #entries = [];
  #regexes = [];
  #safeRe = null;

  /**
   * @param {({word: string, severity: number}|string)[]} words
   * @param {string[]} whitelist extra words that are always allowed
   */
  constructor(words = [], whitelist = []) {
    this.load(words, whitelist);
  }

  load(words = [], whitelist = []) {
    this.#entries = [];
    this.#regexes = [];

    // Whitelisted terms are blanked out of the text before matching, so a safe
    // word can shield a banned substring ("shiitake" vs "shit*").
    const safe = [...SAFE_WORDS, ...whitelist].filter(Boolean);
    this.#safeRe = safe.length
      ? new RegExp(safe.map((w) => toPattern(w)).join('|'), 'giu')
      : null;
    const banned = new Set(safe.map((w) => normalize(w)));

    for (const entry of words) {
      const word = typeof entry === 'string' ? entry : entry.word;
      const severity = typeof entry === 'string' ? 1 : (entry.severity ?? 1);
      if (!word?.trim()) continue;
      if (banned.has(normalize(word))) continue; // explicitly whitelisted
      try {
        this.#regexes.push(new RegExp(toPattern(word), 'iu'));
        this.#entries.push({ word, severity });
      } catch (err) {
        // A malformed custom word must never take the bot down.
        console.warn(`[filter] skipping invalid word "${word}": ${err.message}`);
      }
    }
    return this.size;
  }

  get size() {
    return this.#entries.length;
  }

  /** Normalise and blank out whitelisted terms. */
  #prepare(text) {
    const out = normalize(text ?? '');
    if (!out || !this.#safeRe) return out;
    this.#safeRe.lastIndex = 0;
    return out.replace(this.#safeRe, (m) => ' '.repeat(m.length));
  }

  /**
   * @returns {{word: string, severity: number}|null} the first banned word found
   */
  check(text) {
    if (!text || !this.#entries.length) return null;
    const haystack = this.#prepare(text);
    if (!haystack.trim()) return null;

    for (let i = 0; i < this.#regexes.length; i++) {
      if (this.#regexes[i].test(haystack)) return this.#entries[i];
    }
    return null;
  }

  /** Every banned word present in the text — used by /filtertest. */
  checkAll(text) {
    const haystack = this.#prepare(text);
    const hits = [];
    for (let i = 0; i < this.#regexes.length; i++) {
      if (this.#regexes[i].test(haystack)) hits.push(this.#entries[i]);
    }
    return hits;
  }
}
