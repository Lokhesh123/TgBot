# Telegram Auto Approver + Moderation Bot (Node.js)

One bot that does two jobs:

1. **Auto-approves join requests** for groups and channels, with anti-spam filters, force-subscribe and welcome DMs.
2. **Moderates messages** against a Tamil + English restricted-word list, with an escalating warn → mute → ban ladder.

Built with [grammY](https://grammy.dev) and Node's built-in SQLite, long polling — no public URL or SSL required.

---

## Features

### Join requests

- **Auto-approve** every `chat_join_request` in any chat where the bot is admin
- **Welcome DM** sent privately after approval, with `{mention} {name} {username} {chat} {id}` placeholders and HTML formatting
- **Approval delay** — optional wait before approving
- **Force subscribe** — require membership in one or more channels first; either leave the request pending (and DM join buttons) or decline
- **Anti-spam filters** — require a `@username`, block name keywords, block specific user IDs, block bot accounts
- **Chat allowlist** — restrict the bot to specific chat IDs

### Moderation

- **Tamil + English word list** — Tamil script, romanised Tamil (Tanglish), English profanity, slurs and spam phrases, seeded from `src/data/badwords.txt`
- **Evasion-resistant matching** — catches `FUCK`, `fuuuuck`, `f.u.c.k`, `f u c k`, `sh1t`, `@sshole`, `bull$hit` and zero-width tricks, all without flagging `class`, `assessment` or `shiitake`
- **Whole-word matching** plus a whitelist, so false positives stay rare
- **Severity levels** — words marked `!word` skip the ladder and trigger an instant mute or ban
- **Escalation ladder** — delete → warn → mute (temporary) → ban, with warnings that decay after a configurable period
- **Admin log chat** — every violation is forwarded with the offending text
- **Link filter** — deletes URLs, `t.me` invites, and posts forwarded in from other channels, including obfuscated forms like `example (dot) com`, `t . me / x` and `example[.]com`. Optional domain allowlist; shares the warning ladder with bad words
- **Live word management** — `/addword`, `/delword`, `/words`, `/filtertest`
- Scans message text, photo/video captions and poll questions; re-checks **edited messages**; exempts group admins and DMs

Everything is recorded in SQLite: `/stats`, `/recent`, `/broadcast`, `/modstats`, `/violations`, `/warnings`.

---

## Setup

### 1. Create the bot

1. Talk to [@BotFather](https://t.me/BotFather) → `/newbot` → copy the token.
2. In BotFather, `/setprivacy` → **Disable** is not required, but `/setjoingroups` must be **Enabled**.

### 2. Install

```bash
cd node
npm install
cp .env.example .env      # Windows: copy .env.example .env
```

Fill in `.env`:

```ini
BOT_TOKEN=123456:ABC-DEF...
ADMIN_IDS=123456789
```

Get your user ID from [@userinfobot](https://t.me/userinfobot), or start the bot and send `/id`.

### 3. Run

```bash
npm start        # or: npm run dev  (auto-restart on file changes)
```

### 4. Configure the group/channel

1. Add the bot as an **admin**.
2. Grant it the **Add members / Invite users via link** permission — this is what allows it to approve requests.
3. Open the chat's invite link settings and turn on **Approve new members** (or create a new invite link with "Request admin approval" enabled).

New join requests are now handled automatically.

---

## Commands

| Command | Who | Description |
| --- | --- | --- |
| `/start` | everyone | What the bot does + setup steps |
| `/help` | everyone | List commands |
| `/id` | everyone | Your user ID and the current chat ID |
| `/stats` | admins | Approved / declined / pending counts, 24h & 7d totals, top chats |
| `/recent [n]` | admins | Last *n* handled requests (default 15, max 50) |
| `/settings` | admins | Show the currently loaded configuration |
| `/broadcast <text>` | admins | DM every reachable approved user |
| `/setwelcome <text>` | admins | Set the group welcome (run inside the group) |
| `/welcome` | admins | Preview the current welcome |
| `/welcomebuttons` | admins | Set link buttons under it, or `none` to clear |
| `/setrules <text>` | admins | Set the rules and add a Rules button to the welcome |
| `/rules` | everyone | Show this chat's rules |
| `/delwelcome` | admins | Turn welcomes off for this chat |
| `/addword <word>` | admins | Ban a word. Prefix `!` for severe. Comma-separate several |
| `/delword <word>` | admins | Unban a word |
| `/words` | admins | Show the whole list (sent as a file if it's long) |
| `/filtertest <text>` | admins | Check text against the filter without punishing anyone |
| `/warnings` | admins | Top warned users here, or reply to a user to see theirs |
| `/unwarn` | admins | Clear warnings — reply to a user, or `/unwarn <id>` |
| `/modstats` | admins | Violation counts and most-triggered words |
| `/violations [n]` | admins | Recent violations, with the blocked URL |
| `/links [n]` | admins | Blocked links only, plus repeat-offender URLs |

---

## Configuration reference (`.env`)

| Variable | Default | Description |
| --- | --- | --- |
| `BOT_TOKEN` | — | **Required.** Token from BotFather |
| `ADMIN_IDS` | — | **Required.** Comma-separated Telegram user IDs |
| `APPROVE_DELAY` | `0` | Seconds to wait before approving |
| `ALLOWED_CHATS` | *(all)* | Only act in these chat IDs, comma separated |
| `FSUB_CHANNELS` | *(off)* | Channels the user must join first (`@name` or `-100…`). Bot must be admin in each |
| `FSUB_ACTION` | `pending` | `pending` (leave request open, DM join links) or `decline` |
| `REQUIRE_USERNAME` | `false` | Decline accounts without an `@username` |
| `BLOCKED_NAME_WORDS` | — | Decline if name/username contains any of these substrings |
| `BLOCKED_USER_IDS` | — | Decline these user IDs |
| `BLOCK_BOTS` | `true` | Decline bot accounts |
| `WELCOME_TEXT` | *(see example)* | Welcome DM, HTML, `\n` for newlines. Empty = no DM |
| `FSUB_TEXT` | *(see example)* | Message shown when force-sub isn't satisfied |
| `DB_PATH` | `bot.db` | SQLite file path |
| `LOG_LEVEL` | `info` | `debug` \| `info` \| `warn` \| `error` |

### Group welcome

| Variable | Default | Description |
| --- | --- | --- |
| `GROUP_WELCOME` | `true` | Master switch for the public welcome |
| `GROUP_WELCOME_TEXT` | *(see example)* | Default text until an admin runs `/setwelcome` |
| `GROUP_WELCOME_BUTTONS` | — | Default buttons: `Label - https://url`, `\|` per button, `\n` per row |
| `WELCOME_CLEAN_OLD` | `true` | Delete the previous welcome when the next member joins |
| `WELCOME_DELETE_SECONDS` | `0` | Also delete each welcome after N seconds (0 = off) |
| `RULES_BUTTON_TEXT` | `📜 Rules` | Label of the automatic Rules button |
| `DEFAULT_RULES` | — | Fallback rules for groups that haven't run `/setrules` |

### Moderation

| Variable | Default | Description |
| --- | --- | --- |
| `MOD_ENABLED` | `true` | Master switch for the word filter |
| `MOD_CHATS` | *(all)* | Only moderate these chat IDs |
| `MOD_EXEMPT_ADMINS` | `true` | Don't moderate group admins and owners |
| `MOD_CHECK_NAMES` | `false` | Also scan display names and usernames |
| `MOD_WHITELIST` | — | Terms that are never flagged, even if they match |
| `MOD_LOG_CHAT` | *(off)* | Chat ID that receives a log of every violation |
| `LINK_FILTER` | `true` | Delete messages containing links |
| `LINK_ALLOW_DOMAINS` | *(none)* | Domains members may still post, e.g. `youtube.com` |
| `LINK_BLOCK_USERNAMES` | `false` | Also delete bare `@username` mentions |
| `LINK_BLOCK_FORWARDS` | `true` | Delete posts forwarded in from other channels |
| `LINK_WARN_TEXT` | *(see example)* | Notice shown when a link is removed |
| `WARN_MUTE_AT` | `3` | Warning number that triggers a mute (0 = never) |
| `WARN_BAN_AT` | `5` | Warning number that triggers a ban (0 = never) |
| `MUTE_MINUTES` | `60` | Mute duration |
| `WARN_RESET_DAYS` | `30` | Forget warnings after this many quiet days (0 = never) |
| `SEVERE_ACTION` | `mute` | What `!words` do: `mute` \| `ban` \| `warn` \| `delete` |
| `NOTICE_SECONDS` | `15` | Auto-delete the bot's warning message after N seconds (0 = keep) |
| `WARN_TEXT` / `MUTE_TEXT` / `BAN_TEXT` | *(see example)* | HTML, supports `{mention} {name} {count} {limit} {minutes}` |

Changes require a restart.

---

## Setting the welcome message

Run these **inside the group** (the bot stores settings per chat):

```
/setwelcome Vanakkam {mention}! 🎉
You are member #{count} of <b>{chat}</b>. Please read the rules.

/welcomebuttons Rules - https://t.me/mygroup/2 | Channel - https://t.me/mychannel
Support - https://t.me/support

/welcome        # preview
/delwelcome     # turn it off here
```

**Placeholders:** `{mention}` clickable name · `{name}` plain name · `{username}` @handle · `{chat}` group title · `{count}` member number · `{id}` user id.

**Formatting:** HTML — `<b>bold</b>`, `<i>italic</i>`, `<a href="...">link</a>`. `/setwelcome` shows a live preview and refuses text Telegram would reject, so a bad tag can't silently break every future welcome.

**Buttons:** one row per line, `|` between buttons in a row, `Label - https://url` each. `/welcomebuttons none` clears them.

### The Rules button

```
/setrules No spam. No abuse. Tamil or English only. Respect everyone.
/rules            # show them in chat
/setrules none    # remove them
```

Once rules exist, a **📜 Rules** button is added to the welcome automatically —
you don't add it via `/welcomebuttons`. What happens on tap depends on length:

| Rules length | Behaviour |
| --- | --- |
| ≤ 200 characters | Opens instantly as a popup. Nothing is posted to the group |
| Longer | Sent to the member's DM; the popup says "sent to your DM" |
| Longer, and the member has never started the bot | The button opens the bot, which delivers the rules on `/start` |

That last fallback matters: a bot cannot DM someone who has never opened it, so
the button uses a `t.me/<bot>?start=rules_…` deep link instead of silently failing.

Keeping the rules under 200 characters gives the smoothest experience — one tap,
no DM, no leaving the group.

---

## Reviewing what was blocked

```
/links          # blocked links with the actual URLs + repeat offenders
/links 50       # more history (max 50)
/violations     # everything: links and bad words
/modstats       # totals, most-triggered words, link count
```

URLs are printed inside `<code>` tags so tapping one copies it instead of
opening it. For a live feed rather than history, set `MOD_LOG_CHAT` to a private
admin group — every violation is forwarded there as it happens, with the full
original message text.

The welcome fires on the `chat_member` update — so it works whether the bot approved the join request or an admin approved it by hand, and for ordinary invite-link joins too. By default each new welcome deletes the previous one; set `WELCOME_DELETE_SECONDS` if you'd rather they vanish on a timer.

> The private DM after approval (`WELCOME_TEXT`) is separate and still works. That one can fail if the user has blocked the bot; the public welcome always posts.

---

## Managing the word list

`src/data/badwords.txt` seeds the database **on first run only**. After that the
list lives in SQLite and you manage it with commands:

```
/addword pundamavane
/addword !threatening phrase      # "!" = severe, instant mute/ban
/addword word1, word2, word3      # several at once
/delword word1
/words                            # full list
/filtertest naan unna X panren    # dry run, nothing is deleted
```

To re-seed from the file, delete `bot.db` (this also clears stats and warnings).

**Word syntax in the file:** one per line, `#` for comments, `!` prefix for
severe, `*` as a wildcard (`fuck*` matches `fucking`), and spaces for phrases.
You do **not** need to add spelling variants — casing, repeated letters,
punctuation inside a word and leetspeak are all handled automatically.

The bottom of the file has a commented-out block of **mild Tamil insults**
(`loosu`, `kena`, `panni`, …). They're off by default because they're normal in
casual chat; uncomment or `/addword` them if your group is stricter.

**False positives:** matching is whole-word, so `class` never trips `ass`. If
something does slip through, add it to `MOD_WHITELIST` — whitelisted terms are
blanked out of the message before the filter runs.

---

## Project structure

```
node/
├── src/
│   ├── index.js              # entry point, polling, error handling, shutdown
│   ├── config.js             # .env parsing + validation
│   ├── db.js                 # SQLite schema and queries
│   ├── filter.js             # normalisation + banned-word matching engine
│   ├── logger.js             # leveled logger
│   ├── utils.js              # HTML escaping, templating, sleep
│   ├── data/
│   │   └── badwords.txt      # Tamil + English seed word list
│   └── handlers/
│       ├── joinRequest.js    # the auto-approval pipeline
│       ├── moderation.js     # the message-moderation pipeline
│       └── commands.js       # admin & user commands
├── .env.example
└── package.json
```

**Approval pipeline** (`joinRequest.js`): chat allowlist → anti-spam filters → force-subscribe check → delay → approve → welcome DM → record in SQLite.

**Moderation pipeline** (`moderation.js`): skip DMs/bots/commands/admins → normalise text → mask whitelist → match word list → delete message → warn / mute / ban → record + notify the log chat.

---

## Notes & gotchas

- `chat_join_request` updates are **not** delivered by default; the bot explicitly requests them in `allowed_updates` (already handled in `index.js`).
- Telegram lets a bot DM a user after it approves their join request, but the DM still fails if the user has blocked the bot or restricted messages from bots. Failures are logged at `debug` level and never block approval.
- `/broadcast` only targets users the bot has successfully DM'd before, and paces at ~16 messages/second to stay under Telegram's rate limit.
- The bot must be admin in every force-subscribe channel, otherwise membership checks are skipped (fail-open, so legitimate users aren't blocked by a misconfiguration).
- For moderation the bot needs **Delete messages**, plus **Restrict members** to mute and **Ban users** to ban. Missing permissions are logged as warnings rather than crashing.
- Telegram doesn't let a bot delete another admin's messages, so `MOD_EXEMPT_ADMINS=false` will only produce failed-delete warnings for admin authors.
- Group privacy mode must allow the bot to see messages. If it only receives commands, send `/setprivacy` → **Disable** to @BotFather, then remove and re-add the bot to the group.
- Requires Node 22.5+ for the built-in `node:sqlite` module.

## Deploying

Any Node 18+ host works. On a VPS with systemd:

```ini
[Unit]
Description=Telegram Auto Approver Bot
After=network.target

[Service]
WorkingDirectory=/opt/tg-auto-approver
ExecStart=/usr/bin/node src/index.js
Restart=always
User=botuser

[Install]
WantedBy=multi-user.target
```

Or run it under `pm2`: `pm2 start src/index.js --name auto-approver`.
