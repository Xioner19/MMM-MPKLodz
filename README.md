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

### Options

| Option | Default | Description |
| --- | --- | --- |
| `stopId` | `"572"` | Public stop number, with or without leading zeros. |
| `fade` | `true` | Gradually dim later rows. |
| `fadePoint` | `0.25` | Fraction of the list before fading starts, from 0 to 1. |
| `maxEntries` | `10` | Maximum number of upcoming departures to show. |
| `redThreshold` | `2` | Highlight rows whose remaining whole minutes are at or below this value. |
| `showAmenities` | `true` | Show vehicle features reported by ITS, such as low floors, air conditioning and bicycle transport. |

## Data and refresh behavior

The module requests the [ITS departure board](https://rozklady.lodz.pl/Home/GetTimetableReal?busStopNum=572) over HTTPS once per minute while visible. Simultaneous requests for the same stop share one network call. The module updates countdowns locally between requests. A clock time such as `15:42` stays in clock format.

If a refresh fails, the module shows the error and keeps counting down the last successful response until it is 90 seconds old. It removes departed vehicles even during an outage. A working network connection is required to fetch new departures.

## Translations

English (`en`), Polish (`pl`), German (`de`) and Ukrainian (`uk`) are available for the column headings. Stop names and service messages come from ITS in Polish.

## Development

```bash
npm ci
npm run check
```

The check runs ESLint and the Node.js test suite. Tests use local XML samples and require no live transport service. To report a problem, include the public stop number, the date and time in Łódź, your Node.js and MagicMirror² versions and the expected departure in a [GitHub issue](https://github.com/Xioner19/MMM-MPKLodz/issues).

## License

[MIT](LICENSE.md)
