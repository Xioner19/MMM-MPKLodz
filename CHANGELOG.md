# Changelog

## Unreleased

- Add `config.schema.json` with defaults, allowed values and help text for module configuration editors.
- Restore blinking for imminent departure times in both layouts. Use steady red with `blink: false` or reduced motion enabled.
- Scroll long notices by default, keep short messages still and support `scrollMessages: false` for line wrapping.
- Align stop names with the left or right mirror region. Restore the localized Amenities heading and document how to turn on fading for both layouts.
- Restore still-future timetable entries in time order when a GTFS prediction expires and reject stale or future-dated ITS boards.
- Check expired service calendars at midnight, retain overnight departures when a new feed begins and avoid rewriting unchanged schedules.
- Stop scanning rows once the display limit is reached and add a seven-day lifecycle simulation on ARM64.
- Support `offlineFallback: "realtime"` to try matched Łódź trip and vehicle updates when ITS is unavailable. Keep scheduled times for trips without usable predictions.
- Add a manual `node --run check:realtime` diagnostic and exercise the expanded timetable index on ARM64.
- Add per-board `offlineFallback` for scheduled Łódź departures when ITS fails. It defaults to off.
- Import the city GTFS archive in a background worker, cache selected stops across restarts and apply service exceptions and night schedules.
- Add a repeatable large-feed check on Linux ARM64.
- Refresh the classic board and add `layout: "grouped"` to show multiple departure times by line, destination and vehicle type.
- Display the public stop code opposite the stop name. Fading now defaults to off. Explicit `fade` and `redThreshold` settings still apply.
- Support independent `lines`, `directions` and `updateInterval` options on each board. Existing configurations still show all lines and poll once per minute.
- Cache shared stop responses for up to 10 seconds, retry transient failures once and respect ITS throttling.
- Keep the message in place across refreshes when its text and stop name are unchanged.
- Filter expired ITS entries and sort departures before applying the row limit.
- Use remaining seconds for both absolute and relative times. Update the countdown locally.
- Route responses to the requesting MagicMirror² instance and share concurrent requests for the same stop.
- Pause updates while hidden. Keep counting down recent results during brief outages and discard old results after 90 seconds.
- Use HTTPS and the built-in Node.js fetch API with a five-second timeout.
- Add a lockfile, ESLint, regression tests and Dependabot configuration.

## 1.0.0

- Show live bus and tram departures, vehicle amenities and ITS messages for a selected Łódź stop.
