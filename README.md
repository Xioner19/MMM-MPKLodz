# MMM-MPKLodz

A [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) module for bus and tram departures in Łódź, Poland. It displays the line, destination, departure time, optional vehicle amenities and messages from [ITS Łódź](https://rozklady.lodz.pl/).

This is an unofficial module. The City of Łódź provides the data. The module has no affiliation with MPK Łódź, ZDiT or ITS.

| A · Classic (default) | B · Grouped |
| --- | --- |
| ![Chronological departures at Piotrkowska Centrum](example.png) | ![The same departures grouped by line and destination](example-grouped.png) |

Both screenshots show the same ten departures from ITS Łódź on 28 December 2026 with fading enabled. The stop name follows the side of the mirror. In a right-hand region such as `bottom_right` the name appears on the right and the public stop code on the left.

## Installation

Use a Node.js version supported by your MagicMirror² installation. The module uses the built-in fetch API. Development checks run on Node.js 22 and 24.

```bash
cd ~/MagicMirror/modules
git clone https://github.com/Xioner19/MMM-MPKLodz.git
cd MMM-MPKLodz
npm ci --omit=dev
```

Add the module to your configuration and restart MagicMirror².

## Update

```bash
cd ~/MagicMirror/modules/MMM-MPKLodz
git pull --ff-only
npm ci --omit=dev
```

Restart MagicMirror² and reload any remote browser clients together so both sides use the same notification format. Existing configuration entries still work. See the [changelog](CHANGELOG.md) for details.

## Configuration

Add this entry to the `modules` array in `config/config.js`.

```js
{
  module: "MMM-MPKLodz",
  position: "bottom_right",
  config: {
    stopId: "572",
    layout: "classic",
    scrollMessages: true,
    fade: true,
    fadePoint: 0.25,
    maxEntries: 10,
    redThreshold: 2,
    blink: true,
    showAmenities: true
  }
},
```

### Choosing a layout

Each module instance has its own `layout` setting. Existing configurations use **A**. To switch to **B**, set `layout: "grouped"` in the module's `config` object and restart MagicMirror².

- **A · `"classic"`** shows one departure per row in chronological order. The amenities column disappears when there are no amenities. In narrow columns, icons move below the destination.
- **B · `"grouped"`** combines departures with the same line, destination and vehicle type. The earliest remaining departure determines each group's position. Each time keeps its own vehicle icons and red highlight.

Both layouts filter departures first, then take the next `maxEntries` departures. Grouping happens last. For example, two line 8 trams to Cm. Zarzew and one line 19 tram use three departures and form two groups. A bus and a tram with the same line and destination remain separate.

### Messages and fading

The module scrolls a long ITS message in one line and keeps short messages still. The beginning and end pause briefly. Refreshing the departures leaves an unchanged message in place. Set `scrollMessages: false` to wrap the text across lines. The module also wraps messages when the browser requests reduced motion.

In both layouts, imminent departure times blink red once per second. With `redThreshold: 2` this starts when fewer than three minutes remain, including for times shown as a clock. Set `blink: false` for steady red. The module also keeps the time steady when the browser requests reduced motion.

The example above enables fading. With `fade: true`, `fadePoint: 0.25` and ten visible rows, the first three stay bright and the remaining seven gradually dim. In the grouped layout the effect applies to whole groups. Setting `fadePoint` alone has no effect when `fade` is off.

### Choosing a stop

Use the public number printed on the stop or shown in [ITS Łódź](https://rozklady.lodz.pl/). Check the direction carefully. Several platforms may have the same name. To display more than one board, add a separate module entry for each stop.

For example, `"572"` and `"0572"` both select Piotrkowska Centrum. This number corresponds to `busStopNum` in ITS and `stop_code` in the [city GTFS download](https://otwarte.miasto.lodz.pl/transport_komunikacja/). The internal GTFS `stop_id` can point to a different stop.

### Filtering a board

To show only line 10B towards Olechów on the Retkinia platform, replace the example module entry with this one.

```js
{
  module: "MMM-MPKLodz",
  position: "bottom_right",
  config: {
    stopId: "1370",
    lines: ["10B"],
    directions: ["Olechów"],
    updateInterval: 30000
  }
},
```

- Leave a list empty or omit it to accept all values. Use `lines: ["10A", "10B", 12]` to match any of those three lines. A filter for `"10"` matches neither `"10A"` nor `"10B"`.
- Directions match the full ITS destination. Capitalization, extra spaces and Polish accents are ignored, so `"olechow"` matches `"OLECHÓW"`. Keep abbreviations and punctuation as shown on the board.
- When both filters are set, a departure must match both lists. Each instance applies its own filters before the departure limit. Stop-wide service messages remain visible.
- In live mode, filters select from the upcoming departures supplied by ITS. If no rows match, the table is empty until a matching departure appears. To check a destination label, temporarily remove the direction filter.

### Options

The [configuration schema](config.schema.json) describes the inner `config` object for one board. Editors such as MMM-Remote-Control and MMM-ConfigEditor can use it for help text, defaults and dropdowns. Keep `module` and `position` outside `config`. All settings are optional.

| Option | Default | Description |
| --- | --- | --- |
| `stopId` | `"572"` | Public stop number, with or without leading zeros. |
| `offlineFallback` | `false` | Use `true` for the local timetable or `"realtime"` for verified GTFS estimates with a timetable backup. |
| `lines` | `[]` | List of complete line identifiers as strings or integers. |
| `directions` | `[]` | List of destination names as strings. |
| `updateInterval` | `60000` | Refresh interval in milliseconds, an integer from 20000 to 60000. |
| `layout` | `"classic"` | Choose `"classic"` for individual departures or `"grouped"` for groups by line, destination and vehicle type. |
| `scrollMessages` | `true` | Scroll only messages wider than the board. Set to `false` to wrap long messages. |
| `fade` | `false` | Set to `true` to dim later rows or groups. |
| `fadePoint` | `0.25` | Fraction of the list before fading starts, from 0 to 1. |
| `maxEntries` | `10` | Maximum number of upcoming departures to show, a positive integer. |
| `redThreshold` | `2` | Highlight each departure in red when the remaining whole minutes are at or below this value. Set to `-1` to disable both color and blinking. |
| `blink` | `true` | Blink only the highlighted times. Set to `false` to keep them steadily red. |
| `showAmenities` | `true` | Show vehicle features reported by ITS, such as low floors, air conditioning and bicycle transport. |

## Data and refresh behavior

The module requests the [ITS departure board](https://rozklady.lodz.pl/Home/GetTimetableReal?busStopNum=572) over HTTPS once per minute by default while visible. The 20–60 second range keeps polling within the lifetime of a live board. Invalid filters or intervals show a configuration error and pause requests for the affected instance.

Instances using the same stop share in-flight requests and reuse the original response for up to 10 seconds. The helper caches at most 64 unfiltered boards. A timeout, network failure or HTTP 408, 500, 502, 503 or 504 triggers one retry after a second. If ITS asks clients to wait via `Retry-After`, the helper pauses new network requests across all stops. HTTP 429 without a usable delay pauses requests for one minute.

The module updates countdowns locally between requests. It rejects ITS responses that are at least 90 seconds old or more than five seconds ahead of the server running MagicMirror². Keep the system clock synchronized. A clock time such as `15:42` stays in clock format.

By default, if a refresh fails, the module shows the error and keeps counting down the last successful response until it is 90 seconds old. It removes departed vehicles even during an outage. A working network connection is required to fetch new departures.

### Optional offline timetable

Set `offlineFallback: true` in the `config` of each board that should keep working during ITS outages. For example, to enable scheduled departures on the Retkinia board, use the following configuration and restart MagicMirror² with an internet connection.

```js
{
  module: "MMM-MPKLodz",
  position: "bottom_right",
  config: {
    stopId: "1370",
    offlineFallback: true,
    lines: ["10B"],
    directions: ["Olechów"]
  }
},
```

- ITS stays primary. If ITS fails the freshness check or is unreachable, the module can show scheduled times for the next 12 hours. A valid empty ITS board or an empty filter result never triggers a switch. A successful refresh restores the live board.
- Scheduled departures use Warsaw clock times and a notice in the existing message area. They contain no live delay, cancellation or vehicle equipment information. The same filters and row limit apply. Destination spelling can differ between the two sources.
- The module reads service dates, holiday exceptions and night trips from the [City of Łódź GTFS schedule](https://otwarte.miasto.lodz.pl/transport_komunikacja/). For example, `25:10` belongs to the previous service day and normally appears as `01:10`. The last stop of a trip and stops where boarding is prohibited are excluded.
- The first import requires a connection. One background worker processes the [archive](https://otwarte.miasto.lodz.pl/wp-content/uploads/2025/06/GTFS.zip) for all enabled stops together. The cache contains selected departures and the service calendar. Realtime mode also keeps the stop sequences and timing patterns for the relevant trips. The helper uses `$XDG_CACHE_HOME/mmm-mpklodz/schedule-v1.json` or `~/.cache/mmm-mpklodz/schedule-v1.json`. The file survives a restart. Changing the selected stops requires a new import.
- The helper checks for updates at startup and on requests when six hours have elapsed. If the cached feed does not cover the new day in Łódź, it checks at the first poll after midnight. An unchanged response (HTTP 304) leaves the file untouched, so restarting may trigger another conditional request. A failed update keeps the previous index and delays the next check for 15 minutes. Cached timetables can miss recent changes. If no applicable schedule is available, the usual error handling applies.

When a new ZIP starts today, a scheduled trip listed under yesterday’s date may still be running. The helper keeps remaining night departures for the same public stop number and name. If the new schedule already has the same line, destination and time, it takes precedence.

### Optional GTFS Realtime estimates

Use `offlineFallback: "realtime"` instead of `true` to try the city’s [GTFS Realtime feeds](https://otwarte.miasto.lodz.pl/transport_komunikacja/) during ITS outages. Restart MagicMirror² online after changing modes so the worker can update the index. The default `false` and the timetable-only setting `true` keep their existing behavior.

- A fresh ITS board always wins, even if it is empty. The helper requests `trip_updates.bin` and `vehicle_positions.bin` only when ITS fails or returns stale data. Boards share the downloads for 15 seconds. Both files download in parallel with a six-second timeout.
- During GTFS fallback, a countdown in minutes is an estimate. A clock time such as `17:12` is scheduled. The existing message area explains the difference. Normal ITS formatting returns automatically on recovery.
- Estimates use the reported delay at the vehicle’s current stop. The delay may change before the vehicle reaches your stop. If an estimate expires while both the estimated and scheduled departure are still ahead, the board restores the scheduled time and reorders the rows. Departures from a terminus often have only a scheduled time.
- The module checks the trip, route, vehicle, stop ID, sequence and service day. It rejects conflicting reports, data at least 90 seconds old, offsets over two hours and current-stop predictions more than 15 minutes from the vehicle report. Explicitly dated cancellations and skipped stops are omitted when they match the schedule.
- If a feed fails, the module falls back to the local timetable. It retries the feeds after at least 30 seconds and respects longer `Retry-After` delays. Vehicle reports stay in memory. The helper does not save coordinates or vehicle histories.

## Translations

English (`en`), Polish (`pl`), German (`de`) and Ukrainian (`uk`) are available for the column headings and fallback notices. The city supplies stop names, destinations and ITS messages in Polish.

## Development

For development, use the latest patch release of Node.js 22.x or 24.x. Pass script arguments after `--`.

```bash
npm ci
node --run check
```

The check runs ESLint and the Node.js test suite. Tests use local XML and GTFS fixtures and require no live transport service. To report a problem, include the public stop number, the date and time in Łódź, your Node.js and MagicMirror² versions and the expected departure in a [GitHub issue](https://github.com/Xioner19/MMM-MPKLodz/issues).

### Simulating a week of operation

Run `node --run check:lifecycle` to simulate two boards sharing a stop, refreshing every 20 seconds, losing ITS access periodically and resuming after suspension. Use `node --run check:lifecycle -- /path/to/GTFS.zip` to substitute a local Łódź timetable for the generated one. The simulation makes no network requests.

The check tracks outstanding requests, timers, row limits and daily JavaScript heap use after garbage collection. It advances a simulated clock and skips DOM rendering. Use the results to check for growing memory use in module logic. Browser and MagicMirror² process memory require separate measurements.

### Checking live feeds

Run `node --run check:realtime` for a one-time network check of all three city feeds. It reports snapshot ages, entity counts and how many trip reports match vehicle reports before checking stops or service dates. This diagnostic allows 12 seconds per request. A successful response can contain zero alerts. The module uses ITS for service messages and only checks `alerts.bin` in this diagnostic.

### Checking large imports

Run `node --run check:gtfs` to generate and import a temporary ZIP with 1.4 million stop times, or `node --run check:gtfs -- /path/to/GTFS.zip` to measure a local Łódź archive. Both commands select five public stops. They leave the live cache untouched. Add `--realtime` to include the second streaming pass that builds the path index. CI runs `node --run check:gtfs -- --realtime` on Linux ARM64.

The command reports parser time, index size and peak process RSS. Timing excludes fixture generation, downloads and MagicMirror². Peak RSS includes fixture generation when applicable. The 64 MiB limit applies to V8 old space only. ARM64 runner results cannot predict performance on a specific Raspberry Pi.

## License

[MIT](LICENSE.md)
