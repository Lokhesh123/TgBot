import { config } from './config.js';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 };
const threshold = LEVELS[config.logLevel] ?? LEVELS.info;

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

const emit = (level, fn, args) => {
  if (LEVELS[level] < threshold) return;
  fn(`${stamp()} ${level.toUpperCase().padEnd(5)}`, ...args);
};

export const log = {
  debug: (...a) => emit('debug', console.log, a),
  info: (...a) => emit('info', console.log, a),
  warn: (...a) => emit('warn', console.warn, a),
  error: (...a) => emit('error', console.error, a),
};
