const { retryDelay } = require("./retry-delay");

const base = "https://otwarte.miasto.lodz.pl/wp-content/uploads/2025/06/";
const FRESH_MS = 90000;
let schema;

function decodeFeed(bytes) {
  // Load the schema only on the first opted-in request.
  schema ??= require("protobufjs").loadSync(require.resolve("./realtime.proto")).lookupType("FeedMessage");
  const feed = schema.toObject(schema.decode(bytes), { longs: Number, arrays: true });
  if (feed.header?.gtfsRealtimeVersion !== "2.0" || (feed.header.incrementality ?? 0) !== 0) {
    throw new Error("Expected a complete GTFS Realtime 2.0 snapshot");
  }
  return feed;
}

function fresh(seconds, now, maxAge = FRESH_MS) {
  return Number.isSafeInteger(seconds) && seconds * 1000 <= now + 5000 && seconds * 1000 > now - maxAge;
}

async function fetchFeed(name, { request = fetch, now = Date.now, timeoutMs = 6000 } = {}) {
  const response = await request(base + name + ".bin", { signal: AbortSignal.timeout(timeoutMs) });
  if (response.status !== 200) {
    await response.body?.cancel();
    const error = new Error(`${name} HTTP ${response.status}`);
    error.retryMs = retryDelay(response.headers.get("retry-after"), now()) ||
      (response.status === 429 ? 60000 : 0);
    throw error;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error("GTFS Realtime feed too large");
    chunks.push(chunk);
  }
  const feed = decodeFeed(Buffer.concat(chunks));
  if (!fresh(feed.header.timestamp, now(), name === "alerts" ? 600000 : FRESH_MS)) {
    throw new Error(`Stale ${name} snapshot`);
  }
  return feed;
}

function uniqueTrips(feed, field) {
  const result = new Map();
  for (const entity of feed.entity) {
    const value = entity[field];
    const id = value?.trip?.tripId;
    if (!id || entity.isDeleted) continue;
    result.set(id, result.has(id) ? null : value);
  }
  return result;
}

// The Łódź feed normally repeats the delay at a single current stop, without
// a start date. Require a matching vehicle report before projecting it.
function currentDelay(update, vehicle, now) {
  if (!vehicle || !fresh(vehicle.timestamp, now) || !update.vehicle?.id ||
      vehicle.vehicle?.id !== update.vehicle.id || !vehicle.stopId ||
      vehicle.trip.routeId !== update.trip.routeId || vehicle.trip.scheduleRelationship ||
      (vehicle.trip.startDate && update.trip.startDate && vehicle.trip.startDate !== update.trip.startDate)) {
    return null;
  }
  let delay;
  for (const point of update.stopTimeUpdate) {
    if (point.scheduleRelationship || point.stopId !== vehicle.stopId ||
        point.stopSequence !== vehicle.currentStopSequence || !Number.isInteger(point.stopSequence)) return null;
    const event = point.departure ?? point.arrival;
    // Do not infer a delay from an omitted field or reinterpret an absolute time.
    if (!Number.isInteger(event?.delay) || event.time !== undefined ||
        (delay !== undefined && delay !== event.delay)) return null;
    delay = event.delay;
  }
  if (delay === undefined) return null;
  return {
    delay, sequence: vehicle.currentStopSequence, stopId: vehicle.stopId,
    startDate: update.trip.startDate || vehicle.trip.startDate, measuredAt: vehicle.timestamp
  };
}

function predictions(updates, positions, now) {
  const result = new Map();
  if (![updates, positions].every(feed => fresh(feed.header.timestamp, now))) return result;
  const versions = [updates.header.feedVersion, positions.header.feedVersion].filter(Boolean);
  if (new Set(versions).size > 1) return result;
  const vehicles = uniqueTrips(positions, "vehicle");
  for (const [id, update] of uniqueTrips(updates, "tripUpdate")) {
    if (!update || !fresh(update.timestamp, now) || !update.trip.routeId) continue;
    const { routeId, startDate, scheduleRelationship } = update.trip;
    const feedTime = Math.min(updates.header.timestamp, positions.header.timestamp, update.timestamp);
    // CANCELED / DELETED and SKIPPED need an explicit operating date.
    if (startDate && [3, 7].includes(scheduleRelationship)) {
      result.set(id, { routeId, startDate, canceled: true, expiresAt: feedTime * 1000 + FRESH_MS });
    } else if (!scheduleRelationship) {
      const skipped = startDate && update.stopTimeUpdate.filter(point => point.scheduleRelationship === 1);
      if (skipped?.length) {
        result.set(id, { routeId, startDate, skipped, expiresAt: feedTime * 1000 + FRESH_MS });
        continue;
      }
      const timing = currentDelay(update, vehicles.get(id), now);
      if (timing) result.set(id, {
        routeId, ...timing, expiresAt: Math.min(feedTime, timing.measuredAt) * 1000 + FRESH_MS
      });
    }
  }
  if (versions.length) {
    for (const info of result.values()) info.feedVersion = versions[0];
  }
  return result;
}

class RealtimeStore {
  constructor({ request = fetch, now = Date.now, warn = console.warn } = {}) {
    this.request = request;
    this.now = now;
    this.warn = warn;
    this.nextCheck = 0;
  }

  async get() {
    if (this.pending) return this.pending;
    if (this.now() < this.nextCheck) return this.latest;
    this.pending = this.refresh().finally(() => { this.pending = null; });
    return this.pending;
  }

  async refresh() {
    const responses = await Promise.allSettled(["trip_updates", "vehicle_positions"]
      .map(name => fetchFeed(name, { request: this.request, now: this.now })));
    const now = this.now();
    const errors = responses.filter(r => r.status === "rejected").map(r => r.reason);
    if (errors.length) {
      this.warn("[MMM-MPKLodz] GTFS Realtime:", errors.map(e => e.message).join(", "));
      this.nextCheck = now + Math.max(30000, ...errors.map(e => e.retryMs || 0));
      this.latest = null;
    } else {
      this.nextCheck = now + 15000;
      this.latest = predictions(responses[0].value, responses[1].value, now);
    }
    return this.latest;
  }
}

module.exports = { RealtimeStore, fetchFeed, decodeFeed, predictions };
