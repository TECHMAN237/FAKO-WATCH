# Fako Watch seismoscope (Wokwi-simulated ESP32)

Firmware for a **simulated** low-cost digital seismoscope: an ESP32 DevKitC with an MPU6050
accelerometer, running in the [Wokwi](https://wokwi.com) simulator inside VS Code. It is
device `FKO-SC01` in the Fako Watch network. Every reading it sends carries `"firmware": "wokwi"`, so
the backend and the dashboard can tell simulated data apart from real hardware.

It samples the accelerometer at 100 Hz, detects horizontal shaking, and sends one reading per
event to `ingest-seismoscope`. It also sends a heartbeat every 15 s and polls for remote
`shake` commands every 2 s (the admin "Trigger simulation" button).

## Wiring (`diagram.json`)

| Part | Pin | ESP32 |
|---|---|---|
| MPU6050 | SDA / SCL | GPIO21 / GPIO22 |
| MPU6050 | VCC / GND | 3V3 / GND |
| SHAKE button (red) | one leg / other leg | GPIO12 / GND (`INPUT_PULLUP`) |
| NETWORK button (blue) | one leg / other leg | GPIO14 / GND (`INPUT_PULLUP`) |
| Orange LED | anode, then cathode to a 220 Î© resistor | GPIO2, then GND |
| Serial monitor | RX / TX | TX / RX (115200 baud) |

Axes: **X = East, Y = North**. GPIO12 is an ESP32 strapping pin. That doesn't matter in Wokwi, but use
another GPIO on real hardware.

Keyboard shortcuts in the simulator (click the diagram first): `s` = SHAKE, `n` = NETWORK.

## Setup

1. Install PlatformIO (VS Code extension, or `pip install platformio`) and the **Wokwi for VS Code**
   extension. The Wokwi license for VS Code must be active. Community licenses expire every
   30 days: renew with F1 â†’ "Wokwi: Request a New License".
2. Secrets: copy `secrets.example.ini` to `secrets.ini` (git-ignored) and fill it in:
   ```ini
   [secrets]
   device_code = FKO-SC01
   api_base = https://<project-ref>.supabase.co/functions/v1
   device_key = <key for FKO-SC01>
   ```
   The device key for `FKO-SC01` is in `scripts/.device_keys.json`, which
   `bun scripts/provision_devices.ts` generates. The database stores only its hash. Never commit it.
3. **Path with two spaces.** PlatformIO (SCons) collapses double spaces in paths. Inside
   `...\Reactor  Hackathon\...`, `pio run` fails with "Nothing to build". Create a junction once and
   build and simulate from it. You don't need admin rights:
   ```powershell
   New-Item -ItemType Junction -Path "$env:USERPROFILE\fako-seismoscope" -Target "<repo>\firmware\seismoscope"
   ```
   Then open `%USERPROFILE%\fako-seismoscope` as the VS Code folder. Files edited there are the repo files.
4. Build: in the junction folder, run `pio run` (or use the PlatformIO Build button). The first build downloads the ESP32 toolchain
   and Arduino core (about 370 MB). The platform is pinned to `espressif32@6.13.0` (Arduino-ESP32 2.0.17).
   The build produces `.pio/build/esp32dev/firmware.bin` / `.elf`, which `wokwi.toml` points to.
5. Start the simulator: open `diagram.json`, then F1 â†’ **"Wokwi: Start Simulator"**. If Wokwi says
   `wokwi.toml` was not found, open the `firmware/seismoscope` folder itself as the VS Code workspace
   (File â†’ Open Folder). Build first so that `firmware.bin` exists. Rebuild after every change to
   `main.cpp` or `secrets.ini`. The secrets are compiled into the firmware.

## DRY RUN vs LIVE

If `device_key` still contains `REPLACE` or `api_base` contains `YOUR_`, the firmware runs in
**DRY RUN** mode. It still detects events and keeps the queue, but every request is printed as
`[HTTP] DRY RUN POST <url> <json>` instead of being sent, and command polling is off. With real
values the banner says `mode: LIVE` and requests go to the Edge Functions with the
`x-device-key` header.

## Buttons and LED

- **SHAKE**: adds a damped synthetic wave on top of the sensor signal: 4 Hz, 0.12 g peak, 3 s,
  exponential decay, along azimuth 45Â° (NE).
- **NETWORK**: toggles a *simulated* offline mode. Wi-Fi stays connected, but the device behaves
  offline. Readings go to a RAM queue (max 50; when full, the oldest is dropped and a log line says so).
  The device stops polling and sending heartbeats. Press NETWORK again and all queued readings go out
  as **one** batch (JSON array) with their original `recordedAt` and `"buffered": true`.
- **LED**: solid during an event window, slow blink (1 s on / 1 s off) while offline.
- You can also drag the MPU6050's accelX / accelY sliders: a change above 0.03 g triggers a
  `sensor` event.

## Detection and the displacement estimate

- At boot, 200 samples (2 s) give the X/Y baseline. Keep the board still while it calibrates.
- Horizontal magnitude `sqrt(xÂ² + yÂ²)` (baseline removed, plus any synthetic wave) above
  **0.03 g** opens a **3 s** event window. A longer injected wave stretches the window, up to 15 s.
  The window tracks the peak g and its X/Y components.
- Direction is the 8-way compass label of the peak vector (N, NE, E, SE, S, SW, W, NW).
  `majorAxisAzimuthDeg` is that azimuth folded into [0, 180).
- **`peakDisplacementMm` is an ESTIMATE, not a measurement.** It assumes a **4 Hz dominant
  frequency**: `disp_mm = a_peak[m/sÂ²] / (2Ï€Â·4 Hz)Â² Ã— 1000`. For example, 0.12 g gives 1.86 mm.
  Real ground motion at another frequency gives a different displacement.

## Serial log legend

| Tag | Meaning |
|---|---|
| `[EVENT]` | calibration, SHAKE / injected waves, event triggered / closed (peak, direction, estimate) |
| `[QUEUE]` | readings stored while offline, drops when full, batch replay |
| `[SYNC]` | NTP time, clock offset against the server's `serverTime` |
| `[CMD]` | remote commands: received, fired (with lateness), acked |
| `[HTTP]` | status code, method and endpoint, e.g. `[HTTP] 201 POST ingest-seismoscope (640 ms)` |
| `[NET]` | Wi-Fi state and the simulated offline mode |

Empty command polls (200 with no commands) are not logged after the first one, so the monitor stays readable.

## Remote `shake` command

`GET device-commands` returns `shake` commands with `{amplitude_g, duration_s, freq_hz, fire_at, azimuth_deg?}`.
The device waits until `fire_at` (UTC) and injects that wave. If `fire_at` has already passed, it fires
at once and reports the delay as `lateMs`. When the event window closes and the reading has been sent
(or queued), the device acks with `POST device-commands/ack`. The ack has `status: "done"` and the
`firedAt`, `lateMs`, `peakG`, `peakDisplacementMm`, `direction`, `readingId` and
`delivered` (`sent` / `queued` / `dry_run`). The reading itself carries `commandId` and `runId`.
Unknown commands are acked as `failed` with a note. HTTP calls are never started while an event
window is open or within 3 s of a scheduled `fire_at`, so sampling isn't paused at those moments.

## HTTPS caveat

The firmware uses `WiFiClientSecure::setInsecure()`, which **skips TLS certificate verification**.
That is acceptable for this demo only. A real device must pin the CA certificate. One TLS connection
is reused (keep-alive) because handshakes are slow in the simulator. The first request after boot
can take several seconds.

## Demo checklist

1. Boot: banner shows `mode: LIVE`, then `[NET] WiFi... OK`, `[SYNC] NTP time acquired`,
   `[EVENT] calibration done`, `[HTTP] 200 GET device-commands`, `[HTTP] 200 POST sensor-heartbeat`.
2. Press **SHAKE**: `[EVENT] button: injecting ...`, `[EVENT] triggered`, the LED lights for about 3 s, then
   `[EVENT] 1.86 mm est. displacement ..., peak 0.120 g, NE ...`, then `[HTTP] 201 POST ingest-seismoscope`.
3. Press **NETWORK** (LED blinks), press **SHAKE** 3 times (wait for each window to close).
   You should see three `[QUEUE] offline: stored ... (n/50)` lines.
4. Press **NETWORK** again: `[QUEUE] sending 3 queued reading(s) as one batch` and **one**
   `[HTTP] 201 POST ingest-seismoscope`, then `accepted 3`.
5. In the admin web, click **Trigger simulation** â†’ **Start simulation**. You should see
   `[HTTP] 200 GET device-commands (... 1 command(s))`, `[CMD] shake received (fire in 8.6s)`,
   `[SYNC] fire_at ..., device clock ... (UTC, +40 ms vs server)`, then `[CMD] shake executed on time (late 3 ms)`,
   `[EVENT] triggered (command)` (orange LED on), `[EVENT] 1.2 mm est. displacement ..., peak 0.078 g, NE ...`,
   `[HTTP] 201 POST ingest-seismoscope` (reading stored), `[HTTP] 200 POST device-commands/ack`
   and `[CMD] acked ...: done, reading sent`.
