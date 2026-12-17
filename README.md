# Mazda OBD

A diagnostic web app for petrol cars with OBD-II. It talks to a Bluetooth LE ELM327-type adapter straight from Chrome on Android, records cold starts, reads and clears fault codes, keeps a service log, and prepares the data for Claude.

Plain HTML, CSS and JavaScript: no build step, no server, no dependencies. All data stays in the browser (IndexedDB). The only outside call is to `api.anthropic.com`, and only if you add your own API key.

## Run it

Any static host works, but Bluetooth and offline use need `https://` or `localhost`.

```powershell
powershell -ExecutionPolicy Bypass -File tools\serve.ps1
```

Then open http://localhost:8080. **Try it without a car** starts demo mode: a simulated adapter and a 3 °C cold start.

## Tests

- In a browser: open `/tests/index.html` on the local server.
- With Node 22 or newer: `npm test`.

Both run the same files.

## How it fits together

| Part | Files |
|---|---|
| ELM327 replies, PIDs, fault codes (no browser code, unit tested) | `js/obd/elm.js`, `pids.js`, `dtc.js` |
| Command queue, timeouts, set-up, polling | `js/obd/session.js`, `poller.js` |
| Simulated car and adapter | `js/obd/simulator.js` |
| Web Bluetooth | `js/ble.js`, `js/obd/ble-pick.js` (known adapter services) |
| The one connection, real or demo, with auto-reconnect | `js/connection.js` |
| Recorder, statistics, health checks, diagnosis packet | `js/recorder.js`, `js/analysis.js` |
| Claude API and conversations | `js/claude.js`, `js/chat.js` |
| Storage, settings, backup | `js/db.js` |
| Service categories and reminder intervals | `js/car.js` |
| Screens | `js/views/` |
| Offline cache | `sw.js` |

Data flows one way: adapter → `ElmSession` → `Poller` → `conn` → screens and recorder. Demo mode only swaps the Bluetooth transport for a simulated one, so it runs the same code as a real car.

## Add a PID

Add a line to `PIDS` in `js/obd/pids.js`:

```js
// pid, key, label, unit, data bytes, decimals, tier, decode
[0x2f, 'fuel', 'Fuel level', '%', 1, 0, 'rare', (d) => (d[0] * 100) / 255],
```

It is then polled if the car supports it, and appears under "All values" and in the live snapshot for Claude. `fast` is read every cycle, `medium` in rotation, `rare` now and then.

**Mazda-specific (mode 22):** put the mode in front of the PID. `0x221234` sends `221234` and expects `62 12 34` plus data:

```js
// The ID and formula are made up: replace them with the real ones.
[0x221234, 'iac', 'IAC duty', '%', 1, 1, 'fast', (d) => (d[0] * 100) / 255],
```

Cars do not list their mode 22 PIDs, so these are always tried and retried every 30 s if they fail. Check the raw reply in Settings → Adapter log. `7F 22 31` means the car does not know the ID. Requests go to all ECUs; if one only answers when addressed directly, add for example `'ATSH7E0'` (engine ECU) to the set-up commands in `session.js`. Other ECUs then stop answering.

**To record it too,** add its key to `FIELDS` and `CSV_DECIMALS` in `js/analysis.js`, and a chart to `CHARTS` in `js/views/recording.js`. Older recordings keep working.

## Publish a change

- A new file must also be listed in `FILES` in `sw.js`, or it will not work offline.
- The app opens from its cache and updates in the background, so a new version shows the **second** time it is opened.

## Limits

- Chrome on Android or desktop only: iPhones and iPads have no Web Bluetooth.
- Bluetooth LE adapters only, not classic Bluetooth or Wi-Fi ones.
- The health checks are rules of thumb, not a diagnosis.
