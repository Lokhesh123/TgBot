# Deploying to tgbot.harilokhesh.in (Hostinger shared hosting)

Your subdomain currently points at a folder:

```
tgbot.harilokhesh.in  →  /home/u570603523/domains/harilokhesh.in/public_html/tgbot
```

That's the **static/PHP** model. A Telegram bot is a running program, not files
in a folder, so the subdomain has to be recreated as a **Node.js Web App**.

The bot now runs on **Node 18+**, so whatever version Hostinger offers should
work. On Node 22.5+ it uses the built-in `node:sqlite`; below that it falls back
to `node-sqlite3-wasm` automatically. Nothing to configure.

---

## Step 0 — Check Node.js is available on your plan

**hPanel → Websites → harilokhesh.in → Deployments** (in the left sidebar).

- If you can create a **Node.js** application → continue below.
- If there's no Node.js option, your plan is Single or Premium, which has no
  Node support at all. Jump to [If Node isn't available](#if-node-isnt-available).

Note the Node version offered. Anything **18 or newer** is fine.

## Step 1 — Delete the folder-based subdomain

**Domains → Subdomains** → delete `tgbot.harilokhesh.in` (the red bin icon in
your screenshot).

It has to go, because the same name can't be both a static folder and an app.

## Step 2 — Create it as a Node.js app

**Websites → Add Website → Node.js**, then:

| Field | Value |
| --- | --- |
| Domain | `tgbot.harilokhesh.in` |
| Node version | newest offered (18+) |
| Application root | `tgbot` (or whatever hPanel suggests) |
| Startup file | `src/index.js` |
| Application URL | `tgbot.harilokhesh.in` |

## Step 3 — Upload the bot

Either connect the GitHub repo under **Deployments**, or upload manually:

**Files → File Manager**, go to the app root, and upload everything from
`D:\TgBot\node` **except**:

- `node_modules/` — Windows-specific, must be reinstalled on the server
- `bot.db`, `bot.db-shm`, `bot.db-wal` — start clean
- `.env` — set the values in hPanel instead (step 4)

Then install dependencies. If hPanel has an **NPM Install** button, use it.
Otherwise open **Advanced → SSH** (Business/Cloud plans include SSH):

```bash
cd ~/domains/harilokhesh.in/tgbot
npm install --omit=dev
npm run build          # confirms Node version, syntax, deps
```

`npm run build` prints which SQLite backend it picked — useful to keep.

## Step 4 — Environment variables

**hPanel → Environment variables** (the sidebar item in your screenshot). Add:

| Key | Value |
| --- | --- |
| `BOT_TOKEN` | your token from @BotFather |
| `ADMIN_IDS` | `8543810464` |
| `MODE` | `webhook` |
| `WEBHOOK_URL` | `https://tgbot.harilokhesh.in` |
| `WEBHOOK_PATH` | `/telegram` |
| `WEBHOOK_SECRET` | a long random string (see below) |
| `PORT` | leave unset — Hostinger injects it |
| `DB_PATH` | `bot.db` |

Generate the secret on your PC:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Using hPanel's environment variables instead of a `.env` file means your token
is never sitting in a file inside `public_html`.

> **`PORT` matters.** Hostinger assigns the port and passes it in as `PORT`. The
> bot already reads it, so leave the variable alone and don't hard-code 3000.

## Step 5 — Start it and check

Start the app from **Deployments**, then:

```
https://tgbot.harilokhesh.in/health
```

Expected:

```json
{"ok":true,"bot":"yourbotname","mode":"webhook","uptime":5}
```

Then confirm Telegram is happy:

```
https://api.telegram.org/bot<YOUR_TOKEN>/getWebhookInfo
```

You want your URL and **no** `last_error_message`.

Use **Runtime logs** in the sidebar to watch what the bot is doing.

**Stop the copy running on your Windows PC first** — two processes on one token
fight over updates.

---

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| `getWebhookInfo` shows `404` | `WEBHOOK_PATH` doesn't match — it must be exactly `/telegram` |
| `getWebhookInfo` shows `401` | `WEBHOOK_SECRET` changed after the webhook was set. Restart the app |
| `502 Bad Gateway` | App crashed or isn't listening on Hostinger's `PORT`. Check Runtime logs |
| `Cannot find module 'grammy'` | `npm install` didn't run in the app root |
| `ERR_UNKNOWN_BUILTIN_MODULE node:sqlite` | Old code. Pull the latest `src/` — the fallback handles this now |
| Bot answers, then goes quiet | The app was suspended for being idle. See below |
| `SQLITE_BUSY` after a crash | Stale lock; the bot clears it on the next start automatically |

## The real limitation

Shared hosting suspends idle applications. Webhook mode tolerates this far
better than polling — Telegram's request wakes the app — but the first message
after an idle period may be slow or dropped, and Telegram retries only a limited
number of times.

If you find the bot missing messages, that's the platform, not the code. A free
always-on host fixes it without costing anything:

| Host | Notes |
| --- | --- |
| **Fly.io** | Free allowance, persistent volume for `bot.db`. Best fit |
| **Oracle Cloud Free Tier** | A genuinely free always-on VM. Follow `DEPLOY.md` |
| **Render** | Free tier sleeps — same idle problem as here |

You can keep `tgbot.harilokhesh.in` either way: point a CNAME at the new host in
**hPanel → Domains → DNS Zone**.

## If Node isn't available

Single and Premium plans can't run Node at all — the folder only serves static
and PHP files. Options, cheapest first:

1. **Run it on your PC.** Set `MODE=polling`, no domain, certificate or hosting
   needed. Works immediately.
2. **Fly.io / Oracle free tier**, keeping the subdomain via CNAME.
3. **Upgrade to a Hostinger VPS** and follow `DEPLOY.md`.

---

## Backups

Everything — approvals, warnings, word list, welcomes, rules — lives in
`bot.db`. Download it periodically from File Manager, or over SSH:

```bash
cp ~/domains/harilokhesh.in/tgbot/bot.db ~/bot-$(date +%F).db
```
