import { Bot, GrammyError, HttpError } from 'grammy';
import { config, validateConfig } from './config.js';
import { store } from './db.js';
import { log } from './logger.js';
import { registerCommands } from './handlers/commands.js';
import { registerJoinRequest } from './handlers/joinRequest.js';
import { initModeration, registerModeration } from './handlers/moderation.js';
import { registerRules, registerWelcome } from './handlers/welcome.js';

validateConfig();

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

const shutdown = (signal) => {
  log.info(`${signal} received, shutting down…`);
  bot.stop();
  store.close();
};
process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));

await bot.api.setMyCommands([
  { command: 'start', description: 'About this bot' },
  { command: 'help', description: 'Show available commands' },
  { command: 'id', description: 'Show your Telegram ID' },
]);

bot.start({
  // chat_join_request is NOT delivered by default — it must be requested explicitly.
  // chat_member is what tells us a user actually joined, so the group welcome
  // fires whether the bot approved them or an admin did it manually.
  allowed_updates: [
    'message',
    'edited_message',
    'callback_query',
    'chat_join_request',
    'chat_member',
    'my_chat_member',
  ],
  drop_pending_updates: false,
  onStart: (me) => log.info(`@${me.username} is running (auto-approver, long polling)`),
});
