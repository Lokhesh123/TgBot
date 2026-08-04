import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, isAdmin } from '../config.js';
import { store } from '../db.js';
import { WordFilter } from '../filter.js';
import { detectLink } from '../links.js';
import { log } from '../logger.js';
import { escapeHtml, mention, sleep } from '../utils.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SEED_FILE = path.resolve(__dirname, '../data/badwords.txt');

export const filter = new WordFilter();

/** Parse badwords.txt -> [{ word, severity }] */
export function parseSeedFile(file = SEED_FILE) {
  if (!fs.existsSync(file)) return [];
  return fs
    .readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'))
    .map((line) =>
      line.startsWith('!')
        ? { word: line.slice(1).trim().toLowerCase(), severity: 2 }
        : { word: line.toLowerCase(), severity: 1 }
    )
    .filter((e) => e.word);
}

/** (Re)build the in-memory filter from the database. */
export function reloadFilter() {
  const n = filter.load(store.words(), config.modWhitelist);
  log.info(`word filter loaded with ${n} entries`);
  return n;
}

export function initModeration() {
  const seeded = store.seedWords(parseSeedFile());
  if (seeded) log.info(`seeded ${seeded} words from badwords.txt`);
  return reloadFilter();
}

// --- chat-admin cache, so we don't hit getChatAdministrators on every message
const adminCache = new Map(); // chatId -> { ids: Set, at: number }
const ADMIN_TTL = 5 * 60 * 1000;

async function isChatAdmin(ctx, chatId, userId) {
  const hit = adminCache.get(chatId);
  if (hit && Date.now() - hit.at < ADMIN_TTL) return hit.ids.has(userId);
  try {
    const admins = await ctx.api.getChatAdministrators(chatId);
    const ids = new Set(admins.map((a) => a.user.id));
    adminCache.set(chatId, { ids, at: Date.now() });
    return ids.has(userId);
  } catch (err) {
    log.debug(`getChatAdministrators failed for ${chatId}: ${err.message}`);
    return false;
  }
}

