const { pipeline } = require("node:stream/promises");
const { crc32 } = require("node:zlib");
const csv = require("csv-parser");
const { openPromise } = require("yauzl");

const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

// Read only named tables. Never extract ZIP paths or buffer the entire stop_times table.
async function readTable(zip, entries, name, visit) {
  const entry = entries.get(name + ".txt");
  if (!entry || entry.uncompressedSize > 192 * 1024 * 1024) {
    throw new Error(`Missing or oversized GTFS table: ${name}`);
  }
  const input = await zip.openReadStreamPromise(entry);
  let checksum = 0;
  let count = 0;
  const parser = csv({
    mapHeaders: ({ header }) => header.replace(/^\uFEFF/, ""),
    strict: true, maxRowBytes: 65536
  });
  await pipeline(input, async function* (chunks) {
    for await (const chunk of chunks) {
      checksum = crc32(chunk, checksum);
      yield chunk;
    }
  }, parser, async rows => {
    for await (const row of rows) {
      visit(row);
      count++;
    }
  });
  if (checksum !== entry.crc32 || !count) throw new Error(`Corrupt or empty GTFS table: ${name}`);
  return count;
}

function readTime(value) {
  const match = /^(\d{1,2}):([0-5]\d):([0-5]\d)$/.exec(value);
  if (!match || Number(match[1]) >= 48) throw new Error("Invalid GTFS departure time");
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
}

function date(value) {
  if (!/^\d{8}$/.test(value)) throw new Error("Invalid GTFS date");
  return value;
}

async function buildIndex(zip, entries, codes, realtimeCodes) {
  const read = (name, visit) => readTable(zip, entries, name, visit);
  const index = { calendar: [], exceptions: [], stops: {} };
  await read("agency", row => {
    if (row.agency_timezone !== "Europe/Warsaw") throw new Error("Unexpected GTFS time zone");
  });
  await read("feed_info", row => {
    index.start = date(row.feed_start_date);
    index.end = date(row.feed_end_date);
    index.version = row.feed_version;
  });

  if (entries.has("calendar.txt")) {
    await read("calendar", row => {
      const days = weekdays.map(day => row[day]);
      if (!row.service_id || days.some(value => !["0", "1"].includes(value))) {
        throw new Error("Invalid GTFS calendar");
      }
      index.calendar.push({
        id: row.service_id, days: days.join(""), start: date(row.start_date), end: date(row.end_date)
      });
    });
  }
  if (entries.has("calendar_dates.txt")) {
    await read("calendar_dates", row => {
      if (!row.service_id || !["1", "2"].includes(row.exception_type)) {
        throw new Error("Invalid GTFS exception");
      }
      index.exceptions.push({ id: row.service_id, date: date(row.date), added: row.exception_type === "1" });
    });
  }

  const routes = new Map();
  await read("routes", row => {
    routes.set(row.route_id, { route: row.route_short_name, type: row.route_type === "0" ? "tram" : "bus" });
  });
  const selected = new Map();
  const tracked = new Set();
  const traces = new Map();
  const stopIds = new Map();
  await read("stops", row => {
    if (realtimeCodes.length) stopIds.set(row.stop_id, row.stop_id);
    if (!/^\d{1,4}$/.test(row.stop_code)) return;
    const code = String(Number(row.stop_code));
    if (!codes.includes(code)) return;
    if (!row.stop_id || !row.stop_name || index.stops[code] || selected.has(row.stop_id)) {
      throw new Error(`Invalid or ambiguous GTFS stop: ${code}`);
    }
    const stop = { id: row.stop_id, name: row.stop_name, rows: [] };
    index.stops[code] = stop;
    selected.set(row.stop_id, stop);
    if (realtimeCodes.includes(code)) tracked.add(stop);
  });
  if (!selected.size) throw new Error("No configured stops in GTFS");

  // Łódź also publishes departure times at termini. Find the final sequence
  // independently of file order, including stops outside our selection.
  const last = new Map();
  const candidates = new Map();
  index.stopTimeCount = await read("stop_times", row => {
    const trip = row.trip_id;
    const sequence = Number(row.stop_sequence);
    if (!trip || !row.stop_id || !row.stop_sequence || !Number.isSafeInteger(sequence) || sequence < 0) {
      throw new Error("Invalid GTFS stop sequence");
    }
    if (sequence > (last.get(trip) ?? -1)) last.set(trip, sequence);
    const stop = selected.get(row.stop_id);
    if (!stop || row.pickup_type === "1" || !row.departure_time) return;
    if (!candidates.has(trip)) candidates.set(trip, []);
    candidates.get(trip).push({
      stop, sequence, seconds: readTime(row.departure_time), headsign: row.stop_headsign
    });
  });

  const services = new Set([...index.calendar, ...index.exceptions].map(row => row.id));
  await read("trips", row => {
    const tripId = row.trip_id;
    if (!candidates.has(tripId)) return;
    const route = routes.get(row.route_id);
    if (!route?.route || !services.has(row.service_id)) throw new Error("Incomplete GTFS trip");
    for (const { stop, sequence, seconds, headsign } of candidates.get(tripId)) {
      if (sequence === last.get(tripId)) continue;
      if (tracked.has(stop) && !traces.has(tripId)) {
        traces.set(tripId, { routeId: row.route_id, points: [] });
      }
      stop.rows.push({
        tripId, sequence, seconds, service: row.service_id, ...route, direction: headsign || row.trip_headsign
      });
    }
    candidates.delete(tripId);
  });
  if (candidates.size || ![...selected.values()].some(stop => stop.rows.length)) {
    throw new Error("Missing GTFS trips or departures");
  }
  if (traces.size) {
    // Only opt-in stops need upstream stop IDs and times. A second streaming
    // pass avoids retaining the paths of every trip, even with shuffled rows.
    await read("stop_times", row => {
      const trace = traces.get(row.trip_id);
      if (!trace) return;
      const sequence = Number(row.stop_sequence);
      const time = row.arrival_time || row.departure_time;
      if (!time || !stopIds.has(row.stop_id)) return;
      const seconds = readTime(time);
      trace.origin ??= seconds;
      trace.points.push(sequence, stopIds.get(row.stop_id), seconds - trace.origin);
    });

    // Trips at different hours often have the same stop sequence and timing.
    // Store each relative pattern once, indexed by sequence for fast lookups.
    const patterns = new Map();
    index.patterns = [];
    index.traces = Object.create(null);
    for (const [id, { points, origin, routeId }] of traces) {
      const key = JSON.stringify(points);
      if (!patterns.has(key)) {
        const entries = {};
        for (let i = 0; i < points.length; i += 3) {
          const sequence = points[i];
          if (entries[sequence]) throw new Error("Ambiguous GTFS sequence");
          entries[sequence] = [points[i + 1], points[i + 2]];
        }
        patterns.set(key, index.patterns.length);
        index.patterns.push(entries);
      }
      index.traces[id] = { routeId, origin, pattern: patterns.get(key) };
    }
  }
  return index;
}

async function importSchedule(path, codes, realtimeCodes = []) {
  const zip = await openPromise(path, { autoClose: false });
  try {
    const entries = new Map();
    for await (const entry of zip.eachEntry()) {
      if (entries.has(entry.fileName)) throw new Error("Duplicate GTFS table");
      entries.set(entry.fileName, entry);
    }
    return await buildIndex(zip, entries, codes, realtimeCodes);
  } finally {
    zip.close();
  }
}

module.exports = { importSchedule };
