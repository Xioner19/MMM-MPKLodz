# MMM-MPKLodz

A [MagicMirror²](https://github.com/MagicMirrorOrg/MagicMirror) module for bus and tram departures in Łódź, Poland. It displays the line, destination, departure time, optional vehicle amenities and messages from [ITS Łódź](https://rozklady.lodz.pl/).

This is an unofficial module. The City of Łódź provides the data. The module has no affiliation with MPK Łódź, ZDiT or ITS.

![Example departure board](example.png)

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
    fade: true,
    fadePoint: 0.25,
    maxEntries: 10,
    redThreshold: 2,
    showAmenities: true
  }
},
```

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
- When both filters are set, a departure must match both lists. Each instance applies its own filters before the row limit. Stop-wide service messages remain visible.
- In live mode, filters select from the upcoming departures supplied by ITS. If no rows match, the table is empty until a matching departure appears. To check a destination label, temporarily remove the direction filter.

### Options

| Option | Default | Description |
| --- | --- | --- |
| `stopId` | `"572"` | Public stop number, with or without leading zeros. |
| `offlineFallback` | `false` | Cache the city timetable for this stop and use it during ITS outages. |
| `lines` | `[]` | List of complete line identifiers as strings or integers. |
| `directions` | `[]` | List of destination names as strings. |
| `updateInterval` | `60000` | Refresh interval in milliseconds, an integer from 20000 to 60000. |
| `fade` | `true` | Gradually dim later rows. |
| `fadePoint` | `0.25` | Fraction of the list before fading starts, from 0 to 1. |
| `maxEntries` | `10` | Maximum number of upcoming departures to show. |
| `redThreshold` | `2` | Highlight rows whose remaining whole minutes are at or below this value. |
| `showAmenities` | `true` | Show vehicle features reported by ITS, such as low floors, air conditioning and bicycle transport. |

## Data and refresh behavior

The module requests the [ITS departure board](https://rozklady.lodz.pl/Home/GetTimetableReal?busStopNum=572) over HTTPS once per minute by default while visible. The 20–60 second range keeps polling within the lifetime of a live board. Invalid filters or intervals show a configuration error and pause requests for the affected instance.

Instances using the same stop share in-flight requests and reuse the original response for up to 10 seconds. The helper caches at most 64 unfiltered boards. A timeout, network failure or HTTP 408, 500, 502, 503 or 504 triggers one retry after a second. If ITS asks clients to wait via `Retry-After`, the helper pauses new network requests across all stops. HTTP 429 without a usable delay pauses requests for one minute.

The module updates countdowns locally between requests. A clock time such as `15:42` stays in clock format.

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

- ITS stays primary. If it fails or its response is over 90 seconds old, the module can show scheduled times for the next 12 hours. A valid empty ITS board or an empty filter result never triggers a switch. A successful refresh restores the live board.
- Scheduled departures use Warsaw clock times and a notice in the existing message area. They contain no live delay, cancellation or vehicle equipment information. The same filters and row limit apply. Destination spelling can differ between the two sources.
- The module reads service dates, holiday exceptions and night trips from the [City of Łódź GTFS schedule](https://otwarte.miasto.lodz.pl/transport_komunikacja/). For example, `25:10` belongs to the previous service day and normally appears as `01:10`. The last stop of a trip and stops where boarding is prohibited are excluded.
- The first import requires a connection. One background worker processes the [archive](https://otwarte.miasto.lodz.pl/wp-content/uploads/2025/06/GTFS.zip) for all enabled stops together. Only the selected departures and calendar are kept. The helper uses `$XDG_CACHE_HOME/mmm-mpklodz/schedule-v1.json` or `~/.cache/mmm-mpklodz/schedule-v1.json`. The file survives a restart. Changing the selected stops requires a new import.
- The helper checks for updates at startup and on requests when six hours have elapsed. A failed update keeps the previous index and delays the next check for 15 minutes. Cached timetables can miss recent changes. If no applicable schedule is available, the usual error handling applies.

## Translations

English (`en`), Polish (`pl`), German (`de`) and Ukrainian (`uk`) are available for the column headings and scheduled service notice. The city supplies stop names, destinations and ITS messages in Polish.

## Development

```bash
npm ci
npm run check
```

The check runs ESLint and the Node.js test suite. Tests use local XML and GTFS fixtures and require no live transport service. To report a problem, include the public stop number, the date and time in Łódź, your Node.js and MagicMirror² versions and the expected departure in a [GitHub issue](https://github.com/Xioner19/MMM-MPKLodz/issues).

### Checking large imports

Run `npm run check:gtfs` to generate and import a temporary ZIP with 1.4 million stop times, or `npm run check:gtfs -- /path/to/GTFS.zip` to measure a local Łódź archive. Both commands select five public stops. They leave the live cache untouched. CI runs the synthetic case on Linux ARM64.

The command reports parser time, index size and peak process RSS. Timing excludes fixture generation, downloads and MagicMirror². Peak RSS includes fixture generation when applicable. The 64 MiB limit applies to V8 old space only. ARM64 runner results cannot predict performance on a specific Raspberry Pi.

## License

[MIT](LICENSE.md)
