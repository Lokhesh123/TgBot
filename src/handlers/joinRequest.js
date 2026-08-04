import { InlineKeyboard } from 'grammy';
import { config } from '../config.js';
import { store } from '../db.js';
import { log } from '../logger.js';
import { fullName, renderTemplate, sleep } from '../utils.js';

/**
 * Run all configured anti-spam filters.
 * @returns {string|null} a reason string if the user should be declined, else null
 */
function screen(user) {
  if (config.blockedUserIds.has(user.id)) return 'blocked user id';
  if (config.blockBots && user.is_bot) return 'account is a bot';
  if (config.requireUsername && !user.username) return 'no @username';

  if (config.blockedNameWords.length) {
    const haystack = [user.first_name, user.last_name, user.username]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    const hit = config.blockedNameWords.find((word) => haystack.includes(word));
    if (hit) return `name contains "${hit}"`;
  }

  return null;
}

const JOINED = new Set(['member', 'administrator', 'creator']);

/**
 * Check force-subscribe channels.
 * @returns {Promise<string[]>} list of channels the user has NOT joined
 */
async function missingChannels(api, userId) {
  const missing = [];
  for (const channel of config.fsubChannels) {
    try {
      const member = await api.getChatMember(channel, userId);
      if (!JOINED.has(member.status)) missing.push(channel);
    } catch (err) {
      // Bot is not an admin there, or the channel id is wrong — don't punish the user.
      log.warn(`force-sub check failed for ${channel}: ${err.message}`);
    }
  }
  return missing;
}

async function fsubKeyboard(api, channels) {
  const kb = new InlineKeyboard();
  for (const channel of channels) {
    let url = null;
    let title = channel;
    try {
      const chat = await api.getChat(channel);
      title = chat.title ?? channel;
      url = chat.username
        ? `https://t.me/${chat.username}`
        : chat.invite_link ?? (await api.createChatInviteLink(channel).catch(() => null))?.invite_link;
    } catch {
      if (channel.startsWith('@')) url = `https://t.me/${channel.slice(1)}`;
    }
    if (url) kb.url(`Join ${title}`, url).row();
  }
  return kb;
}

export function registerJoinRequest(bot) {
  bot.on('chat_join_request', async (ctx) => {
    const { from: user, chat } = ctx.chatJoinRequest;
    const who = `${fullName(user)} (${user.id})`;

    if (config.allowedChats.size && !config.allowedChats.has(chat.id)) {
      log.debug(`ignoring join request in ${chat.id} — not in ALLOWED_CHATS`);
      return;
    }

    // 1. Anti-spam filters
    const reason = screen(user);
    if (reason) {
      await ctx.declineChatJoinRequest(user.id).catch((e) => log.warn(`decline failed: ${e.message}`));
      store.saveRequest({ user, chat, status: 'declined', reason });
      log.info(`declined ${who} in "${chat.title}" — ${reason}`);
      return;
    }

    // 2. Force subscribe
    if (config.fsubChannels.length) {
      const missing = await missingChannels(ctx.api, user.id);
      if (missing.length) {
        const text = renderTemplate(config.fsubText, { user, chat });
        const keyboard = await fsubKeyboard(ctx.api, missing);
        await ctx.api
          .sendMessage(user.id, text, { parse_mode: 'HTML', reply_markup: keyboard })
          .catch((e) => log.warn(`fsub DM to ${user.id} failed: ${e.message}`));

        if (config.fsubAction === 'decline') {
          await ctx.declineChatJoinRequest(user.id).catch((e) => log.warn(`decline failed: ${e.message}`));
          store.saveRequest({ user, chat, status: 'declined', reason: 'force-sub not satisfied' });
          log.info(`declined ${who} — force-sub not satisfied (${missing.join(', ')})`);
        } else {
          store.saveRequest({ user, chat, status: 'pending', reason: 'force-sub not satisfied' });
          log.info(`left ${who} pending — force-sub not satisfied (${missing.join(', ')})`);
        }
        return;
      }
    }

    // 3. Optional delay (looks more human, deters instant-join spam bots)
    if (config.approveDelay > 0) {
      log.debug(`waiting ${config.approveDelay}s before approving ${who}`);
      await sleep(config.approveDelay * 1000);
    }

    // 4. Approve
    try {
      // grammY only fills in the chat here — the user id must be passed explicitly.
      await ctx.approveChatJoinRequest(user.id);
    } catch (err) {
      store.saveRequest({ user, chat, status: 'pending', reason: `approve failed: ${err.message}` });
      log.error(`approve failed for ${who} in "${chat.title}": ${err.message}`);
      return;
    }

    store.saveRequest({ user, chat, status: 'approved' });
    log.info(`approved ${who} in "${chat.title}"`);

    // 5. Welcome DM (Telegram allows a DM after we approve their request,
    //    but it can still fail if the user blocked the bot)
    if (config.welcomeText.trim()) {
      // user_chat_id is the private chat Telegram opens for a join request;
      // from.id is not guaranteed to be reachable. Fall back if it's absent.
      const dmTarget = ctx.chatJoinRequest.user_chat_id ?? user.id;
      try {
        await ctx.api.sendMessage(dmTarget, renderTemplate(config.welcomeText, { user, chat }), {
          parse_mode: 'HTML',
          link_preview_options: { is_disabled: true },
        });
        store.markDmSent(user.id, chat.id);
      } catch (err) {
        log.debug(`welcome DM to ${who} failed: ${err.message}`);
      }
    }
  });
}
