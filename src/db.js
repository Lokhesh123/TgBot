import { config } from './config.js';
import { log } from './logger.js';
import { backend, Database } from './sqlite.js';

const db = new Database(config.dbPath);
db.pragma('journal_mode = WAL');

db.exec(`
  CREATE TABLE IF NOT EXISTS requests (
    user_id     INTEGER NOT NULL,
    chat_id     INTEGER NOT NULL,
    username    TEXT,
    first_name  TEXT,
    last_name   TEXT,
    chat_title  TEXT,
    status      TEXT NOT NULL,           -- approved | declined | pending
    reason      TEXT,
    dm_sent     INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (user_id, chat_id)
  );

  CREATE INDEX IF NOT EXISTS idx_requests_created ON requests (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_requests_status  ON requests (status);
  CREATE INDEX IF NOT EXISTS idx_requests_chat    ON requests (chat_id);

  CREATE TABLE IF NOT EXISTS chats (
    chat_id    INTEGER PRIMARY KEY,
    title      TEXT,
    last_seen  INTEGER NOT NULL
  );

  -- ---- moderation ----

  CREATE TABLE IF NOT EXISTS badwords (
    word       TEXT PRIMARY KEY,
    severity   INTEGER NOT NULL DEFAULT 1,   -- 1 = warn, 2 = severe (instant action)
    source     TEXT NOT NULL DEFAULT 'seed', -- seed | admin
    added_by   INTEGER,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS warnings (
    chat_id    INTEGER NOT NULL,
    user_id    INTEGER NOT NULL,
    count      INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (chat_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS violations (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    INTEGER NOT NULL,
    chat_title TEXT,
    user_id    INTEGER NOT NULL,
    username   TEXT,
    first_name TEXT,
    word       TEXT NOT NULL,
    severity   INTEGER NOT NULL DEFAULT 1,
    excerpt    TEXT,
    detail     TEXT,                        -- the blocked URL / channel name
    action     TEXT NOT NULL,               -- deleted | warned | muted | banned
    created_at INTEGER NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_viol_created ON violations (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_viol_user    ON violations (user_id);

  CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY,
    value TEXT
  );

  -- Per-chat welcome message, editable live with /setwelcome
  CREATE TABLE IF NOT EXISTS chat_settings (
    chat_id      INTEGER PRIMARY KEY,
    welcome_text TEXT,
    buttons      TEXT,     -- "Label - https://url | Label - https://url" per row
    enabled      INTEGER NOT NULL DEFAULT 1,
    last_msg_id  INTEGER,  -- previous welcome, deleted when the next one is posted
    rules        TEXT,     -- shown when the Rules button is tapped
    updated_at   INTEGER NOT NULL
  );
`);

// Lightweight migrations for databases created by an earlier version.
for (const [table, column, decl] of [
  ['chat_settings', 'rules', 'TEXT'],
  ['violations', 'detail', 'TEXT'],
]) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (cols.length && !cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
    log.info(`migrated: added ${table}.${column}`);
  }
}

