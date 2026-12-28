const DAY = 86400000;
const zone = "Europe/Warsaw";
const date = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const clock = new Intl.DateTimeFormat("en-GB", {
  timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23"
});

function dateKey(ms) {
  return date.format(ms).replaceAll("-", "");
}

// In GTFS the service day starts 12 real hours before local noon. The
// offset at midnight can be different on days when the clocks change.
function serviceStart(utcDay) {
  const hour = Number(clock.format(utcDay + DAY / 2).slice(0, 2));
  return utcDay - (hour - 12) * 3600000;
}

function activeServices(index, utcDay) {
  const key = dateKey(utcDay);
  const active = new Set();
  if (key < index.start || key > index.end) return active;
  const weekday = new Date(utcDay).getUTCDay();
  for (const row of index.calendar) {
    if (row.start <= key && key <= row.end && row.days[weekday] === "1") active.add(row.id);
  }
  for (const row of index.exceptions) {
    if (row.date !== key) continue;
    if (row.added) active.add(row.id);
    else active.delete(row.id);
  }
  return active;
}

function coversToday(index, now) {
  return activeServices(index, Date.parse(date.format(now))).size > 0;
}

function scheduledBoard(index, code, now) {
  const stop = index?.stops[code];
  if (!stop) return null;
  const today = Date.parse(date.format(now));
  const until = now + DAY / 2;
  const departures = [];
  // Include yesterday's 24:xx services and the next day after an evening
  // request. The extra day handles 47:xx on a short clock-change weekend.
  for (let day = today - 2 * DAY; day <= today + DAY; day += DAY) {
    const start = serviceStart(day);
    if (start > until || start + 2 * DAY <= now) continue;
    const services = activeServices(index, day);
    if (!services.size) continue;
    for (const row of stop.rows) {
      if (!services.has(row.service)) continue;
      const departureAt = start + row.seconds * 1000;
      if (departureAt < now || departureAt > until) continue;
      departures.push({
        route: row.route, direction: row.direction, type: row.type, features: "",
        clock: clock.format(departureAt), departureAt
      });
    }
  }
  if (!departures.length) return null;
  departures.sort((a, b) => a.departureAt - b.departureAt);
  return { scheduled: true, observedAt: now, stopName: stop.name, departures };
}

module.exports = { coversToday, scheduledBoard };
