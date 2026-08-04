import process from 'node:process';
import { Bot, GrammyError, HttpError } from 'grammy';
import { config, validateConfig } from './config.js';
import { store } from './db.js';
import { log } from './logger.js';
import { registerCommands } from './handlers/commands.js';
import { registerJoinRequest } from './handlers/joinRequest.js';
import { initModeration, registerModeration } from './handlers/moderation.js';
import { registerRules, registerWelcome } from './handlers/welcome.js';
import { startWebhook, stopWebhook } from './server.js';

validateConfig();

if (Number(process.versions.node.split('.')[0]) < 18) {
  console.error(
    `[startup] Node ${process.versions.node} is too old — this bot needs Node 18 or newer. ` +
      `Download the LTS build from https://nodejs.org`
  );
  process.exit(1);
}

const bot = new Bot(config.botToken);

// Commands first, so /addword is never eaten by the word filter.
// The rules deep link must be seen before the generic /start handler.
registerRules(bot);
registerCommands(bot);
registerJoinRequest(bot);

if (config.groupWelcome) registerWelcome(bot);

if (config.modEnabled) {
  initModeration();
  registerModeration(bot);
} else {
  log.info('moderation disabled (MOD_ENABLED=false)');
}

bot.catch((err) => {
  const ctx = err.ctx;
  const where = `update ${ctx?.update?.update_id ?? '?'}`;
  if (err.error instanceof GrammyError) log.error(`${where} — Telegram API: ${err.error.description}`);
  else if (err.error instanceof HttpError) log.error(`${where} — network: ${err.error}`);
  else log.error(`${where} —`, err.error);
});

// chat_join_request is NOT delivered by default — it must be requested
// explicitly. chat_member is what tells us a user actually joined, so the group
// welcome fires whether the bot approved them or an admin did it manually.
const ALLOWED_UPDATES = [
  'message',
  'edited_message',
  'callback_query',
  'chat_join_request',
  'chat_member',
  'my_chat_member',
];

let server = null;

const shutdown = async (signal) => {
  log.info(`${signal} received, shutting down…`);
  try {
    if (server) await stopWebhook(bot, server);
    else await bot.stop();
  } catch (err) {
    log.warn(`shutdown: ${err.message}`);
  }
  store.close();
  process.exit(0);
};
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

// Cosmetic only — a failure here (offline, blocked ISP, bad token) must not
// stop the bot from starting.
try {
  await bot.api.setMyCommands([
    { command: 'start', description: 'About this bot' },
    { command: 'help', description: 'Show available commands' },
    { command: 'id', description: 'Show your Telegram ID' },
    { command: 'rules', description: 'Show the chat rules' },
  ]);
} catch (err) {
  log.warn(`could not register the command menu: ${err.message}`);
}

if (config.mode === 'webhook') {
  server = await startWebhook(bot, ALLOWED_UPDATES);
} else {
  // Leaving a stale webhook registered would silently starve long polling.
  await bot.api.deleteWebhook().catch(() => {});
  bot.start({
    allowed_updates: ALLOWED_UPDATES,
    drop_pending_updates: false,
    onStart: (me) => log.info(`@${me.username} is running (long polling)`),
  });
}
