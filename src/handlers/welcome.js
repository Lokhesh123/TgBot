import { InlineKeyboard } from 'grammy';
import { config } from '../config.js';
import { store } from '../db.js';
import { log } from '../logger.js';
import { escapeHtml, fullName, mention } from '../utils.js';

const LEFT = new Set(['left', 'kicked']);
const JOINED = new Set(['member', 'administrator', 'creator', 'restricted']);

/**
 * Parse a button spec into an InlineKeyboard.
 *
 *   Rules - https://example.com/rules | Channel - https://t.me/mychannel
 *   Support - https://t.me/support
 *
 * One row per line, buttons in a row separated by "|", label and URL by " - ".
 */
export function parseButtons(spec) {
  if (!spec?.trim()) return undefined;

  const rows = [];
  for (const line of spec.split(/\r?\n/)) {
    const row = [];
    for (const cell of line.split('|')) {
      const m = cell.trim().match(/^(.+?)\s+-\s+(https?:\/\/\S+|tg:\/\/\S+)$/i);
      if (m) row.push({ text: m[1].trim(), url: m[2].trim() });
    }
    if (row.length) rows.push(row.slice(0, 8)); // Telegram caps a row at 8
  }
  // Built directly so we never emit a trailing empty row.
  return rows.length ? InlineKeyboard.from(rows) : undefined;
}

/** Human-readable validation for /setwelcomebuttons. */
export function describeButtons(spec) {
  const bad = [];
  for (const line of (spec ?? '').split(/\r?\n/)) {
    for (const cell of line.split('|')) {
      const t = cell.trim();
      if (t && !/^(.+?)\s+-\s+(https?:\/\/\S+|tg:\/\/\S+)$/i.test(t)) bad.push(t);
    }
  }
  return bad;
}

/** Strip HTML tags for the popup, which is plain text only. */
export function stripHtml(html = '') {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .trim();
}

/** Telegram's callback popup is capped at 200 characters. */
export const ALERT_LIMIT = 200;

/** Rules for a chat: the ones set with /setrules, else DEFAULT_RULES from .env. */
export function rulesFor(chatId) {
  return store.rules(chatId)?.trim() || config.defaultRules.trim() || null;
}

/**
 * Buttons for a chat: the admin's configured URL buttons, plus a Rules button
 * on its own row whenever rules have been set for that chat.
 */
export function buildKeyboard(chatId) {
  const settings = store.settings(chatId);
  const kb = parseButtons(settings?.buttons ?? config.groupWelcomeButtons);
  const rows = kb ? kb.inline_keyboard.map((r) => [...r]) : [];

  if (rulesFor(chatId)) {
    rows.push([{ text: config.rulesButtonText, callback_data: `rules:${chatId}` }]);
  }
  return rows.length ? InlineKeyboard.from(rows) : undefined;
}

export function welcomeTemplate(chatId) {
  const s = store.settings(chatId);
  if (s && s.enabled === 0) return null;
  return s?.welcome_text?.trim() || config.groupWelcomeText || null;
}

export function renderWelcome(template, { user, chat, count }) {
  return template
    .replaceAll('{mention}', mention(user))
    .replaceAll('{name}', escapeHtml(fullName(user)))
    .replaceAll('{username}', user.username ? `@${escapeHtml(user.username)}` : escapeHtml(fullName(user)))
    .replaceAll('{chat}', escapeHtml(chat.title ?? 'the chat'))
    .replaceAll('{id}', String(user.id))
    .replaceAll('{count}', count == null ? '' : String(count));
}