/** Post a notice that deletes itself after NOTICE_SECONDS. */
async function tempNotice(ctx, text) {
  try {
    const msg = await ctx.reply(text, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
    if (config.noticeSeconds > 0) {
      setTimeout(() => {
        ctx.api.deleteMessage(ctx.chat.id, msg.message_id).catch(() => {});
      }, config.noticeSeconds * 1000).unref?.();
    }
    return msg;
  } catch (err) {
    log.debug(`notice failed: ${err.message}`);
    return null;
  }
}

async function notifyAdmins(ctx, { user, chat, word, severity, text, action, count }) {
  if (!config.modLogChat) return;
  const body =
    `🛡 <b>Violation</b>\n` +
    `Chat: ${escapeHtml(chat.title ?? chat.id)} (<code>${chat.id}</code>)\n` +
    `User: ${mention(user)} ${user.username ? `@${escapeHtml(user.username)}` : ''} (<code>${user.id}</code>)\n` +
    `Word: <code>${escapeHtml(word)}</code>${severity >= 2 ? ' ⚠️ <b>severe</b>' : ''}\n` +
    `Action: <b>${action}</b>${count ? ` (warning ${count})` : ''}\n` +
    `Message: <code>${escapeHtml(String(text).slice(0, 500))}</code>`;

  await ctx.api
    .sendMessage(config.modLogChat, body, { parse_mode: 'HTML', link_preview_options: { is_disabled: true } })
    .catch((err) => log.warn(`could not write to MOD_LOG_CHAT: ${err.message}`));
}

const fill = (tpl, vars) =>
  Object.entries(vars).reduce((s, [k, v]) => s.replaceAll(`{${k}}`, String(v)), tpl);

const MUTED = {
  can_send_messages: false,
  can_send_audios: false,
  can_send_documents: false,
  can_send_photos: false,
  can_send_videos: false,
  can_send_video_notes: false,
  can_send_voice_notes: false,
  can_send_polls: false,
  can_send_other_messages: false,
  can_add_web_page_previews: false,
};

const vars = (user, count) => ({
  mention: mention(user),
  name: escapeHtml(user.first_name ?? ''),
  count,
  limit: config.warnMuteAt,
  minutes: config.muteMinutes,
});

async function banNow(ctx, user, chat, count = 0) {
  try {
    await ctx.api.banChatMember(chat.id, user.id);
    await tempNotice(ctx, fill(config.banText, vars(user, count)));
    store.clearWarnings(chat.id, user.id);
    return 'banned';
  } catch (err) {
    log.warn(`ban failed for ${user.id}: ${err.message} (does the bot have "Ban users"?)`);
    return null;
  }
}

async function muteNow(ctx, user, chat, count = 0) {
  try {
    await ctx.api.restrictChatMember(chat.id, user.id, MUTED, {
      until_date: Math.floor(Date.now() / 1000) + config.muteMinutes * 60,
    });
    await tempNotice(ctx, fill(config.muteText, vars(user, count)));
    return 'muted';
  } catch (err) {
    log.warn(`mute failed for ${user.id}: ${err.message} (does the bot have "Restrict members"?)`);
    return null;
  }
}

/** Walk the warning ladder: warn -> mute -> ban. */
async function punish(ctx, { user, chat, count, warnText = config.warnText }) {
  if (config.warnBanAt > 0 && count >= config.warnBanAt) {
    const done = await banNow(ctx, user, chat, count);
    if (done) return done;
  }
  if (config.warnMuteAt > 0 && count >= config.warnMuteAt) {
    const done = await muteNow(ctx, user, chat, count);
    if (done) return done;
  }
  await tempNotice(ctx, fill(warnText, vars(user, count)));
  return 'warned';
}

async function handleMessage(ctx) {
  if (!config.modEnabled) return;

  const msg = ctx.message ?? ctx.editedMessage;
  const chat = ctx.chat;
  const user = ctx.from;
  if (!msg || !user || user.is_bot) return;
  if (chat.type === 'private') return;
  if (config.modChats.size && !config.modChats.has(chat.id)) return;

  // Never moderate the bot owner / configured admins
  if (isAdmin(user.id)) return;
  if (config.modExemptAdmins && (await isChatAdmin(ctx, chat.id, user.id))) return;

  const haystack = [
    msg.text,
    msg.caption,
    msg.poll?.question,
    ...(msg.poll?.options?.map((o) => o.text) ?? []),
    config.modCheckNames ? `${user.first_name ?? ''} ${user.last_name ?? ''} ${user.username ?? ''}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  let hit = filter.check(haystack);
  let warnText = config.warnText;

  // No banned word — check for links, which share the same warning ladder.
  if (!hit && config.linkFilter) {
    const link = detectLink(msg, {
      allowDomains: config.linkAllowDomains,
      blockUsernames: config.linkBlockUsernames,
      blockForwards: config.linkBlockForwards,
    });
    if (link) {
      hit = { word: link.kind === 'forward' ? 'forwarded post' : link.kind, severity: 1, detail: link.detail };
      warnText = config.linkWarnText;
    }
  }

  if (!hit) return;

  // 1. Delete the offending message
  let deleted = true;
  try {
    await ctx.api.deleteMessage(chat.id, msg.message_id);
  } catch (err) {
    deleted = false;
    log.warn(
      `could not delete message in "${chat.title}": ${err.message} ` +
        `(is the bot an admin with "Delete messages"?)`
    );
  }

  // 2. Decide the punishment
  const decay = config.warnResetDays * 86400000;
  let action = deleted ? 'deleted' : 'warned';
  let count = 0;

  if (hit.severity >= 2 && config.severeAction !== 'warn') {
    // Severe word: act immediately, no warning ladder.
    count = store.bumpWarning(chat.id, user.id, decay);
    if (config.severeAction === 'ban') action = (await banNow(ctx, user, chat, count)) ?? action;
    else if (config.severeAction === 'mute') action = (await muteNow(ctx, user, chat, count)) ?? action;
    // 'delete' -> nothing further, the message is already gone
  } else {
    count = store.bumpWarning(chat.id, user.id, decay);
    action = await punish(ctx, { user, chat, count, warnText });
  }

  // 3. Record + notify
  store.logViolation({
    chat,
    user,
    word: hit.word,
    severity: hit.severity,
    excerpt: haystack,
    detail: hit.detail ?? null,
    action,
  });
  await notifyAdmins(ctx, {
    user,
    chat,
    word: hit.detail ? `${hit.word} — ${hit.detail}` : hit.word,
    severity: hit.severity,
    text: haystack || '(no text)',
    action,
    count,
  });

  log.info(
    `${action} ${user.first_name} (${user.id}) in "${chat.title}" — matched "${hit.word}"` +
      (hit.detail ? ` (${hit.detail})` : '') +
      (count ? ` [warning ${count}]` : '')
  );
}

export function registerModeration(bot) {
  // Commands are handled elsewhere; skip them so /addword isn't self-censored.
  bot.on('message', async (ctx, next) => {
    if (ctx.message.text?.startsWith('/')) return next();
    await handleMessage(ctx);
    return next();
  });

  bot.on('edited_message', (ctx) => handleMessage(ctx));

  // Refresh the admin cache when the bot's own status changes
  bot.on('my_chat_member', (ctx) => {
    adminCache.delete(ctx.chat.id);
  });
}

export { sleep };
