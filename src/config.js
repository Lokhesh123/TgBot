import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');

const csv = (v = '') =>
  String(v)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

const bool = (v, fallback = false) => {
  if (v === undefined || v === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).trim().toLowerCase());
};

const int = (v, fallback = 0) => {
  const n = Number.parseInt(v ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

const unescape = (v = '') => v.replace(/\\n/g, '\n').replace(/\\t/g, '\t');

export const config = {
  botToken: process.env.BOT_TOKEN?.trim() ?? '',

  // ---- transport ----
  mode: (process.env.MODE ?? 'polling').trim().toLowerCase(),
  webhookUrl: (process.env.WEBHOOK_URL ?? '').trim().replace(/\/+$/, ''),
  webhookPath: (process.env.WEBHOOK_PATH ?? '/telegram').trim(),
  webhookSecret: (process.env.WEBHOOK_SECRET ?? '').trim(),
  port: int(process.env.PORT, 3000),
  host: (process.env.HOST ?? '127.0.0.1').trim(),

  adminIds: new Set(csv(process.env.ADMIN_IDS).map(Number).filter(Number.isFinite)),

  approveDelay: Math.max(0, int(process.env.APPROVE_DELAY, 0)),
  allowedChats: new Set(csv(process.env.ALLOWED_CHATS).map(Number).filter(Number.isFinite)),

  fsubChannels: csv(process.env.FSUB_CHANNELS),
  fsubAction: (process.env.FSUB_ACTION ?? 'pending').trim().toLowerCase(),

  requireUsername: bool(process.env.REQUIRE_USERNAME, false),
  blockedNameWords: csv(process.env.BLOCKED_NAME_WORDS).map((w) => w.toLowerCase()),
  blockedUserIds: new Set(csv(process.env.BLOCKED_USER_IDS).map(Number).filter(Number.isFinite)),
  blockBots: bool(process.env.BLOCK_BOTS, true),

  welcomeText: unescape(
    process.env.WELCOME_TEXT ??
      'Hello {mention}! 👋\n\nYour request to join <b>{chat}</b> has been approved. Welcome aboard!'
  ),
  fsubText: unescape(
    process.env.FSUB_TEXT ??
      'Hi {name}! Please join the required channel(s) below first, then send your join request to <b>{chat}</b> again.'
  ),

  // ---- group welcome ----
  groupWelcome: bool(process.env.GROUP_WELCOME, true),
  groupWelcomeText: unescape(
    process.env.GROUP_WELCOME_TEXT ??
      'Welcome {mention}! 🎉\nYou are member <b>#{count}</b> of <b>{chat}</b>.\nPlease read the rules and enjoy your stay.'
  ),
  groupWelcomeButtons: unescape(process.env.GROUP_WELCOME_BUTTONS ?? ''),
  welcomeCleanOld: bool(process.env.WELCOME_CLEAN_OLD, true),
  welcomeDeleteSeconds: int(process.env.WELCOME_DELETE_SECONDS, 0),
  rulesButtonText: process.env.RULES_BUTTON_TEXT?.trim() || '📜 Rules',
  defaultRules: unescape(process.env.DEFAULT_RULES ?? ''),

  // ---- moderation ----
  modEnabled: bool(process.env.MOD_ENABLED, true),
  modExemptAdmins: bool(process.env.MOD_EXEMPT_ADMINS, true),
  modCheckNames: bool(process.env.MOD_CHECK_NAMES, false),
  modChats: new Set(csv(process.env.MOD_CHATS).map(Number).filter(Number.isFinite)),
  modWhitelist: csv(process.env.MOD_WHITELIST),
  modLogChat: process.env.MOD_LOG_CHAT?.trim() || null,

  // ---- link filter ----
  linkFilter: bool(process.env.LINK_FILTER, true),
  linkAllowDomains: csv(process.env.LINK_ALLOW_DOMAINS).map((d) =>
    d.toLowerCase().replace(/^(?:https?:\/\/)?(?:www\.)?/, '').replace(/\/.*$/, '')
  ),
  linkBlockUsernames: bool(process.env.LINK_BLOCK_USERNAMES, false),
  linkBlockForwards: bool(process.env.LINK_BLOCK_FORWARDS, true),
  linkWarnText: unescape(
    process.env.LINK_WARN_TEXT ??
      '🔗 {mention}, links are not allowed here.\nWarning <b>{count}/{limit}</b>.'
  ),

  warnMuteAt: int(process.env.WARN_MUTE_AT, 3),
  warnBanAt: int(process.env.WARN_BAN_AT, 5),
  muteMinutes: int(process.env.MUTE_MINUTES, 60),
  warnResetDays: int(process.env.WARN_RESET_DAYS, 30),
  severeAction: (process.env.SEVERE_ACTION ?? 'mute').trim().toLowerCase(),
  noticeSeconds: int(process.env.NOTICE_SECONDS, 15),

  warnText: unescape(
    process.env.WARN_TEXT ??
      '⚠️ {mention}, that message was removed for containing a restricted word.\nWarning <b>{count}/{limit}</b>.'
  ),
  muteText: unescape(
    process.env.MUTE_TEXT ?? '🔇 {mention} has been muted for {minutes} minutes ({count} warnings).'
  ),
  banText: unescape(process.env.BAN_TEXT ?? '🚫 {mention} has been banned ({count} warnings).'),

  dbPath: path.isAbsolute(process.env.DB_PATH ?? '')
    ? process.env.DB_PATH
    : path.join(ROOT, process.env.DB_PATH || 'bot.db'),

  logLevel: (process.env.LOG_LEVEL ?? 'info').trim().toLowerCase(),
};

export function isAdmin(userId) {
  return config.adminIds.has(Number(userId));
}

export function validateConfig() {
  const errors = [];
  if (!config.botToken) errors.push('BOT_TOKEN is missing. Copy .env.example to .env and fill it in.');
  if (config.adminIds.size === 0) errors.push('ADMIN_IDS is missing. Add at least one Telegram user ID.');
  if (!['polling', 'webhook'].includes(config.mode))
    errors.push("MODE must be either 'polling' or 'webhook'.");
  if (config.mode === 'webhook') {
    if (!config.webhookUrl)
      errors.push('WEBHOOK_URL is required in webhook mode, e.g. https://bot.example.com');
    else if (!config.webhookUrl.startsWith('https://'))
      errors.push('WEBHOOK_URL must start with https:// — Telegram refuses plain HTTP.');
    if (!config.webhookPath.startsWith('/')) errors.push('WEBHOOK_PATH must start with "/".');
    if (config.webhookSecret && !/^[A-Za-z0-9_-]{1,256}$/.test(config.webhookSecret))
      errors.push('WEBHOOK_SECRET may only contain A-Z, a-z, 0-9, "_" and "-" (max 256 chars).');
  }
  if (!['pending', 'decline'].includes(config.fsubAction))
    errors.push("FSUB_ACTION must be either 'pending' or 'decline'.");
  if (!['mute', 'ban', 'warn', 'delete'].includes(config.severeAction))
    errors.push("SEVERE_ACTION must be one of: mute, ban, warn, delete.");
  if (config.warnBanAt > 0 && config.warnMuteAt > 0 && config.warnBanAt < config.warnMuteAt)
    errors.push('WARN_BAN_AT must be greater than or equal to WARN_MUTE_AT.');

  if (errors.length) {
    for (const e of errors) console.error(`[config] ${e}`);
    process.exit(1);
  }
}