const stmt = {
  upsertRequest: db.prepare(`
    INSERT INTO requests
      (user_id, chat_id, username, first_name, last_name, chat_title, status, reason, dm_sent, created_at)
    VALUES
      (@user_id, @chat_id, @username, @first_name, @last_name, @chat_title, @status, @reason, @dm_sent, @created_at)
    ON CONFLICT(user_id, chat_id) DO UPDATE SET
      username   = excluded.username,
      first_name = excluded.first_name,
      last_name  = excluded.last_name,
      chat_title = excluded.chat_title,
      status     = excluded.status,
      reason     = excluded.reason,
      dm_sent    = excluded.dm_sent,
      created_at = excluded.created_at
  `),

  markDmSent: db.prepare(`UPDATE requests SET dm_sent = 1 WHERE user_id = ? AND chat_id = ?`),

  upsertChat: db.prepare(`
    INSERT INTO chats (chat_id, title, last_seen) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET title = excluded.title, last_seen = excluded.last_seen
  `),

  countByStatus: db.prepare(`SELECT status, COUNT(*) AS n FROM requests GROUP BY status`),
  countSince: db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE status = 'approved' AND created_at >= ?`),
  totalUsers: db.prepare(`SELECT COUNT(DISTINCT user_id) AS n FROM requests`),
  perChat: db.prepare(`
    SELECT chat_id, chat_title, COUNT(*) AS n
    FROM requests WHERE status = 'approved'
    GROUP BY chat_id ORDER BY n DESC LIMIT 10
  `),
  recent: db.prepare(`
    SELECT user_id, username, first_name, chat_title, status, reason, created_at
    FROM requests ORDER BY created_at DESC LIMIT ?
  `),
  broadcastTargets: db.prepare(`
    SELECT DISTINCT user_id FROM requests WHERE status = 'approved' AND dm_sent = 1
  `),

  // ---- moderation ----
  addWord: db.prepare(`
    INSERT INTO badwords (word, severity, source, added_by, created_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(word) DO UPDATE SET severity = excluded.severity
  `),
  seedWord: db.prepare(`
    INSERT OR IGNORE INTO badwords (word, severity, source, added_by, created_at)
    VALUES (?, ?, 'seed', NULL, ?)
  `),
  delWord: db.prepare(`DELETE FROM badwords WHERE word = ?`),
  allWords: db.prepare(`SELECT word, severity, source FROM badwords ORDER BY severity DESC, word`),
  countWords: db.prepare(`SELECT COUNT(*) AS n FROM badwords`),

  getWarn: db.prepare(`SELECT count, updated_at FROM warnings WHERE chat_id = ? AND user_id = ?`),
  setWarn: db.prepare(`
    INSERT INTO warnings (chat_id, user_id, count, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(chat_id, user_id) DO UPDATE SET count = excluded.count, updated_at = excluded.updated_at
  `),
  clearWarn: db.prepare(`DELETE FROM warnings WHERE chat_id = ? AND user_id = ?`),
  clearWarnAll: db.prepare(`DELETE FROM warnings WHERE user_id = ?`),
  topWarned: db.prepare(`
    SELECT w.user_id, w.count,
           (SELECT username   FROM violations v WHERE v.user_id = w.user_id ORDER BY v.id DESC LIMIT 1) AS username,
           (SELECT first_name FROM violations v WHERE v.user_id = w.user_id ORDER BY v.id DESC LIMIT 1) AS first_name
    FROM warnings w WHERE w.chat_id = ? AND w.count > 0
    ORDER BY w.count DESC LIMIT ?
  `),

  addViolation: db.prepare(`
    INSERT INTO violations
      (chat_id, chat_title, user_id, username, first_name, word, severity, excerpt, detail, action, created_at)
    VALUES (@chat_id, @chat_title, @user_id, @username, @first_name, @word, @severity, @excerpt, @detail, @action, @created_at)
  `),
  violationStats: db.prepare(`SELECT action, COUNT(*) AS n FROM violations GROUP BY action`),
  violationsSince: db.prepare(`SELECT COUNT(*) AS n FROM violations WHERE created_at >= ?`),
  topWords: db.prepare(`
    SELECT word, COUNT(*) AS n FROM violations GROUP BY word ORDER BY n DESC LIMIT 10
  `),
  recentViolations: db.prepare(`
    SELECT chat_title, user_id, username, first_name, word, action, excerpt, detail, created_at
    FROM violations ORDER BY id DESC LIMIT ?
  `),
  recentLinks: db.prepare(`
    SELECT chat_title, user_id, username, first_name, word, action, excerpt, detail, created_at
    FROM violations
    WHERE word IN ('link', 'mention', 'forwarded post')
    ORDER BY id DESC LIMIT ?
  `),
  topLinks: db.prepare(`
    SELECT detail, COUNT(*) AS n FROM violations
    WHERE detail IS NOT NULL AND word IN ('link', 'mention', 'forwarded post')
    GROUP BY detail ORDER BY n DESC LIMIT ?
  `),
  countLinks: db.prepare(`
    SELECT COUNT(*) AS n FROM violations WHERE word IN ('link', 'mention', 'forwarded post')
  `),

  // ---- welcome ----
  getSettings: db.prepare(`SELECT * FROM chat_settings WHERE chat_id = ?`),
  setWelcomeText: db.prepare(`
    INSERT INTO chat_settings (chat_id, welcome_text, enabled, updated_at) VALUES (?, ?, 1, ?)
    ON CONFLICT(chat_id) DO UPDATE SET welcome_text = excluded.welcome_text, enabled = 1, updated_at = excluded.updated_at
  `),
  setWelcomeButtons: db.prepare(`
    INSERT INTO chat_settings (chat_id, buttons, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET buttons = excluded.buttons, updated_at = excluded.updated_at
  `),
  setWelcomeEnabled: db.prepare(`
    INSERT INTO chat_settings (chat_id, enabled, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
  `),
  setLastWelcome: db.prepare(`
    INSERT INTO chat_settings (chat_id, last_msg_id, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET last_msg_id = excluded.last_msg_id, updated_at = excluded.updated_at
  `),
  setRules: db.prepare(`
    INSERT INTO chat_settings (chat_id, rules, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(chat_id) DO UPDATE SET rules = excluded.rules, updated_at = excluded.updated_at
  `),
};

export const store = {
  saveRequest({ user, chat, status, reason = null, dmSent = false }) {
    stmt.upsertRequest.run({
      user_id: user.id,
      chat_id: chat.id,
      username: user.username ?? null,
      first_name: user.first_name ?? null,
      last_name: user.last_name ?? null,
      chat_title: chat.title ?? null,
      status,
      reason,
      dm_sent: dmSent ? 1 : 0,
      created_at: Date.now(),
    });
    stmt.upsertChat.run(chat.id, chat.title ?? null, Date.now());
  },

  markDmSent(userId, chatId) {
    stmt.markDmSent.run(userId, chatId);
  },

  stats() {
    const byStatus = Object.fromEntries(stmt.countByStatus.all().map((r) => [r.status, r.n]));
    const day = 24 * 60 * 60 * 1000;
    return {
      approved: byStatus.approved ?? 0,
      declined: byStatus.declined ?? 0,
      pending: byStatus.pending ?? 0,
      users: stmt.totalUsers.get().n,
      last24h: stmt.countSince.get(Date.now() - day).n,
      last7d: stmt.countSince.get(Date.now() - 7 * day).n,
      chats: stmt.perChat.all(),
    };
  },

  recent(limit = 15) {
    return stmt.recent.all(limit);
  },

  broadcastTargets() {
    return stmt.broadcastTargets.all().map((r) => r.user_id);
  },

  // ------------------------------------------------------------------ words

  seedWords(entries) {
    if (stmt.countWords.get().n > 0) return 0;
    let n = 0;
    for (const { word, severity } of entries) {
      stmt.seedWord.run(word, severity, Date.now());
      n++;
    }
    return n;
  },

  addWord(word, severity = 1, addedBy = null) {
    stmt.addWord.run(word.toLowerCase().trim(), severity, 'admin', addedBy, Date.now());
  },

  delWord(word) {
    return stmt.delWord.run(word.toLowerCase().trim()).changes > 0;
  },

  words() {
    return stmt.allWords.all();
  },

  // --------------------------------------------------------------- warnings

  /** Increment and return the new warning count, decaying stale warnings. */
  bumpWarning(chatId, userId, resetAfterMs) {
    const row = stmt.getWarn.get(chatId, userId);
    const stale = row && resetAfterMs > 0 && Date.now() - row.updated_at > resetAfterMs;
    const count = (stale || !row ? 0 : row.count) + 1;
    stmt.setWarn.run(chatId, userId, count, Date.now());
    return count;
  },

  warningCount(chatId, userId) {
    return stmt.getWarn.get(chatId, userId)?.count ?? 0;
  },

  clearWarnings(chatId, userId) {
    return stmt.clearWarn.run(chatId, userId).changes > 0;
  },

  /** Used when /unwarn is run in a DM, where there is no group context. */
  clearWarningsEverywhere(userId) {
    return stmt.clearWarnAll.run(userId).changes;
  },

  topWarned(chatId, limit = 10) {
    return stmt.topWarned.all(chatId, limit);
  },

  // ------------------------------------------------------------- violations

  logViolation({ chat, user, word, severity, excerpt, detail = null, action }) {
    stmt.addViolation.run({
      chat_id: chat.id,
      chat_title: chat.title ?? null,
      user_id: user.id,
      username: user.username ?? null,
      first_name: user.first_name ?? null,
      word,
      severity,
      excerpt: excerpt?.slice(0, 300) ?? null,
      detail: detail?.slice(0, 300) ?? null,
      action,
      created_at: Date.now(),
    });
  },

  modStats() {
    const byAction = Object.fromEntries(stmt.violationStats.all().map((r) => [r.action, r.n]));
    const day = 24 * 60 * 60 * 1000;
    return {
      deleted: byAction.deleted ?? 0,
      warned: byAction.warned ?? 0,
      muted: byAction.muted ?? 0,
      banned: byAction.banned ?? 0,
      last24h: stmt.violationsSince.get(Date.now() - day).n,
      last7d: stmt.violationsSince.get(Date.now() - 7 * day).n,
      words: stmt.countWords.get().n,
      topWords: stmt.topWords.all(),
    };
  },

  recentViolations(limit = 15) {
    return stmt.recentViolations.all(limit);
  },

  recentLinks(limit = 15) {
    return stmt.recentLinks.all(limit);
  },

  linkStats(limit = 10) {
    return { total: stmt.countLinks.get().n, top: stmt.topLinks.all(limit) };
  },

  // ------------------------------------------------------------------ welcome

  settings(chatId) {
    return stmt.getSettings.get(chatId) ?? null;
  },

  setWelcomeText(chatId, text) {
    stmt.setWelcomeText.run(chatId, text, Date.now());
  },

  setWelcomeButtons(chatId, buttons) {
    stmt.setWelcomeButtons.run(chatId, buttons, Date.now());
  },

  setWelcomeEnabled(chatId, enabled) {
    stmt.setWelcomeEnabled.run(chatId, enabled ? 1 : 0, Date.now());
  },

  setLastWelcome(chatId, messageId) {
    stmt.setLastWelcome.run(chatId, messageId, Date.now());
  },

  setRules(chatId, rules) {
    stmt.setRules.run(chatId, rules, Date.now());
  },

  rules(chatId) {
    return stmt.getSettings.get(chatId)?.rules ?? null;
  },

  close() {
    try {
      db.close();
    } catch (err) {
      log.warn('failed to close database:', err.message);
    }
  },
};

log.info(`database ready at ${config.dbPath} (${backend})`);
