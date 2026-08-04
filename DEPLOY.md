# Deploying to a subdomain (VPS)

## If your host asks for a "Build Command"

There is nothing to compile — this is plain ES modules, no bundler, no
TypeScript. Panels that require the field should get:

| Panel field | Value |
| --- | --- |
| Install command | `npm ci --omit=dev` (or `npm install --omit=dev`) |
| **Build command** | `npm run build` |
| Start command | `npm start` |
| Root / app directory | the folder containing `package.json` |
| Node version | **22.5 or newer** |
| Port | `3000` (or whatever `PORT` is set to) |

`npm run build` doesn't compile anything. It verifies the four things that
actually break a deploy — Node version, that every source file parses, that the
dependencies installed, and that the word list is readable — then exits 0. If
something is wrong it exits 1 with the reason, so the panel stops instead of
starting a bot that will crash-loop.

If the field can be left empty, leave it empty; nothing is lost.

---


Target setup: `https://bot.example.com` → nginx (TLS) → Node on `127.0.0.1:3000`.

The Node process never listens on a public interface. nginx terminates TLS and
proxies one path; everything else returns 404.

---

## 1. Node 22.5+

The bot uses Node's built-in `node:sqlite`, so an older Node will not start.

```bash
node -v          # must be >= 22.5
```

If it's older (Ubuntu/Debian ships something ancient):

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
```

## 2. Put the code on the server

```bash
sudo mkdir -p /opt/tgbot && sudo chown $USER:$USER /opt/tgbot
# from your PC:  scp -r D:\TgBot\node\* user@server:/opt/tgbot/
cd /opt/tgbot
npm ci --omit=dev        # or: npm install --omit=dev
```

Do **not** copy `node_modules` from Windows — install on the server.

## 3. Configure

```bash
cp .env.example .env
nano .env
```

Set at minimum:

```ini
BOT_TOKEN=123456:your-real-token
ADMIN_IDS=8543810464

MODE=webhook
WEBHOOK_URL=https://bot.example.com
WEBHOOK_PATH=/telegram
WEBHOOK_SECRET=paste-a-long-random-string
PORT=3000
HOST=127.0.0.1
```

Generate the secret:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Without `WEBHOOK_SECRET` anyone who guesses the path can post fake updates to
your bot. With it, requests missing the matching
`X-Telegram-Bot-Api-Secret-Token` header get a 401 and are never processed.

```bash
chmod 600 .env        # it holds your token
```

## 4. nginx

You already have a certificate on the subdomain, so add the proxy to that
server block:

```nginx
server {
    listen 443 ssl http2;
    server_name bot.example.com;

    ssl_certificate     /etc/letsencrypt/live/bot.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/bot.example.com/privkey.pem;

    # Telegram posts updates here
    location /telegram {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host              $host;
        proxy_set_header X-Real-IP         $remote_addr;
        proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;

        # Only Telegram's published ranges need to reach this
        allow 149.154.160.0/20;
        allow 91.108.4.0/22;
        deny  all;
    }

    location /health {
        proxy_pass http://127.0.0.1:3000;
    }

    location / { return 404; }
}
```

```bash
sudo nginx -t && sudo systemctl reload nginx
```

The `allow`/`deny` block is optional — the secret token already protects you —
but it keeps scanners out of your logs. Drop it if you use Cloudflare, since
requests would then arrive from Cloudflare's IPs instead.

## 5. systemd service

`/etc/systemd/system/tgbot.service`:

```ini
[Unit]
Description=Telegram Auto Approver + Moderation Bot
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=tgbot
WorkingDirectory=/opt/tgbot
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production

# hardening
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=/opt/tgbot

StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

```bash
sudo useradd -r -s /usr/sbin/nologin tgbot
sudo chown -R tgbot:tgbot /opt/tgbot
sudo systemctl daemon-reload
sudo systemctl enable --now tgbot
sudo systemctl status tgbot
```

## 6. Verify

```bash
# the bot itself
curl https://bot.example.com/health
# -> {"ok":true,"bot":"yourbot","mode":"webhook","uptime":12}

# what Telegram thinks
curl "https://api.telegram.org/bot<TOKEN>/getWebhookInfo"
```

`getWebhookInfo` should show your URL, `pending_update_count: 0` and **no**
`last_error_message`. Common values if something is wrong:

| `last_error_message` | Cause |
| --- | --- |
| `SSL error` / `certificate verify failed` | Incomplete chain — serve `fullchain.pem`, not `cert.pem` |
| `Connection refused` | Node isn't running, or nginx proxies to the wrong port |
| `Wrong response from the webhook: 404` | `WEBHOOK_PATH` doesn't match the nginx `location` |
| `Wrong response from the webhook: 401` | `WEBHOOK_SECRET` in `.env` differs from what was registered — restart the bot |

Logs:

```bash
sudo journalctl -u tgbot -f
```

## 7. Updating

```bash
cd /opt/tgbot
git pull                      # or scp the changed files
npm ci --omit=dev
sudo systemctl restart tgbot
```

The bot re-registers the webhook on every start, so config changes take effect
on restart.

---

## Switching back to polling

Set `MODE=polling` and restart. The bot calls `deleteWebhook` on startup in
polling mode, so the two never fight over updates — a leftover webhook would
otherwise silently starve long polling.

## Backups

Everything — approvals, warnings, word list, per-chat welcomes and rules — lives
in `bot.db`. Back it up with the SQLite CLI so you get a consistent copy while
the bot is running (the plain file has a `-wal` sidecar):

```bash
sqlite3 /opt/tgbot/bot.db ".backup '/root/backups/bot-$(date +%F).db'"
```

## Notes

- Only one process may consume updates for a token. Stop the local copy on your
  PC before starting the server one, or they'll fight.
- `PORT` is only the local port behind nginx. Change it if 3000 is taken.
- Running several bots on one server: give each its own directory, port,
  `WEBHOOK_PATH` and systemd unit.