/** Post the group welcome for a newly joined member. */
export async function sendWelcome(ctx, user, chat) {
  const template = welcomeTemplate(chat.id);
  if (!template) return null;

  let count = null;
  if (template.includes('{count}')) {
    count = await ctx.api.getChatMemberCount(chat.id).catch(() => null);
  }

  const settings = store.settings(chat.id);
  const keyboard = buildKeyboard(chat.id);

  // Remove the previous welcome so the chat doesn't fill up with them.
  if (config.welcomeCleanOld && settings?.last_msg_id) {
    await ctx.api.deleteMessage(chat.id, settings.last_msg_id).catch(() => {});
  }

  let msg;
  try {
    msg = await ctx.api.sendMessage(chat.id, renderWelcome(template, { user, chat, count }), {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
      reply_markup: keyboard,
    });
  } catch (err) {
    log.warn(`group welcome failed in "${chat.title}": ${err.message}`);
    return null;
  }

  store.setLastWelcome(chat.id, msg.message_id);
  log.info(`welcomed ${fullName(user)} (${user.id}) in "${chat.title}"`);

  // Optional timed self-destruct, on top of the clean-on-next-join behaviour.
  if (config.welcomeDeleteSeconds > 0) {
    setTimeout(() => {
      ctx.api.deleteMessage(chat.id, msg.message_id).catch(() => {});
    }, config.welcomeDeleteSeconds * 1000).unref?.();
  }

  return msg;
}

/**
 * Deliver the rules to whoever tapped the button.
 *  - short rules  -> instant popup, nothing added to the chat
 *  - long rules   -> DM, so the group stays clean
 *  - DM blocked   -> open the bot via a deep link, which then sends them
 */
async function serveRules(ctx, chatId) {
  const rules = rulesFor(chatId);
  if (!rules?.trim()) {
    return ctx.answerCallbackQuery({ text: 'No rules have been set for this chat yet.', show_alert: true });
  }

  const plain = stripHtml(rules);
  if (plain.length <= ALERT_LIMIT) {
    return ctx.answerCallbackQuery({ text: plain, show_alert: true });
  }

  const title = ctx.chat?.title ?? 'the group';
  try {
    await ctx.api.sendMessage(ctx.from.id, `📜 <b>Rules of ${escapeHtml(title)}</b>\n\n${rules}`, {
      parse_mode: 'HTML',
      link_preview_options: { is_disabled: true },
    });
    return ctx.answerCallbackQuery({ text: '📩 The rules have been sent to your DM.' });
  } catch {
    // The user has never started the bot, so we cannot DM them yet. Send them
    // to the bot with a payload; /start picks it up and delivers the rules.
    return ctx.answerCallbackQuery({
      url: `https://t.me/${ctx.me.username}?start=rules_${String(chatId).replace('-', 'n')}`,
    });
  }
}

export function registerRules(bot) {
  bot.callbackQuery(/^rules:(-?\d+)$/, async (ctx) => {
    await serveRules(ctx, Number(ctx.match[1])).catch((err) => log.warn(`rules button: ${err.message}`));
  });

  // Deep link from the fallback above: /start rules_n1001234567890
  bot.command('start', async (ctx, next) => {
    const m = ctx.match?.trim().match(/^rules_(n?)(\d+)$/);
    if (!m) return next();

    const chatId = Number(`${m[1] ? '-' : ''}${m[2]}`);
    const rules = rulesFor(chatId);
    await ctx.reply(
      rules ? `📜 <b>Rules</b>\n\n${rules}` : 'No rules have been set for that chat yet.',
      { parse_mode: 'HTML', link_preview_options: { is_disabled: true } }
    );
  });
}

export function registerWelcome(bot) {
  // Fires when a user actually joins — covers bot-approved requests, requests
  // approved manually by another admin, and normal invite-link joins.
  bot.on('chat_member', async (ctx) => {
    const upd = ctx.chatMember;
    const user = upd.new_chat_member.user;
    if (user.is_bot) return;

    const was = upd.old_chat_member.status;
    const now = upd.new_chat_member.status;
    if (!LEFT.has(was) || !JOINED.has(now)) return; // not a fresh join
    if (config.allowedChats.size && !config.allowedChats.has(ctx.chat.id)) return;

    await sendWelcome(ctx, user, ctx.chat);
  });
}
