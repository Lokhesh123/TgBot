/**
 * SQLite that works on any Node 18+.
 *
 * Node 22.5+ ships `node:sqlite`, which is fastest and needs no dependency.
 * Older Node (shared hosting often caps at 18 or 20) falls back to
 * node-sqlite3-wasm — pure WebAssembly, no native build step, same file format.
 *
 * Set SQLITE_BACKEND=wasm to force the fallback, e.g. for testing.
 */
import fs from 'node:fs';
import process from 'node:process';

const force = (process.env.SQLITE_BACKEND ?? '').trim().toLowerCase();

let Native = null;
if (force !== 'wasm') {
  try {
    ({ DatabaseSync: Native } = await import('node:sqlite'));
  } catch {
    Native = null; // Node < 22.5
  }
}

let Wasm = null;
if (!Native) {
  try {
    // CommonJS package: the class hangs off the default export.
    const mod = await import('node-sqlite3-wasm');
    Wasm = mod.Database ?? mod.default?.Database;
    if (!Wasm) throw new Error('node-sqlite3-wasm did not export a Database class');
  } catch (err) {
    throw new Error(
      'No SQLite backend available. Either run Node 22.5+ (which has node:sqlite ' +
        'built in) or install the fallback with: npm install node-sqlite3-wasm\n' +
        `Original error: ${err.message}`
    );
  }
}

export const backend = Native ? 'node:sqlite' : 'node-sqlite3-wasm';

/**
 * node:sqlite takes bind values as varargs and accepts bare names for named
 * parameters. The wasm build takes a single array/object and looks parameter
 * names up literally, so `@user_id` in the SQL needs an `@user_id` key.
 */
function bindFor(args) {
  if (args.length === 0) return undefined;

  const [first] = args;
  const isNamed =
    args.length === 1 && first !== null && typeof first === 'object' && !Array.isArray(first);

  if (!isNamed) return args;

  const out = {};
  for (const [key, value] of Object.entries(first)) {
    out['@:$'.includes(key[0]) ? key : `@${key}`] = value;
  }
  return out;
}

class Statement {
  #inner;
  #wasm;

  constructor(inner, wasm) {
    this.#inner = inner;
    this.#wasm = wasm;
  }

  run(...args) {
    return this.#wasm ? this.#inner.run(bindFor(args)) : this.#inner.run(...args);
  }

  get(...args) {
    const row = this.#wasm ? this.#inner.get(bindFor(args)) : this.#inner.get(...args);
    return row ?? undefined;
  }

  all(...args) {
    return (this.#wasm ? this.#inner.all(bindFor(args)) : this.#inner.all(...args)) ?? [];
  }
}

/**
 * The wasm VFS locks by creating a "<db>.lock" directory. If the process is
 * killed mid-write it is left behind, and every later write fails with
 * SQLITE_BUSY. Only one bot instance may use the file anyway, so clearing a
 * leftover lock at startup is safe.
 */
function clearStaleLock(dbPath) {
  const lock = `${dbPath}.lock`;
  try {
    if (fs.existsSync(lock) && fs.statSync(lock).isDirectory()) {
      fs.rmdirSync(lock);
      console.warn(`[sqlite] removed a stale lock left by a previous crash: ${lock}`);
    }
  } catch {
    // A genuinely-held lock cannot be removed; SQLite will report it properly.
  }
}

export class Database {
  #inner;
  #wasm;

  constructor(path) {
    this.#wasm = !Native;
    if (this.#wasm) clearStaleLock(path);
    this.#inner = Native ? new Native(path) : new Wasm(path);
  }

  exec(sql) {
    return this.#inner.exec(sql);
  }

  /** PRAGMAs are best-effort — WAL is unavailable on some filesystems. */
  pragma(statement) {
    try {
      this.#inner.exec(`PRAGMA ${statement}`);
      return true;
    } catch {
      return false;
    }
  }

  prepare(sql) {
    return new Statement(this.#inner.prepare(sql), this.#wasm);
  }

  close() {
    return this.#inner.close();
  }
}
