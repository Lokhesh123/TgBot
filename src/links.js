/**
 * Link detection for group messages.
 *
 * Telegram already parses real links into message entities, so those are the
 * primary signal. On top of that we look for obfuscated links ("example dot
 * com", "t . me / x", "example[.]com") which entities never catch.
 */

const TLDS = [
  'com', 'net', 'org', 'edu', 'gov', 'info', 'biz', 'io', 'co', 'me', 'tv', 'cc',
  'in', 'uk', 'us', 'ru', 'de', 'fr', 'nl', 'eu', 'ca', 'au', 'jp', 'cn', 'br',
  'xyz', 'club', 'shop', 'store', 'online', 'site', 'website', 'space', 'live',
  'app', 'dev', 'link', 'bio', 'page', 'blog', 'news', 'wiki', 'zone', 'world',
  'gg', 'ly', 'to', 'sh', 'st', 'ws', 'pw', 'top', 'vip', 'win', 'fun', 'icu',
  'tk', 'ml', 'ga', 'cf', 'gq', 'buzz', 'cyou', 'rest', 'quest', 'bet', 'casino',
];

const PROTOCOL = /\b(?:https?|ftp|tg):\/\/\S+/i;
const TELEGRAM = /\b(?:t|telegram|telesco)\.(?:me|pe|dog)\b|\bjoinchat\b|(?:^|\s)@?\+[A-Za-z0-9_-]{10,}/i;
const DOMAIN = new RegExp(`\\b[a-z0-9][a-z0-9-]{0,61}\\.(?:${TLDS.join('|')})\\b(?:[/?#]\\S*)?`, 'i');

/**
 * Undo the usual tricks for hiding a link from a filter:
 *   "example (dot) com" / "example [dot] com" / "example . com" -> example.com
 *   "t . me / abc"                                              -> t.me/abc
 */
export function deobfuscate(text = '') {
  return String(text)
    .replace(/\s*[([{<]\s*(?:dot|punkt|punto)\s*[)\]}>]\s*/gi, '.')
    .replace(/\s+(?:dot|d0t)\s+/gi, '.')
    .replace(/\s*\[\s*\.\s*\]\s*/g, '.')
    .replace(/\s*\.\s*/g, '.')
    .replace(/\s*\/\s*/g, '/')
    .replace(/\s*:\s*\/\//g, '://');
}

/** Domains the admin explicitly allows, e.g. their own channel. */
function isAllowed(value, allowDomains) {
  if (!allowDomains.length) return false;
  const host = String(value)
    .replace(/^[a-z]+:\/\//i, '')
    .split(/[/?#]/)[0]
    .toLowerCase()
    .replace(/^www\./, '');
  return allowDomains.some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * @returns {{kind: string, detail: string}|null}
 */
export function detectLink(msg, opts = {}) {
  const { allowDomains = [], blockUsernames = false, blockForwards = true } = opts;

  // A post auto-forwarded from the group's own linked channel is not spam.
  if (msg.is_automatic_forward) return null;

  if (blockForwards) {
    const origin = msg.forward_origin?.type;
    if (origin === 'channel' || origin === 'chat' || msg.forward_from_chat) {
      const name = msg.forward_origin?.chat?.title ?? msg.forward_from_chat?.title ?? 'a channel';
      return { kind: 'forward', detail: name };
    }
  }

  const text = msg.text ?? msg.caption ?? '';
  const entities = msg.entities ?? msg.caption_entities ?? [];

  // 1. Entities — what Telegram itself recognised as a link.
  for (const e of entities) {
    if (e.type === 'text_link') {
      if (!isAllowed(e.url, allowDomains)) return { kind: 'link', detail: e.url };
    } else if (e.type === 'url') {
      const raw = text.slice(e.offset, e.offset + e.length);
      if (!isAllowed(raw, allowDomains)) return { kind: 'link', detail: raw };
    } else if (e.type === 'email' && !allowDomains.length) {
      return { kind: 'link', detail: text.slice(e.offset, e.offset + e.length) };
    } else if (blockUsernames && e.type === 'mention') {
      return { kind: 'mention', detail: text.slice(e.offset, e.offset + e.length) };
    } else if (blockUsernames && e.type === 'text_mention') {
      return { kind: 'mention', detail: e.user?.username ?? String(e.user?.id ?? '') };
    }
  }

  // 2. Inline-keyboard buttons on a forwarded/copied message.
  for (const row of msg.reply_markup?.inline_keyboard ?? []) {
    for (const btn of row) {
      if (btn.url && !isAllowed(btn.url, allowDomains)) return { kind: 'link', detail: btn.url };
    }
  }

  // 3. Obfuscated links that produce no entity at all.
  if (text) {
    const clean = deobfuscate(text);
    for (const re of [PROTOCOL, TELEGRAM, DOMAIN]) {
      const m = clean.match(re);
      if (m && !isAllowed(m[0], allowDomains)) return { kind: 'link', detail: m[0].trim() };
    }
  }

  return null;
}
