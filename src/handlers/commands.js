import { InputFile } from 'grammy';
import { config, isAdmin } from '../config.js';
import { store } from '../db.js';
import { log } from '../logger.js';
import { escapeHtml, formatTime, mention, sleep } from '../utils.js';
import { filter, reloadFilter } from './moderation.js';
import {
  ALERT_LIMIT,
  buildKeyboard,
  describeButtons,
  renderWelcome,
  rulesFor,
  stripHtml,
  welcomeTemplate,
} from './welcome.js';

const html = { parse_mode: 'HTML', link_preview_options: { is_disabled: true } };

const adminOnly = (handler) => async (ctx) => {
  if (!isAdmin(ctx.from?.id)) {
    await ctx.reply('This command is for admins only.');
    return;
  }
  return handler(ctx);
};

export function registerCommands(bot) {
  bot.command('start', async (ctx) => {
    if (ctx.chat.type !== 'private') return;
    const admin = isAdmin(ctx.from.id);
    await ctx.reply(
      `👋 <b>Auto Approver Bot</b>\n\n` +
        `I automatically approve join requests in groups and channels where I am an admin ` +
        `with the <i>Add members</i> / <i>Invite users</i> permission.\n\n` +
        `<b>Setup</b>\n` +
        `1. Add me to your group/channel as an admin\n` +
        `2. Turn on <i>Approve new members</i> in the invite link settings\n` +
        `3. That's it — new requests are handled automatically\n\n` +
        (admin ? `Admin commands: /stats /recent /broadcast /settings /id` : `Use /id to get your Telegram ID.`),
      html
    );
  });

  bot.command('help', async (ctx) => {
    const lines = [
      '<b>Commands</b>',
      '/start — what this bot does',
      '/id — show your Telegram user ID and this chat ID',
      '/rules — show this chat’s rules',
    ];
    if (isAdmin(ctx.from?.id)) {
      lines.push(
        '',
        '<b>Join requests</b>',
        '/stats — approval statistics',
        '/recent [n] — last n handled requests (default 15)',
        '/settings — show current configuration',
        '/broadcast &lt;text&gt; — DM every approved user',
        '',
        '<b>Group welcome</b> (run inside the group)',
        '/setwelcome &lt;text&gt; — set the welcome message',
        '/welcome — preview the current one',
        '/welcomebuttons — set link buttons under it',
        '/setrules &lt;text&gt; — set rules + add the Rules button',
        '/delwelcome — turn welcomes off here',
        '',
        '<b>Moderation</b>',
        '/addword &lt;word&gt; — ban a word ("!word" = severe)',
        '/delword &lt;word&gt; — unban a word',
        '/words — show the full word list',
        '/filtertest &lt;text&gt; — check text without punishing anyone',
        '/warnings — top warned users (or reply to a user)',
        '/unwarn — clear warnings (reply, or /unwarn &lt;id&gt;)',
        '/modstats — moderation statistics',
        '/violations [n] — recent violations',
        '/links [n] — blocked links, with the URLs'
      );
    }
    await ctx.reply(lines.join('\n'), html);
  });

  bot.command('id', async (ctx) => {
    await ctx.reply(
      `Your user ID: <code>${ctx.from.id}</code>\nThis chat ID: <code>${ctx.chat.id}</code>`,
      html
    );
  });

  bot.command(
    'stats',
    adminOnly(async (ctx) => {
      const s = store.stats();
      const chats = s.chats.length
        ? s.chats
            .map((c) => `  • ${escapeHtml(c.chat_title ?? c.chat_id)} — <b>${c.n}</b>`)
            .join('\n')
        : '  <i>none yet</i>';

      await ctx.reply(
        `📊 <b>Statistics</b>\n\n` +
          `Approved: <b>${s.approved}</b>\n` +
          `Declined: <b>${s.declined}</b>\n` +
          `Pending: <b>${s.pending}</b>\n` +
          `Unique users: <b>${s.users}</b>\n\n` +
          `Approved last 24h: <b>${s.last24h}</b>\n` +
          `Approved last 7d: <b>${s.last7d}</b>\n\n` +
          `<b>Top chats</b>\n${chats}`,
        html
      );
    })
  );

  bot.command(
    'recent',
    adminOnly(async (ctx) => {
      const limit = Math.min(50, Math.max(1, Number.parseInt(ctx.match, 10) || 15));
      const rows = store.recent(limit);
      if (!rows.length) return ctx.reply('No requests recorded yet.');

      const icon = { approved: '✅', declined: '⛔', pending: '⏳' };
      const body = rows
        .map((r) => {
          const name = r.username ? `@${escapeHtml(r.username)}` : escapeHtml(r.first_name ?? r.user_id);
          const why = r.reason ? ` <i>(${escapeHtml(r.reason)})</i>` : '';
          return `${icon[r.status] ?? '•'} ${name} — ${escapeHtml(r.chat_title ?? '?')} — ${formatTime(
            r.created_at
          )}${why}`;
        })
        .join('\n');

      await ctx.reply(`<b>Last ${rows.length} requests</b>\n\n${body}`, html);
    })
  );

  bot.command(
    'settings',
    adminOnly(async (ctx) => {
      const show = (v) => (v ? escapeHtml(String(v)) : '<i>off</i>');
      await ctx.reply(
        `⚙️ <b>Current settings</b>\n\n` +
          `Approve delay: <b>${config.approveDelay}s</b>\n` +
          `Allowed chats: ${show([...config.allowedChats].join(', ')) || '<i>all</i>'}\n` +
          `Force-sub: ${show(config.fsubChannels.join(', '))} (${config.fsubAction})\n` +
          `Require username: <b>${config.requireUsername}</b>\n` +
          `Block bots: <b>${config.blockBots}</b>\n` +
          `Blocked words: ${show(config.blockedNameWords.join(', '))}\n` +
          `Admins: <code>${[...config.adminIds].join(', ')}</code>\n\n` +
          `<i>Edit .env and restart to change these.</i>`,
        html
      );
    })
  );

  bot.command(
    'broadcast',
    adminOnly(async (ctx) => {
      const text = ctx.match?.trim();
      if (!text) return ctx.reply('Usage: <code>/broadcast your message here</code>', html);

      const targets = store.broadcastTargets();
      if (!targets.length) return ctx.reply('No reachable users yet.');

      const status = await ctx.reply(`📣 Sending to ${targets.length} users…`);
      let sent = 0;
      let failed = 0;

      for (const userId of targets) {
        try {
          await ctx.api.sendMessage(userId, text, html);
          sent++;
        } catch {
          failed++;
        }
        await sleep(60); // stay under Telegram's ~30 msg/s limit
      }

      await ctx.api
        .editMessageText(ctx.chat.id, status.message_id, `📣 Done — sent ${sent}, failed ${failed}.`)
        .catch(() => ctx.reply(`📣 Done — sent ${sent}, failed ${failed}.`));
      log.info(`broadcast finished: ${sent} sent, ${failed} failed`);
    })
  );

  // ======================================================================
  //  Group welcome
  // ======================================================================

  const groupOnly = (ctx) => {
    if (ctx.chat.type === 'private') {
      ctx.reply('Run this inside the group you want to configure.');
      return false;
    }
    return true;
  };

  bot.command(
    'setwelcome',
    adminOnly(async (ctx) => {
      if (!groupOnly(ctx)) return;
      const text = ctx.match?.trim();
      if (!text)
        return ctx.reply(
          '<b>Usage</b>\n<code>/setwelcome your message</code>\n\n' +
            '<b>Placeholders</b>\n' +
            '{mention} — clickable name\n{name} — plain name\n{username} — @handle\n' +
            '{chat} — group title\n{count} — member number\n{id} — user id\n\n' +
            '<b>Formatting</b>: HTML — &lt;b&gt;bold&lt;/b&gt;, &lt;i&gt;italic&lt;/i&gt;, &lt;a href="..."&gt;link&lt;/a&gt;\n\n' +
            '<b>Example</b>\n<code>/setwelcome Welcome {mention}! 🎉\nYou are member #{count} of &lt;b&gt;{chat}&lt;/b&gt;.</code>',
          html
        );

      // Reject templates Telegram would refuse, before storing them.
      try {
        const preview = renderWelcome(text, {
          user: ctx.from,
          chat: ctx.chat,
          count: 1,
        });
        await ctx.reply(`✅ Welcome message saved. Preview:\n\n${preview}`, {
          ...html,
          reply_markup: buildKeyboard(ctx.chat.id),
        });
      } catch (err) {
        return ctx.reply(`❌ Not saved — Telegram rejected that text:\n<code>${escapeHtml(err.message)}</code>`, html);
      }
      store.setWelcomeText(ctx.chat.id, text);
    })
  );

  bot.command(
    'welcome',
    adminOnly(async (ctx) => {
      if (!groupOnly(ctx)) return;
      const s = store.settings(ctx.chat.id);
      const tpl = welcomeTemplate(ctx.chat.id);
      if (!tpl) return ctx.reply('Welcome messages are <b>off</b> for this chat. Use /setwelcome to add one.', html);

      await ctx.reply(
        `<b>Current welcome</b> (${s?.welcome_text ? 'custom' : 'default from .env'})\n\n` +
          renderWelcome(tpl, { user: ctx.from, chat: ctx.chat, count: 1 }),
        { ...html, reply_markup: buildKeyboard(ctx.chat.id) }
      );
    })
  );

  bot.command(
    'delwelcome',
    adminOnly(async (ctx) => {
      if (!groupOnly(ctx)) return;
      store.setWelcomeEnabled(ctx.chat.id, false);
      await ctx.reply('🔕 Welcome messages disabled for this chat. /setwelcome turns them back on.');
    })
  );

  bot.command(
    'welcomebuttons',
    adminOnly(async (ctx) => {
      if (!groupOnly(ctx)) return;
      const spec = ctx.match?.trim();
      if (!spec)
        return ctx.reply(
          '<b>Usage</b>\n<code>/welcomebuttons Label - https://url | Label - https://url</code>\n' +
            'One row per line, up to 8 buttons per row.\n\n' +
            '<b>Example</b>\n<code>/welcomebuttons Rules - https://t.me/mygroup/2 | Channel - https://t.me/mychannel\nSupport - https://t.me/support</code>\n\n' +
            'Send <code>/welcomebuttons none</code> to remove them.',
          html
        );

      if (spec.toLowerCase() === 'none') {
        store.setWelcomeButtons(ctx.chat.id, null);
        return ctx.reply('🧹 Welcome buttons removed.');
      }

      const bad = describeButtons(spec);
      if (bad.length)
        return ctx.reply(
          `❌ These entries aren't valid — use <code>Label - https://url</code>:\n<code>${escapeHtml(bad.join('\n'))}</code>`,
          html
        );

      store.setWelcomeButtons(ctx.chat.id, spec);
      const tpl = welcomeTemplate(ctx.chat.id) ?? 'Welcome {mention}!';
      await ctx.reply(`✅ Buttons saved. Preview:\n\n${renderWelcome(tpl, { user: ctx.from, chat: ctx.chat, count: 1 })}`, {
        ...html,
        reply_markup: buildKeyboard(ctx.chat.id),
      });
    })
  );

  bot.command(
    'setrules',
    adminOnly(async (ctx) => {
      if (!groupOnly(ctx)) return;
      const text = ctx.match?.trim();
      if (!text)
        return ctx.reply(
          '<b>Usage</b>\n<code>/setrules your rules here</code>\n\n' +
            'HTML formatting is supported. A <b>' +
            escapeHtml(config.rulesButtonText) +
            '</b> button is added to the welcome automatically.\n\n' +
            `Rules up to ${ALERT_LIMIT} characters open as an instant popup; longer ones are sent to the member's DM.\n\n` +
            '<code>/setrules none</code> removes them.',
          html
        );

      if (text.toLowerCase() === 'none') {
        store.setRules(ctx.chat.id, null);
        return ctx.reply('🗑 Rules removed. The button will no longer appear.');
      }

      try {
        const plain = stripHtml(text);
        const how =
          plain.length <= ALERT_LIMIT
            ? `Shown as a popup (${plain.length}/${ALERT_LIMIT} characters).`
            : `Too long for a popup (${plain.length} characters), so it will be sent to the member's DM instead.`;
        await ctx.reply(`✅ Rules saved. ${how}\n\n📜 <b>Preview</b>\n\n${text}`, html);
      } catch (err) {
        return ctx.reply(`❌ Not saved — Telegram rejected that text:\n<code>${escapeHtml(err.message)}</code>`, html);
      }
      store.setRules(ctx.chat.id, text);
    })
  );

  bot.command('rules', async (ctx) => {
    const rules = rulesFor(ctx.chat.id);
    if (!rules) return ctx.reply('No rules have been set for this chat yet.');
    await ctx.reply(`📜 <b>Rules</b>\n\n${rules}`, html);
  });

  // ======================================================================
  //  Moderation
  // ======================================================================

  bot.command(
    'addword',
    adminOnly(async (ctx) => {
      const raw = ctx.match?.trim();
      if (!raw)
        return ctx.reply(
          'Usage:\n<code>/addword badword</code>\n<code>/addword !slur</code> — "!" marks it severe (instant action)\n' +
            'Separate several words with commas.',
          html
        );

      const added = [];
      for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
        const severe = item.startsWith('!');
        const word = (severe ? item.slice(1) : item).trim().toLowerCase();
        if (!word) continue;
        store.addWord(word, severe ? 2 : 1, ctx.from.id);
        added.push(severe ? `!${word}` : word);
      }
      const n = reloadFilter();
      await ctx.reply(
        `✅ Added ${added.length} word(s): <code>${escapeHtml(added.join(', '))}</code>\nFilter now has <b>${n}</b> entries.`,
        html
      );
    })
  );

  bot.command(
    'delword',
    adminOnly(async (ctx) => {
      const raw = ctx.match?.trim();
      if (!raw) return ctx.reply('Usage: <code>/delword badword</code>', html);

      const removed = [];
      const missing = [];
      for (const item of raw.split(',').map((s) => s.trim()).filter(Boolean)) {
        const word = item.replace(/^!/, '').toLowerCase();
        (store.delWord(word) ? removed : missing).push(word);
      }
      const n = reloadFilter();
      await ctx.reply(
        (removed.length ? `🗑 Removed: <code>${escapeHtml(removed.join(', '))}</code>\n` : '') +
          (missing.length ? `Not in list: <code>${escapeHtml(missing.join(', '))}</code>\n` : '') +
          `Filter now has <b>${n}</b> entries.`,
        html
      );
    })
  );

  bot.command(
    'words',
    adminOnly(async (ctx) => {
      const all = store.words();
      if (!all.length) return ctx.reply('The word list is empty.');

      const severe = all.filter((w) => w.severity >= 2).map((w) => w.word);
      const normal = all.filter((w) => w.severity < 2).map((w) => w.word);
      const body =
        `<b>Word list — ${all.length} entries</b>\n\n` +
        (severe.length ? `<b>Severe (${severe.length})</b>\n<code>${escapeHtml(severe.join(', '))}</code>\n\n` : '') +
        `<b>Normal (${normal.length})</b>\n<code>${escapeHtml(normal.join(', '))}</code>`;

      // Telegram caps messages at 4096 characters
      if (body.length <= 4000) return ctx.reply(body, html);
      await ctx.replyWithDocument(
        new InputFile(Buffer.from(all.map((w) => (w.severity >= 2 ? `!${w.word}` : w.word)).join('\n'), 'utf8'), 'words.txt'),
        { caption: `${all.length} entries (${severe.length} severe)` }
      );
    })
  );

  bot.command(
    'filtertest',
    adminOnly(async (ctx) => {
      const text = ctx.match?.trim();
      if (!text) return ctx.reply('Usage: <code>/filtertest some sentence to check</code>', html);
      const hits = filter.checkAll(text);
      await ctx.reply(
        hits.length
          ? `🚫 Would be deleted. Matched: <code>${escapeHtml(hits.map((h) => (h.severity >= 2 ? `!${h.word}` : h.word)).join(', '))}</code>`
          : '✅ Clean — no banned words matched.',
        html
      );
    })
  );

  bot.command(
    'warnings',
    adminOnly(async (ctx) => {
      const target = ctx.message?.reply_to_message?.from;
      if (target) {
        const n = store.warningCount(ctx.chat.id, target.id);
        return ctx.reply(`${mention(target)} has <b>${n}</b> warning(s) in this chat.`, html);
      }
      const top = store.topWarned(ctx.chat.id, 15);
      if (!top.length) return ctx.reply('No warnings recorded in this chat.');
      const body = top
        .map((r, i) => {
          const name = r.username ? `@${escapeHtml(r.username)}` : escapeHtml(r.first_name ?? r.user_id);
          return `${i + 1}. ${name} — <b>${r.count}</b>`;
        })
        .join('\n');
      await ctx.reply(`<b>Most warned users here</b>\n\n${body}`, html);
    })
  );

  bot.command(
    'unwarn',
    adminOnly(async (ctx) => {
      const target = ctx.message?.reply_to_message?.from;
      const id = target?.id ?? Number.parseInt(ctx.match, 10);
      if (!Number.isFinite(id))
        return ctx.reply('Reply to the user’s message with /unwarn, or use <code>/unwarn &lt;user_id&gt;</code>', html);
      // In a DM there is no group context, so clear the user everywhere.
      if (ctx.chat.type === 'private') {
        const n = store.clearWarningsEverywhere(id);
        return ctx.reply(
          n ? `✅ Warnings cleared for <code>${id}</code> in ${n} chat(s).` : 'That user has no warnings anywhere.',
          html
        );
      }
      const cleared = store.clearWarnings(ctx.chat.id, id);
      await ctx.reply(cleared ? `✅ Warnings cleared for <code>${id}</code>.` : 'That user has no warnings here.', html);
    })
  );

  bot.command(
    'modstats',
    adminOnly(async (ctx) => {
      const s = store.modStats();
      const top = s.topWords.length
        ? s.topWords.map((w) => `  • <code>${escapeHtml(w.word)}</code> — <b>${w.n}</b>`).join('\n')
        : '  <i>none yet</i>';
      await ctx.reply(
        `🛡 <b>Moderation stats</b>\n\n` +
          `Words in filter: <b>${s.words}</b>\n` +
          `Deleted only: <b>${s.deleted}</b>\n` +
          `Warned: <b>${s.warned}</b>\n` +
          `Muted: <b>${s.muted}</b>\n` +
          `Banned: <b>${s.banned}</b>\n\n` +
          `Links blocked: <b>${store.linkStats(0).total}</b>\n\n` +
          `Last 24h: <b>${s.last24h}</b>\nLast 7d: <b>${s.last7d}</b>\n\n` +
          `<b>Most triggered words</b>\n${top}`,
        html
      );
    })
  );

  bot.command(
    'violations',
    adminOnly(async (ctx) => {
      const limit = Math.min(50, Math.max(1, Number.parseInt(ctx.match, 10) || 15));
      const rows = store.recentViolations(limit);
      if (!rows.length) return ctx.reply('No violations recorded yet.');
      const body = rows.map(formatViolation).join('\n');
      await ctx.reply(`<b>Last ${rows.length} violations</b>\n\n${body}`, html);
    })
  );

  bot.command(
    'links',
    adminOnly(async (ctx) => {
      const limit = Math.min(50, Math.max(1, Number.parseInt(ctx.match, 10) || 20));
      const rows = store.recentLinks(limit);
      if (!rows.length) return ctx.reply('No links have been blocked yet.');

      const { total, top } = store.linkStats(5);
      const repeats = top.filter((t) => t.n > 1);

      await ctx.reply(
        `🔗 <b>Blocked links</b> — ${total} total\n\n` +
          rows.map(formatViolation).join('\n') +
          (repeats.length
            ? `\n\n<b>Repeat offenders</b>\n` +
              repeats.map((t) => `  • <code>${escapeHtml(t.detail)}</code> — <b>${t.n}×</b>`).join('\n')
            : ''),
        html
      );
    })
  );
}

const ACTION_ICON = { deleted: '🗑', warned: '⚠️', muted: '🔇', banned: '🚫' };

/** One line per violation, including the actual URL that was removed. */
function formatViolation(r) {
  const who = r.username ? `@${escapeHtml(r.username)}` : escapeHtml(r.first_name ?? String(r.user_id));
  // Wrapped in <code> so tapping it doesn't navigate anywhere.
  const what = r.detail
    ? `<code>${escapeHtml(r.detail)}</code>`
    : `<code>${escapeHtml(r.word)}</code>`;
  const kind = r.detail && r.word !== 'link' ? ` (${escapeHtml(r.word)})` : '';
  return `${ACTION_ICON[r.action] ?? '•'} ${who} — ${what}${kind} — ${escapeHtml(
    r.chat_title ?? '?'
  )} — ${formatTime(r.created_at)}`;
}
