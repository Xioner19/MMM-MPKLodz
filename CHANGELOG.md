# Changelog

## Unreleased

- Filter expired ITS entries and sort departures before applying the row limit.
- Use remaining seconds for both absolute and relative times. Update the countdown locally.
- Route responses to the requesting MagicMirror² instance and share concurrent requests for the same stop.
- Pause updates while hidden. Keep counting down recent results during brief outages and discard old results after 90 seconds.
- Use HTTPS and the built-in Node.js fetch API with a five-second timeout.
- Add a lockfile, ESLint, regression tests and Dependabot configuration.

## 1.0.0

- Show live bus and tram departures, vehicle amenities and ITS messages for a selected Łódź stop.
