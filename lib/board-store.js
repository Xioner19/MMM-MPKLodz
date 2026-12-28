const { setTimeout: sleep } = require("node:timers/promises");
const { fetchBoard, stopNumber } = require("./its");

const CACHE_MS = 10000;
const MAX_BOARDS = 64;

function retryDelay(value, now) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isFinite(date) ? Math.max(0, date - now) : 0;
}

// Share the unfiltered board across all module instances and browser clients.
class BoardStore {
  constructor({ load = fetchBoard, now = Date.now, wait = sleep } = {}) {
    this.load = load;
    this.now = now;
    this.wait = wait;
    this.pending = new Map();
    this.cache = new Map();
    this.retryAt = 0;
  }

  async get(value) {
    const id = stopNumber(value);
    const cached = this.cache.get(id);
    if (cached && this.now() < cached.until) return cached.board;
    this.cache.delete(id);

    if (!this.pending.has(id)) {
      const request = this.refresh(id).finally(() => this.pending.delete(id));
      this.pending.set(id, request);
    }
    return this.pending.get(id);
  }

  async refresh(id) {
    for (let attempt = 0; ; attempt++) {
      if (this.now() < this.retryAt) throw new Error("ITS temporarily unavailable");
      try {
        const board = await this.load(id);
        const now = this.now();
        // Reusing a response must never extend its original lifetime.
        const until = Math.min(now, board.observedAt) + CACHE_MS;
        if (until > now) {
          if (this.cache.size >= MAX_BOARDS) this.cache.delete(this.cache.keys().next().value);
          this.cache.set(id, { board, until });
        }
        return board;
      } catch (error) {
        const now = this.now();
        const delay = retryDelay(error.retryAfter, now);
        if (delay || error.status === 429) {
          // Respect server throttling across stops, including retries in progress.
          this.retryAt = Math.max(this.retryAt, now + (delay || 60000));
          throw error;
        }
        if (attempt > 0 || !error.retryable) throw error;
        await this.wait(1000);
      }
    }
  }
}

module.exports = BoardStore;
