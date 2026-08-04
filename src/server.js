import http from 'node:http';
import { webhookCallback } from 'grammy';
import { config } from './config.js';
import { log } from './logger.js';

/**
 * Webhook mode: nginx terminates TLS on the subdomain and proxies to this
 * plain-HTTP server on 127.0.0.1, so nothing here is exposed to the internet
 * directly.
 */
export async function startWebhook(bot, allowedUpdates) {
  await bot.init();

  const handleUpdate = webhookCallback(bot, 'http', {
    secretToken: config.webhookSecret || undefined,
    // Telegram retries on timeout; returning instead of throwing keeps a slow
    // update (a big broadcast, say) from producing a noisy stack trace.
    onTimeout: 'return',
    timeoutMilliseconds: 30_000,
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(
        JSON.stringify({
          ok: true,
          bot: bot.botInfo.username,
          mode: 'webhook',
          uptime: Math.round(process.uptime()),
        })
      );
    }

    if (req.method === 'POST' && url.pathname === config.webhookPath) {
      return handleUpdate(req, res).catch((err) => {
        log.error(`webhook handler: ${err.message}`);
        if (!res.headersSent) res.writeHead(500).end();
      });
    }

    res.writeHead(404, { 'content-type': 'text/plain' }).end('Not found');
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, resolve);
  });
  log.info(`listening on http://${config.host}:${config.port}${config.webhookPath}`);

  const url = `${config.webhookUrl}${config.webhookPath}`;
  await bot.api.setWebhook(url, {
    allowed_updates: allowedUpdates,
    secret_token: config.webhookSecret || undefined,
    drop_pending_updates: false,
    max_connections: 40,
  });
  log.info(`@${bot.botInfo.username} is running (webhook -> ${url})`);

  const info = await bot.api.getWebhookInfo();
  if (info.last_error_message) {
    log.warn(`Telegram reported a previous webhook error: ${info.last_error_message}`);
  }

  return server;
}

/** Remove the webhook so long polling can take over next time. */
export async function stopWebhook(bot, server) {
  await new Promise((resolve) => server.close(resolve));
  log.info('http server closed');
}
