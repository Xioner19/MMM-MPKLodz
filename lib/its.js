const { parseStringPromise } = require("xml2js");

const endpoint = "https://rozklady.lodz.pl/Home/GetTimetableReal";
const warsawDate = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Europe/Warsaw", year: "numeric", month: "2-digit", day: "2-digit"
});

function dateKey(ms) {
  return warsawDate.format(ms).replaceAll("-", "");
}

function stopNumber(value) {
  if ((typeof value !== "string" && typeof value !== "number") ||
      !/^\d{1,4}$/.test(String(value)) || Number(value) === 0) {
    throw new Error("Invalid ITS stop number");
  }
  // ITS busStopNum is the public stop code, not GTFS stop_id.
  return String(Number(value));
}

function serviceDateMatches(entry, observedAt, departureAt) {
  if (!entry.id) return true;
  if (entry.id === dateKey(observedAt) || entry.id === dateKey(departureAt)) return true;

  // A night trip can still belong to yesterday's service after midnight.
  if (!/^\d{8}$/.test(entry.id) || !/^\d+$/.test(entry.ts)) return false;
  const serviceDay = Date.parse(entry.id.replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3T00:00:00Z"));
  const extraDays = Math.floor(Number(entry.ts) / 86400);
  return extraDays === 1 && Number.isFinite(serviceDay) &&
    dateKey(serviceDay + 86400000) === dateKey(departureAt);
}

async function parseBoard(xml, stopId, observedAt) {
  const { Schedules } = await parseStringPromise(xml);
  const stop = Schedules?.Stop?.[0];
  if (!stop?.$?.name || stopNumber(stop.$.id) !== stopNumber(stopId)) {
    throw new Error("Unexpected ITS stop");
  }

  const departures = [];
  // The endpoint supplies the applicable service, including holiday schedules.
  for (const day of stop.Day ?? []) {
    for (const route of day.R ?? []) {
      const line = route.$?.nr?.trim();
      if (!line) continue;
      for (const { $: entry } of route.S ?? []) {
        // ITS can label old rows "<1min". Only s is a relative time in seconds,
        // even when th/tm and t contain an absolute clock time.
        if (!entry || !/^\d+$/.test(entry.s) || Number(entry.ts) < 0) continue;
        const seconds = Number(entry.s);
        const departureAt = observedAt + seconds * 1000;
        if (!Number.isFinite(new Date(departureAt).getTime()) ||
            !serviceDateMatches(entry, observedAt, departureAt)) continue;

        departures.push({
          route: line,
          direction: route.$.dir ?? "",
          type: route.$.vt === "T" ? "tram" : "bus",
          features: route.$.vuw?.trim() ?? "",
          clock: /^\d{1,2}:[0-5]\d$/.test(entry.t) ? entry.t : null,
          departureAt
        });
      }
    }
  }

  departures.sort((a, b) => a.departureAt - b.departureAt);
  return { stopName: stop.$.name, tickerMessage: stop.$.ds ?? "", observedAt, departures };
}

async function fetchBoard(stopId) {
  const url = new URL(endpoint);
  url.searchParams.set("busStopNum", stopNumber(stopId));
  let response;
  let xml;
  try {
    response = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (response.ok) xml = await response.text();
    else await response.body?.cancel();
  } catch (error) {
    // Limit automatic retries to transport failures. Bad XML is a different failure.
    if (error.name === "TimeoutError" || error instanceof TypeError) error.retryable = true;
    throw error;
  }

  if (!response.ok) {
    const error = new Error(`ITS HTTP ${response.status}`);
    error.status = response.status;
    error.retryAfter = response.headers.get("retry-after");
    error.retryable = [408, 500, 502, 503, 504].includes(response.status);
    throw error;
  }
  const observedAt = Date.parse(response.headers.get("date"));
  return parseBoard(xml, stopId, Number.isFinite(observedAt) ? observedAt : Date.now());
}

module.exports = { fetchBoard, parseBoard, stopNumber };
