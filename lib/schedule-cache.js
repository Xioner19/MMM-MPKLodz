const { createWriteStream } = require("node:fs");
const { mkdir, mkdtemp, readFile, rename, rm, writeFile } = require("node:fs/promises");
const { homedir } = require("node:os");
const { join } = require("node:path");
const { pipeline } = require("node:stream/promises");
const { setTimeout: sleep } = require("node:timers/promises");
const { Worker } = require("node:worker_threads");
const { RealtimeStore } = require("./realtime");
const { stopNumber } = require("./its");
const { coversToday, scheduledBoard } = require("./schedule");

const url = "https://otwarte.miasto.lodz.pl/wp-content/uploads/2025/06/GTFS.zip";
const directory = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "mmm-mpklodz");
const CHECK_MS = 6 * 3600000;
const RETRY_MS = 15 * 60000;

function importInWorker(path, codes, realtimeCodes) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(require.resolve("./gtfs-worker"), { workerData: { path, codes, realtimeCodes } });
    const timer = setTimeout(() => worker.terminate(), 120000);
    let index;
    worker.once("error", reject);
    worker.once("message", result => { index = result; });
    worker.once("exit", code => {
      clearTimeout(timer);
      if (code === 0 && index) resolve(index);
      else reject(new Error("GTFS worker ended without returning a schedule"));
    });
  });
}

async function download(response, path) {
  let size = 0;
  await pipeline(response.body, async function* (chunks) {
    for await (const chunk of chunks) {
      size += chunk.length;
      if (size > 32 * 1024 * 1024) throw new Error("GTFS download too large");
      yield chunk;
    }
  }, createWriteStream(path));
}

class ScheduleCache {
  static forModules(modules) {
    const codes = new Set();
    const realtime = new Set();
    for (const entry of modules) {
      const mode = entry.config?.offlineFallback;
      if (entry.disabled || entry.module !== "MMM-MPKLodz" || ![true, "realtime"].includes(mode)) continue;
      try {
        const code = stopNumber(entry.config.stopId ?? "572");
        codes.add(code);
        if (mode === "realtime") realtime.add(code);
      } catch {
        // BoardStore reports bad stop numbers to the affected instance.
      }
    }
    return codes.size ? new ScheduleCache([...codes].sort(), { realtimeCodes: [...realtime].sort() }) : null;
  }

  constructor(codes, {
    dir = directory, request = fetch, now = Date.now, warn = console.warn, realtimeCodes = []
  } = {}) {
    this.codes = codes;
    this.realtimeCodes = realtimeCodes;
    if (realtimeCodes.length) this.realtime = new RealtimeStore({ request, now, warn });
    this.dir = dir;
    this.file = join(dir, "schedule-v1.json");
    this.request = request;
    this.now = now;
    this.warn = warn;
    this.nextCheck = 0;
  }

  // Read the previous index before serving requests. Never block startup on the network.
  async start() {
    try {
      const cache = JSON.parse(await readFile(this.file, "utf8"));
      if (!cache.index?.stops || !Array.isArray(cache.codes) || !Number.isFinite(cache.checked) ||
          !Array.isArray(cache.index.calendar) || !Array.isArray(cache.index.exceptions) ||
          Object.values(cache.index.stops).some(stop => !stop.name || !Array.isArray(stop.rows))) {
        throw new Error("Invalid GTFS cache");
      }
      const current = coversToday(cache.index, this.now());
      this.cache = cache;
      if (current && this.sameSelection() && cache.checked <= this.now()) {
        this.nextCheck = cache.checked + CHECK_MS;
      }
    } catch (error) {
      if (error.code !== "ENOENT") this.warn("[MMM-MPKLodz] GTFS cache:", error.message);
    }
    this.refresh();
  }

  sameSelection() {
    return this.cache?.codes.join(",") === this.codes.join(",") &&
      (this.cache.realtimeCodes ?? []).join(",") === this.realtimeCodes.join(",");
  }

  refresh() {
    if (this.pending || this.now() < this.nextCheck) return this.pending;
    this.pending = this.update().catch(error => {
      this.nextCheck = this.now() + RETRY_MS;
      this.warn("[MMM-MPKLodz] GTFS update:", error.message);
    }).finally(() => { this.pending = null; });
    return this.pending;
  }

  async update() {
    const headers = {};
    if (this.sameSelection() && coversToday(this.cache.index, this.now())) {
      if (this.cache.etag) headers["If-None-Match"] = this.cache.etag;
      if (this.cache.modified) headers["If-Modified-Since"] = this.cache.modified;
    }
    const response = await this.request(url, { headers, signal: AbortSignal.timeout(60000) });
    const unchanged = response.status === 304 && Object.keys(headers).length;
    if (!unchanged && response.status !== 200) {
      await response.body?.cancel();
      throw new Error(`GTFS HTTP ${response.status}`);
    }

    await mkdir(this.dir, { recursive: true });
    const temp = await mkdtemp(join(this.dir, "update-"));
    try {
      let next = this.cache;
      if (!unchanged) {
        const archive = join(temp, "GTFS.zip");
        await download(response, archive);
        const index = await importInWorker(archive, this.codes, this.realtimeCodes);
        if (!coversToday(index, this.now())) throw new Error("No GTFS service today");
        next = {
          codes: this.codes, realtimeCodes: this.realtimeCodes, index,
          etag: response.headers.get("etag"), modified: response.headers.get("last-modified")
        };
      }
      const cache = { ...next, checked: this.now() };
      const path = join(temp, "schedule.json");
      await writeFile(path, JSON.stringify(cache));
      await rename(path, this.file);
      this.cache = cache;
      this.nextCheck = cache.checked + CHECK_MS;
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  async get(value, mode) {
    const code = stopNumber(value);
    if (!this.codes.includes(code)) return null;
    // Allow a first import to finish quickly when only ITS is offline.
    if (!this.cache?.index.stops[code] && this.pending) {
      // Leave room for two 5 s ITS attempts, the 1 s retry and up to 6 s for
      // both parallel feeds before the next possible 20 s polling interval.
      const waitMs = mode === "realtime" ? 2000 : 5000;
      await Promise.race([this.pending, sleep(waitMs, null, { ref: false })]);
    }
    const index = this.cache?.index;
    const enabled = mode === "realtime" && this.realtimeCodes.includes(code) &&
      this.cache?.realtimeCodes?.includes(code) && index?.stops[code] && index.traces;
    const updates = enabled ? await this.realtime.get() : null;
    return scheduledBoard(index, code, this.now(), updates);
  }
}

module.exports = ScheduleCache;
