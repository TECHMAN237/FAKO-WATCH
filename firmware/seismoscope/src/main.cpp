#include <Arduino.h>

// Fako Watch seismoscope firmware for a Wokwi-simulated ESP32 + MPU6050 (provenance "wokwi").
//
// What it does:
//   - samples the MPU6050 at 100 Hz (non-blocking scheduler), removes a boot-time X/Y baseline,
//     detects horizontal shaking above 0.03 g, and turns each 3 s event window into one reading;
//   - SHAKE button / remote "shake" command inject a damped synthetic wave on top of the sensor;
//   - NETWORK button toggles a simulated offline mode (RAM queue, replayed as ONE batch);
//   - talks to the Fako Watch Edge Functions: ingest-seismoscope, sensor-heartbeat,
//     device-commands (poll) and device-commands/ack.
// Axes: X = East, Y = North. Serial log tags: [EVENT] [QUEUE] [SYNC] [CMD] [HTTP] [NET].

#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <Adafruit_Sensor.h>
#include <ArduinoJson.h>
#include <math.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>

// ---------------------------------------------------------------------------
// Build-time secrets (platformio.ini -> secrets.ini). Fallbacks keep the sketch compilable.
// ---------------------------------------------------------------------------
#ifndef FAKO_DEVICE_CODE
#define FAKO_DEVICE_CODE "FKO-SC01"
#endif
#ifndef FAKO_API_BASE
#define FAKO_API_BASE "https://YOUR_PROJECT_REF.supabase.co/functions/v1"
#endif
#ifndef FAKO_DEVICE_KEY
#define FAKO_DEVICE_KEY "REPLACE_WITH_DEVICE_KEY"
#endif

static const char* const DEVICE_CODE = FAKO_DEVICE_CODE;
static const char* const DEVICE_KEY = FAKO_DEVICE_KEY;
static const char* const FIRMWARE = "wokwi";
static const char* const REGION_ID = "fako";

// ---------------------------------------------------------------------------
// Pins and tuning
// ---------------------------------------------------------------------------
static const char* const WIFI_SSID = "Wokwi-GUEST";
static const char* const WIFI_PASS = "";
static const int WIFI_CHANNEL = 6;  // Wokwi-GUEST is on channel 6: skips the scan, connects faster

static const uint8_t PIN_SDA = 21;
static const uint8_t PIN_SCL = 22;
static const uint8_t PIN_SHAKE = 12;  // GPIO12 is a strapping pin (flash voltage): fine in Wokwi, use another GPIO on real hardware.
static const uint8_t PIN_NETWORK = 14;
static const uint8_t PIN_LED = 2;

static const uint32_t SAMPLE_PERIOD_US = 10000;  // 100 Hz
static const int CALIB_SAMPLES = 200;            // ~2 s of samples averaged into the X/Y baseline
static const float TRIGGER_G = 0.03f;            // horizontal magnitude that opens an event window
static const float REARM_G = 0.024f;             // must drop below this (for REARM_SAMPLES) before the next trigger
static const int REARM_SAMPLES = 10;
static const float BASELINE_ALPHA = 0.0005f;     // slow baseline tracking while idle (time constant ~20 s at 100 Hz)
static const uint32_t EVENT_WINDOW_MS = 3000;
static const uint32_t EVENT_WINDOW_MAX_MS = 15000;  // a long injected wave can stretch the window up to this
static const float DOMINANT_FREQ_HZ = 4.0f;      // ASSUMED dominant frequency for the displacement estimate
static const float G0 = 9.80665f;                // m/s^2 per g

static const float SHAKE_AMPLITUDE_G = 0.12f;    // SHAKE button wave
static const float SHAKE_DURATION_S = 3.0f;
static const float SHAKE_FREQ_HZ = 4.0f;
static const float SHAKE_AZIMUTH_DEG = 45.0f;

static const uint32_t POLL_INTERVAL_MS = 2000;
static const uint32_t POLL_ERROR_BACKOFF_MS = 10000;
static const uint32_t HEARTBEAT_INTERVAL_MS = 15000;
static const uint32_t FIRST_HEARTBEAT_NTP_WAIT_MS = 10000;  // first heartbeat waits this long for NTP
static const uint16_t HTTP_TIMEOUT_MS = 8000;
static const uint32_t TLS_HANDSHAKE_TIMEOUT_S = 10;  // TLS handshakes are slow in simulation
static const uint32_t HTTP_IDLE_RECONNECT_MS = 30000;
static const uint32_t QUIET_BEFORE_FIRE_MS = 3000;   // no HTTP call when a command fires within this time
static const uint32_t ACK_RETRY_MS = 3000;
static const uint8_t ACK_MAX_TRIES = 10;
static const uint32_t DEBOUNCE_MS = 20;
static const uint32_t PRESS_LOCKOUT_MS = 200;

static const int QUEUE_MAX = 50;   // also the ingest batch limit
static const int MAX_COMMANDS = 8;
static const size_t ID_LEN = 40;   // UUID (36) + NUL, rounded up

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
enum Trigger : uint8_t { TRIG_SENSOR = 0, TRIG_BUTTON, TRIG_COMMAND };
static const char* triggerName(uint8_t t) {
  return t == TRIG_BUTTON ? "button" : (t == TRIG_COMMAND ? "command" : "sensor");
}

static char apiBase[192];
static char apiHost[128];  // host part of apiBase, for the DNS check and logs
static bool dryRun = false;
static bool firstHttpLogged = false;

static Adafruit_MPU6050 mpu;
static bool mpuOk = false;

// Calibration / detection
static int calibCount = 0;
static double calibSumX = 0, calibSumY = 0;
static float baseX = 0, baseY = 0;
static bool armed = true;
static int quietSamples = 0;
static uint32_t nextSampleUs = 0;

// Synthetic wave added on top of the sensor signal
struct Wave {
  bool active;
  uint32_t startMs;
  float ampG, freqHz, durS, sinAz, cosAz, t1, tau;
  uint8_t trigger;
  int8_t cmdSlot;  // -1 when not started by a remote command
};
static Wave wave = {};

// Open event window
struct EventWin {
  bool open;
  uint32_t startMs, endMs;
  float peakG, peakE, peakN;
  uint8_t trigger;
  char commandId[ID_LEN], runId[ID_LEN];
};
static EventWin ev = {};

// One finished reading (queued until it is delivered)
struct Reading {
  uint32_t tMillis;   // millis() at the trigger
  int64_t epochMs;    // UTC epoch ms of the trigger (0 until the clock is synced)
  float peakG, peakE, peakN, durS;
  uint8_t trigger;
  bool buffered;
  char commandId[ID_LEN], runId[ID_LEN];
};
static Reading queueBuf[QUEUE_MAX];
static int qHead = 0, qCount = 0;
static uint32_t nextFlushMs = 0;
static uint8_t flushFails = 0;

// Remote commands
enum CmdState : uint8_t { CMD_FREE = 0, CMD_WAITING, CMD_FIRED, CMD_READY };
struct Command {
  CmdState state;
  char id[ID_LEN], runId[ID_LEN];
  float ampG, durS, freqHz, azDeg;
  int64_t fireAtMs;            // UTC epoch ms, 0 = as soon as possible
  uint32_t firedAtMillis;
  int64_t firedAtEpochMs;
  int32_t lateMs;
  bool ok, triggered;
  float peakG, dispMm;
  char dir[4];
  char readingId[48];
  char note[96];
  uint8_t ackTries;
  uint32_t nextAckMs;
};
static Command cmds[MAX_COMMANDS];
static char lastCommandId[ID_LEN] = "";
static const char* lastCommandStatus = nullptr;

// Network / clock
static bool simOffline = false;
static bool wifiUp = false;
static uint32_t wifiUpSinceMs = 0;
static bool ntpStarted = false;
static bool timeSynced = false;
static int64_t syncEpochMs = 0;
static uint32_t syncMillis = 0;
static uint32_t lastClockCheckMs = 0;
static uint32_t nextPollMs = 0;
static bool pollLoggedOnce = false;
static bool dryPollNoticeShown = false;
static uint32_t lastHeartbeatMs = 0;
static bool heartbeatSent = false;
static bool offsetLogged = false;
static int32_t lastLoggedOffsetMs = 0;
static bool serverOffsetKnown = false;
static int32_t serverOffsetMs = 0;  // device clock minus server clock, from the last command poll

// ONE TLS client + ONE HTTPClient, reused (keep-alive) for every request.
static WiFiClientSecure tls;
static HTTPClient http;
static uint32_t lastHttpMs = 0;

static bool ledState = false;

// ---------------------------------------------------------------------------
// Time helpers (UTC only; never depends on the TZ variable)
// ---------------------------------------------------------------------------
// UTC epoch ms for a millis() timestamp: NTP epoch captured at sync + millis() offset.
// (millis() wraps after ~49 days; irrelevant for a demo device.)
static int64_t epochAt(uint32_t ms) {
  return syncEpochMs + (int64_t)ms - (int64_t)syncMillis;
}
static int64_t epochNow() { return epochAt(millis()); }

static void formatIso(int64_t ms, char* out, size_t n) {
  if (ms < 0) ms = 0;
  time_t secs = (time_t)(ms / 1000);
  unsigned msPart = (unsigned)(ms % 1000);
  struct tm tmv;
  gmtime_r(&secs, &tmv);
  // Modulo bounds let the compiler prove the output fits (24 chars + NUL).
  snprintf(out, n, "%04u-%02u-%02uT%02u:%02u:%02u.%03uZ", (unsigned)(tmv.tm_year + 1900) % 10000u,
           (unsigned)(tmv.tm_mon + 1) % 100u, (unsigned)tmv.tm_mday % 100u, (unsigned)tmv.tm_hour % 100u,
           (unsigned)tmv.tm_min % 100u, (unsigned)tmv.tm_sec % 100u, msPart % 1000u);
}

// Days since 1970-01-01 for a proleptic Gregorian date (H. Hinnant's days_from_civil).
static int64_t daysFromCivil(int y, int m, int d) {
  y -= m <= 2;
  const int era = (y >= 0 ? y : y - 399) / 400;
  const int yoe = y - era * 400;
  const int doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
  const int doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
  return (int64_t)era * 146097 + doe - 719468;
}

static bool readDigits(const char*& p, int count, int& out) {
  int v = 0;
  for (int i = 0; i < count; ++i) {
    if (p[i] < '0' || p[i] > '9') return false;
    v = v * 10 + (p[i] - '0');
  }
  p += count;
  out = v;
  return true;
}

// Parses "YYYY-MM-DDTHH:MM[:SS[.fff]](Z|+hh:mm|-hh:mm)" into UTC epoch ms (timegm-style; no mktime/TZ).
// A missing zone is treated as UTC.
static bool parseIsoUtcMs(const char* s, int64_t& outMs) {
  if (s == nullptr) return false;
  const char* p = s;
  int Y = 0, Mo = 0, D = 0, h = 0, mi = 0, sec = 0, ms = 0;
  if (!readDigits(p, 4, Y) || *p++ != '-' || !readDigits(p, 2, Mo) || *p++ != '-' || !readDigits(p, 2, D)) return false;
  if (*p != 'T' && *p != 't' && *p != ' ') return false;
  ++p;
  if (!readDigits(p, 2, h) || *p++ != ':' || !readDigits(p, 2, mi)) return false;
  if (*p == ':') {
    ++p;
    if (!readDigits(p, 2, sec)) return false;
    if (*p == '.' || *p == ',') {
      ++p;
      int digits = 0;
      while (*p >= '0' && *p <= '9') {
        if (digits < 3) ms = ms * 10 + (*p - '0');
        ++digits;
        ++p;
      }
      if (digits == 0) return false;
      for (int i = digits; i < 3; ++i) ms *= 10;
    }
  }
  int offsetMin = 0;
  if (*p == 'Z' || *p == 'z') {
    ++p;
  } else if (*p == '+' || *p == '-') {
    const int sign = (*p == '-') ? -1 : 1;
    ++p;
    int oh = 0, om = 0;
    if (!readDigits(p, 2, oh)) return false;
    if (*p == ':') ++p;
    if (*p != '\0' && !readDigits(p, 2, om)) return false;
    offsetMin = sign * (oh * 60 + om);
  }
  if (*p != '\0') return false;
  if (Mo < 1 || Mo > 12 || D < 1 || D > 31 || h > 23 || mi > 59 || sec > 60) return false;
  const int64_t secs = daysFromCivil(Y, Mo, D) * 86400LL + h * 3600LL + mi * 60LL + sec - offsetMin * 60LL;
  outMs = secs * 1000LL + ms;
  return true;
}

// readingId = <deviceCode>-<epoch ms> (matches ^[A-Za-z0-9_-]{1,64}$). Avoids %lld.
static void makeReadingId(int64_t epochMs, char* out, size_t n) {
  snprintf(out, n, "%s-%lu%03u", DEVICE_CODE, (unsigned long)(epochMs / 1000), (unsigned)(epochMs % 1000));
}

static int64_t readingEpoch(Reading& r) {
  if (r.epochMs == 0 && timeSynced) r.epochMs = epochAt(r.tMillis);
  return r.epochMs;
}

static double round1(double v) { return round(v * 10.0) / 10.0; }
static double round2(double v) { return round(v * 100.0) / 100.0; }
static double round3(double v) { return round(v * 1000.0) / 1000.0; }

// ---------------------------------------------------------------------------
// Peak -> displacement estimate and direction
// ---------------------------------------------------------------------------
struct Derived {
  float dispMm, ewMm, nsMm, azimuthDeg, majorAxisDeg;
  const char* label;
};

static void derive(float peakG, float e, float n, Derived& d) {
  // ESTIMATE, not a measurement: for a sinusoid of angular frequency w, |x| = |a| / w^2.
  // We ASSUME a 4 Hz dominant frequency: disp_mm = a_peak[m/s^2] / (2*pi*4 Hz)^2 * 1000.
  const float w = 2.0f * (float)PI * DOMINANT_FREQ_HZ;
  d.dispMm = (peakG * G0) / (w * w) * 1000.0f;
  float az = atan2f(e, n) * 180.0f / (float)PI;  // 0 = N, 90 = E
  if (az < 0) az += 360.0f;
  if (az >= 360.0f) az -= 360.0f;
  d.azimuthDeg = az;
  static const char* const LABELS[8] = {"N", "NE", "E", "SE", "S", "SW", "W", "NW"};
  d.label = LABELS[((int)floorf((az + 22.5f) / 45.0f)) % 8];
  d.majorAxisDeg = fmodf(az, 180.0f);  // a seismoscope trace is an axis: fold into [0, 180)
  const float mag = sqrtf(e * e + n * n);
  d.ewMm = mag > 0 ? d.dispMm * e / mag : 0;
  d.nsMm = mag > 0 ? d.dispMm * n / mag : 0;
}

static double majorAxisRounded(float major) {
  double v = round1(major);
  return (v >= 180.0 || v < 0.0) ? 0.0 : v;
}

// ---------------------------------------------------------------------------
// Buttons: CHANGE interrupts latch presses even while loop() is blocked in an HTTP call;
// loop() runs a classic debouncer as a fallback.
// ---------------------------------------------------------------------------
struct Button {
  uint8_t pin;
  volatile uint32_t lastHighMs;   // last time the line was seen released (HIGH)
  volatile uint32_t lastPressMs;
  volatile uint16_t presses;      // presses not yet handled by loop()
  volatile bool latched;          // current press already counted
  int lastLevel;                  // loop()-side debouncer
  uint32_t levelSinceMs;
};
static Button btnShake = {PIN_SHAKE, 0, 0, 0, false, HIGH, 0};
static Button btnNetwork = {PIN_NETWORK, 0, 0, 0, false, HIGH, 0};
static portMUX_TYPE btnMux = portMUX_INITIALIZER_UNLOCKED;

static void IRAM_ATTR buttonEdge(Button& b) {
  const uint32_t t = millis();
  const int level = digitalRead(b.pin);
  portENTER_CRITICAL_ISR(&btnMux);
  if (level == HIGH) {
    b.lastHighMs = t;
  } else if (t - b.lastHighMs >= DEBOUNCE_MS && t - b.lastPressMs >= PRESS_LOCKOUT_MS) {
    b.lastPressMs = t;
    b.presses++;
    b.latched = true;
  }
  portEXIT_CRITICAL_ISR(&btnMux);
}
static void IRAM_ATTR onShakeEdge() { buttonEdge(btnShake); }
static void IRAM_ATTR onNetworkEdge() { buttonEdge(btnNetwork); }

// Returns the number of new presses.
static uint16_t takePresses(Button& b, uint32_t now) {
  const int level = digitalRead(b.pin);
  if (level != b.lastLevel) {
    b.lastLevel = level;
    b.levelSinceMs = now;
  }
  const bool stable = now - b.levelSinceMs >= 50;
  portENTER_CRITICAL(&btnMux);
  if (stable && level == HIGH) {
    b.latched = false;
  } else if (stable && level == LOW && !b.latched && now - b.lastPressMs >= PRESS_LOCKOUT_MS) {
    b.lastPressMs = now;  // the interrupt missed this press (misread bounce): count it here
    b.presses++;
    b.latched = true;
  }
  const uint16_t n = b.presses;
  b.presses = 0;
  portEXIT_CRITICAL(&btnMux);
  return n;
}

// ---------------------------------------------------------------------------
// Synthetic wave
// ---------------------------------------------------------------------------
static void extendWindowForWave() {
  if (!ev.open || !wave.active) return;
  uint32_t waveEnd = wave.startMs + (uint32_t)(wave.durS * 1000.0f);
  const uint32_t cap = ev.startMs + EVENT_WINDOW_MAX_MS;
  if ((int32_t)(waveEnd - cap) > 0) waveEnd = cap;
  if ((int32_t)(waveEnd - ev.endMs) > 0) ev.endMs = waveEnd;
}

static void injectWave(float ampG, float durS, float freqHz, float azDeg, uint8_t trigger, int8_t cmdSlot, uint32_t now) {
  if (wave.active) Serial.printf("[EVENT] new %s wave replaces the running %s wave\n", triggerName(trigger), triggerName(wave.trigger));
  const float az = azDeg * (float)PI / 180.0f;
  wave.active = true;
  wave.startMs = now;
  wave.ampG = ampG;
  wave.freqHz = freqHz;
  wave.durS = durS;
  wave.sinAz = sinf(az);  // East component
  wave.cosAz = cosf(az);  // North component
  wave.t1 = 0.25f / freqHz;                // first crest: envelope stays at 1 until here
  wave.tau = (durS - wave.t1) / 3.0f;      // then decays to ~5 % at the end of the wave
  if (wave.tau <= 0) wave.tau = 0.1f;
  wave.trigger = trigger;
  wave.cmdSlot = cmdSlot;
  Serial.printf("[EVENT] %s: injecting %.1f Hz wave, %.3f g peak, %.1f s, azimuth %.0f deg\n", triggerName(trigger), freqHz, ampG,
                durS, azDeg);
  if (ev.open) {
    // Shaking already in progress: stretch the window over the new wave and attribute the reading to it
    // (a command wins over a button, which wins over the sensor).
    if (cmdSlot >= 0 && ev.commandId[0] == '\0') {
      ev.trigger = TRIG_COMMAND;
      strlcpy(ev.commandId, cmds[cmdSlot].id, ID_LEN);
      strlcpy(ev.runId, cmds[cmdSlot].runId, ID_LEN);
    } else if (ev.trigger == TRIG_SENSOR) {
      ev.trigger = trigger;
    }
    extendWindowForWave();
  }
}

// Damped sine: flat envelope up to the first crest, then exponential decay.
static void synthSample(uint32_t now, float& e, float& n) {
  e = n = 0;
  if (!wave.active) return;
  const float t = (now - wave.startMs) / 1000.0f;
  if (t >= wave.durS) {
    wave.active = false;
    return;
  }
  const float env = t <= wave.t1 ? 1.0f : expf(-(t - wave.t1) / wave.tau);
  const float v = wave.ampG * env * sinf(2.0f * (float)PI * wave.freqHz * t);
  e = v * wave.sinAz;
  n = v * wave.cosAz;
}

// ---------------------------------------------------------------------------
// Queue
// ---------------------------------------------------------------------------
static bool readingQueued(const char* readingId) {
  char rid[48];
  for (int i = 0; i < qCount; ++i) {
    Reading& r = queueBuf[(qHead + i) % QUEUE_MAX];
    makeReadingId(readingEpoch(r), rid, sizeof rid);
    if (strcmp(rid, readingId) == 0) return true;
  }
  return false;
}

static void enqueueReading(const Reading& r) {
  if (qCount == QUEUE_MAX) {
    Reading& old = queueBuf[qHead];
    char rid[48];
    makeReadingId(readingEpoch(old), rid, sizeof rid);
    Serial.printf("[QUEUE] full (%d): dropped oldest reading %s\n", QUEUE_MAX, rid);
    qHead = (qHead + 1) % QUEUE_MAX;
    qCount--;
  }
  queueBuf[(qHead + qCount) % QUEUE_MAX] = r;
  qCount++;
}

static void popReadings(int n) {
  if (n > qCount) n = qCount;
  qHead = (qHead + n) % QUEUE_MAX;
  qCount -= n;
}

static bool isOnline() { return !simOffline && wifiUp; }

// ---------------------------------------------------------------------------
// Event windows
// ---------------------------------------------------------------------------
static void openEvent(uint32_t now, float e, float n, float mag) {
  ev = {};
  ev.open = true;
  ev.startMs = now;
  ev.endMs = now + EVENT_WINDOW_MS;
  ev.peakG = mag;
  ev.peakE = e;
  ev.peakN = n;
  ev.trigger = TRIG_SENSOR;
  if (wave.active) {
    ev.trigger = wave.trigger;
    if (wave.cmdSlot >= 0) {
      strlcpy(ev.commandId, cmds[wave.cmdSlot].id, ID_LEN);
      strlcpy(ev.runId, cmds[wave.cmdSlot].runId, ID_LEN);
    }
    extendWindowForWave();
  }
  char iso[40] = "unsynced";
  if (timeSynced) formatIso(epochAt(now), iso, sizeof iso);
  Serial.printf("[EVENT] triggered (%s) at %s: %.3f g > %.2f g, window %.1f s\n", triggerName(ev.trigger), iso, mag, TRIGGER_G,
                (ev.endMs - ev.startMs) / 1000.0f);
}

static void closeEvent(uint32_t now) {
  ev.open = false;
  armed = false;
  quietSamples = 0;

  Reading r = {};
  r.tMillis = ev.startMs;
  r.epochMs = timeSynced ? epochAt(ev.startMs) : 0;
  r.peakG = ev.peakG;
  r.peakE = ev.peakE;
  r.peakN = ev.peakN;
  r.durS = (ev.endMs - ev.startMs) / 1000.0f;
  r.trigger = ev.trigger;
  r.buffered = !isOnline();
  strlcpy(r.commandId, ev.commandId, ID_LEN);
  strlcpy(r.runId, ev.runId, ID_LEN);

  Derived d;
  derive(r.peakG, r.peakE, r.peakN, d);
  char rid[48] = "(pending clock)";
  if (r.epochMs != 0) makeReadingId(r.epochMs, rid, sizeof rid);
  Serial.printf("[EVENT] %.2f mm est. displacement (4 Hz assumption), peak %.3f g, %s (axis %.1f deg), %.1f s, E %+.3f / N %+.3f g, %s\n",
                d.dispMm, r.peakG, d.label, majorAxisRounded(d.majorAxisDeg), r.durS, r.peakE, r.peakN, rid);

  enqueueReading(r);
  if (!isOnline()) Serial.printf("[QUEUE] %s: stored %s (%d/%d)\n", simOffline ? "offline" : "no Wi-Fi", rid, qCount, QUEUE_MAX);
  nextFlushMs = now;  // deliver as soon as the network is allowed again

  // Commands whose wave fired inside this window get this reading as their result.
  for (int i = 0; i < MAX_COMMANDS; ++i) {
    Command& c = cmds[i];
    if (c.state != CMD_FIRED) continue;
    if ((int32_t)(c.firedAtMillis - ev.startMs) < -1000 || (int32_t)(c.firedAtMillis - ev.endMs) > 0) continue;
    c.state = CMD_READY;
    c.ok = true;
    c.triggered = true;
    c.peakG = r.peakG;
    c.dispMm = d.dispMm;
    strlcpy(c.dir, d.label, sizeof c.dir);
    strlcpy(c.readingId, rid, sizeof c.readingId);
    c.nextAckMs = now;
  }
}

// ---------------------------------------------------------------------------
// 100 Hz sampling (no heap, no String)
// ---------------------------------------------------------------------------
static void takeSample(uint32_t now) {
  float rx = 0, ry = 0;
  if (mpuOk) {
    sensors_event_t a, g, temp;
    mpu.getEvent(&a, &g, &temp);
    rx = a.acceleration.x / G0;  // X = East
    ry = a.acceleration.y / G0;  // Y = North
  }

  if (calibCount < CALIB_SAMPLES) {
    calibSumX += rx;
    calibSumY += ry;
    if (++calibCount == CALIB_SAMPLES) {
      baseX = (float)(calibSumX / CALIB_SAMPLES);
      baseY = (float)(calibSumY / CALIB_SAMPLES);
      Serial.printf("[EVENT] calibration done (%d samples): baseline X %+.4f g, Y %+.4f g. Detector armed (%.2f g).\n",
                    CALIB_SAMPLES, baseX, baseY, TRIGGER_G);
    }
    return;
  }

  float se, sn;
  synthSample(now, se, sn);
  const float e = rx - baseX + se;
  const float n = ry - baseY + sn;
  const float mag = sqrtf(e * e + n * n);

  if (wave.active && wave.cmdSlot >= 0 && cmds[wave.cmdSlot].state == CMD_FIRED && mag > cmds[wave.cmdSlot].peakG) {
    cmds[wave.cmdSlot].peakG = mag;  // kept for the ack if the wave stays below the trigger
  }

  if (ev.open) {
    if (mag > ev.peakG) {
      ev.peakG = mag;
      ev.peakE = e;
      ev.peakN = n;
    }
    if ((int32_t)(now - ev.endMs) >= 0) closeEvent(now);
    return;
  }

  // Idle: follow slow drift of the raw sensor so a permanent tilt does not keep re-triggering.
  baseX += BASELINE_ALPHA * (rx - baseX);
  baseY += BASELINE_ALPHA * (ry - baseY);
  if (!armed) {
    if (mag < REARM_G) {
      if (++quietSamples >= REARM_SAMPLES) armed = true;
    } else {
      quietSamples = 0;
    }
    return;
  }
  if (mag > TRIGGER_G) openEvent(now, e, n, mag);
}

static void serviceSampler() {
  const uint32_t nowUs = micros();
  const int32_t lag = (int32_t)(nowUs - nextSampleUs);
  if (lag < 0) return;
  // After a long stall (HTTP call) resume on a fresh grid instead of bursting missed samples.
  nextSampleUs = (lag > (int32_t)(5 * SAMPLE_PERIOD_US) ? nowUs : nextSampleUs) + SAMPLE_PERIOD_US;
  takeSample(millis());
}

// ---------------------------------------------------------------------------
// HTTP (one TLS connection reused with keep-alive)
// ---------------------------------------------------------------------------
// path is relative to FAKO_API_BASE; label is the endpoint name used in logs.
// quiet200: do not log a 200 (used by the 2 s command poll; errors are always logged).
static int httpCall(const char* method, const char* path, const String* body, String& resp, const char* label,
                    bool quiet200 = false) {
  resp = "";
  String url = String(apiBase) + "/" + path;
  if (dryRun) {
    Serial.printf("[HTTP] DRY RUN %s %s %s\n", method, url.c_str(), body ? body->c_str() : "");
    return strcmp(label, "ingest-seismoscope") == 0 ? 201 : 200;
  }
  // A connection idle for a while (e.g. after simulated offline) is likely closed by the server:
  // start fresh rather than wait for a read timeout on a dead socket.
  if (millis() - lastHttpMs > HTTP_IDLE_RECONNECT_MS && tls.connected()) tls.stop();
  if (!firstHttpLogged) {
    firstHttpLogged = true;
    Serial.printf("[HTTP] first request: TLS handshake with %s:443 (can take 5-20 s in the simulator)...\n", apiHost);
  }
  for (int attempt = 0; attempt < 2; ++attempt) {
    const bool reused = tls.connected();
    const uint32_t t0 = millis();
    if (!http.begin(tls, url)) {
      Serial.printf("[HTTP] -1 %s %s (bad URL)\n", method, label);
      return -1;
    }
    http.setReuse(true);
    http.setTimeout(HTTP_TIMEOUT_MS);
    http.setConnectTimeout(HTTP_TIMEOUT_MS);
    http.setUserAgent("FakoWatch-Seismoscope/wokwi");
    http.addHeader("x-device-key", DEVICE_KEY);
    http.addHeader("Content-Type", "application/json");
    const int code = body ? http.POST((uint8_t*)body->c_str(), body->length()) : http.GET();
    if (code > 0) resp = http.getString();
    http.end();  // with setReuse(true) the TLS socket stays open for the next request
    lastHttpMs = millis();
    const uint32_t dt = lastHttpMs - t0;
    if (code > 0) {
      if (!(quiet200 && code == 200)) Serial.printf("[HTTP] %d %s %s (%lu ms)\n", code, method, label, (unsigned long)dt);
      return code;
    }
    tls.stop();
    if (reused && attempt == 0) {
      Serial.printf("[HTTP] %d %s %s: kept-alive connection was stale, reconnecting\n", code, method, label);
      continue;
    }
    Serial.printf("[HTTP] %d %s %s (%s, %lu ms)\n", code, method, label, http.errorToString(code).c_str(), (unsigned long)dt);
    return code;
  }
  return -1;
}

// ---------------------------------------------------------------------------
// ingest-seismoscope: the whole queue as ONE JSON array
// ---------------------------------------------------------------------------
static void addReadingJson(JsonArray arr, Reading& r) {
  const int64_t ems = readingEpoch(r);
  char rid[48], iso[40];
  makeReadingId(ems, rid, sizeof rid);
  formatIso(ems, iso, sizeof iso);
  Derived d;
  derive(r.peakG, r.peakE, r.peakN, d);

  JsonObject o = arr.add<JsonObject>();
  o["schemaVersion"] = "1.0";
  o["readingId"] = rid;
  o["regionId"] = REGION_ID;
  o["deviceId"] = DEVICE_CODE;
  o["deviceType"] = "low_cost_digital";
  o["recordedAt"] = iso;
  o["timeUncertaintyS"] = 0.5;
  o["peakDisplacementMm"] = round2(d.dispMm);
  JsonObject dir = o["direction"].to<JsonObject>();
  dir["majorAxisAzimuthDeg"] = majorAxisRounded(d.majorAxisDeg);
  dir["eastWestMm"] = round2(d.ewMm);
  dir["northSouthMm"] = round2(d.nsMm);
  dir["label"] = d.label;
  o["source"] = "device";
  o["buffered"] = r.buffered;
  o["firmware"] = FIRMWARE;
  o["peakAccelerationG"] = round3(r.peakG);
  o["durationS"] = round2(r.durS);
  o["trigger"] = triggerName(r.trigger);
  if (r.commandId[0]) o["commandId"] = r.commandId;
  if (r.runId[0]) o["runId"] = r.runId;
}

static void flushQueue(uint32_t now) {
  const int n = qCount;
  int nBuffered = 0;
  String body;
  {
    JsonDocument doc;
    JsonArray arr = doc.to<JsonArray>();
    for (int i = 0; i < n; ++i) {
      Reading& r = queueBuf[(qHead + i) % QUEUE_MAX];
      if (r.buffered) nBuffered++;
      addReadingJson(arr, r);
    }
    serializeJson(doc, body);
  }  // free the document before the TLS call
  if (nBuffered > 0) Serial.printf("[QUEUE] sending %d queued reading(s) as one batch (%d buffered)\n", n, nBuffered);

  String resp;
  const int code = httpCall("POST", "ingest-seismoscope", &body, resp, "ingest-seismoscope");
  if (code == 201 || code == 200) {
    JsonDocument rd;
    if (!dryRun && deserializeJson(rd, resp) == DeserializationError::Ok) {
      Serial.printf("[HTTP] ingest-seismoscope: accepted %d, duplicates %d\n", rd["accepted"] | 0, rd["duplicates"] | 0);
    }
    popReadings(n);
    flushFails = 0;
    nextFlushMs = now;
    if (nBuffered > 0) Serial.printf("[QUEUE] delivered %d reading(s); queue now %d\n", n, qCount);
    return;
  }
  if (code == 400 || code == 422) {
    Serial.printf("[QUEUE] dropped %d reading(s): server rejected them (validation): %s\n", n, resp.c_str());
    popReadings(n);
    return;
  }
  // Transient failure (network, 401/403/404, 5xx): keep everything, retry with backoff.
  for (int i = 0; i < n; ++i) queueBuf[(qHead + i) % QUEUE_MAX].buffered = true;
  if (flushFails < 6) flushFails++;
  const uint32_t backoff = 5000UL << (flushFails - 1);  // 5, 10, 20, 40, then 60 s
  nextFlushMs = millis() + (backoff > 60000UL ? 60000UL : backoff);
  if (code > 0 && resp.length()) Serial.printf("[HTTP] ingest-seismoscope response: %s\n", resp.c_str());
  Serial.printf("[QUEUE] send failed, keeping %d reading(s), retry in %lu s\n", qCount,
                (unsigned long)((nextFlushMs - millis()) / 1000));
}

// ---------------------------------------------------------------------------
// sensor-heartbeat
// ---------------------------------------------------------------------------
static void sendHeartbeat() {
  const int rssi = WiFi.RSSI();
  String body;
  {
    JsonDocument d;
    d["deviceId"] = DEVICE_CODE;
    if (timeSynced) {
      char iso[40];
      formatIso(epochNow(), iso, sizeof iso);
      d["sentAt"] = iso;
    }
    d["battery"] = nullptr;
    d["signal"] = rssi;
    d["powerSource"] = "mains";
    d["bufferedCount"] = qCount;
    d["clockSource"] = timeSynced ? "ntp" : "unsynced";
    d["firmware"] = FIRMWARE;
    d["rssi"] = rssi;
    d["queueSize"] = qCount;
    d["uptimeS"] = millis() / 1000;
    if (lastCommandId[0]) d["lastCommandId"] = lastCommandId;
    else d["lastCommandId"] = nullptr;
    if (lastCommandStatus) d["lastCommandStatus"] = lastCommandStatus;
    else d["lastCommandStatus"] = nullptr;
    d["offline"] = simOffline;
    serializeJson(d, body);
  }
  String resp;
  const int code = httpCall("POST", "sensor-heartbeat", &body, resp, "sensor-heartbeat");
  if (code > 0 && code != 200 && resp.length()) Serial.printf("[HTTP] sensor-heartbeat response: %s\n", resp.c_str());
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------
static float numParam(JsonVariantConst v, float def) {
  if (v.is<float>()) return v.as<float>();
  if (v.is<const char*>()) return (float)atof(v.as<const char*>());
  return def;
}

static int findCommand(const char* id) {
  for (int i = 0; i < MAX_COMMANDS; ++i)
    if (cmds[i].state != CMD_FREE && strcmp(cmds[i].id, id) == 0) return i;
  return -1;
}

static void failCommand(Command& c, const char* note, uint32_t now) {
  c.state = CMD_READY;
  c.ok = false;
  strlcpy(c.note, note, sizeof c.note);
  c.nextAckMs = now;
  Serial.printf("[CMD] %s rejected: %s\n", c.id, note);
}

static void acceptCommand(JsonObjectConst c, uint32_t now) {
  const char* id = c["id"] | "";
  if (id[0] == '\0' || strlen(id) >= ID_LEN) {
    Serial.printf("[CMD] ignoring command with missing/oversized id\n");
    return;
  }
  if (findCommand(id) >= 0) return;
  int slot = -1;
  for (int i = 0; i < MAX_COMMANDS; ++i)
    if (cmds[i].state == CMD_FREE) {
      slot = i;
      break;
    }
  if (slot < 0) {
    Serial.printf("[CMD] no free slot (%d busy), dropping %s\n", MAX_COMMANDS, id);
    return;
  }
  Command& k = cmds[slot];
  k = Command{};
  strlcpy(k.id, id, ID_LEN);
  strlcpy(k.runId, c["runId"] | "", ID_LEN);

  const char* name = c["command"] | "";
  if (strcmp(name, "shake") != 0) {
    char note[96];
    snprintf(note, sizeof note, "unknown command '%.40s' (supported: shake)", name);
    failCommand(k, note, now);
    return;
  }
  JsonObjectConst p = c["params"];
  k.ampG = numParam(p["amplitude_g"], SHAKE_AMPLITUDE_G);
  k.durS = numParam(p["duration_s"], SHAKE_DURATION_S);
  k.freqHz = numParam(p["freq_hz"], SHAKE_FREQ_HZ);
  k.azDeg = numParam(p["azimuth_deg"], SHAKE_AZIMUTH_DEG);
  if (!(k.ampG > 0.0f && k.ampG <= 2.0f)) return failCommand(k, "amplitude_g must be in (0, 2]", now);
  if (!(k.durS >= 0.2f && k.durS <= 12.0f)) return failCommand(k, "duration_s must be in [0.2, 12]", now);
  if (!(k.freqHz >= 0.2f && k.freqHz <= 25.0f)) return failCommand(k, "freq_hz must be in [0.2, 25]", now);
  if (!isfinite(k.azDeg)) k.azDeg = SHAKE_AZIMUTH_DEG;
  k.azDeg = fmodf(k.azDeg, 360.0f);
  if (k.azDeg < 0) k.azDeg += 360.0f;

  const char* fireAt = p["fire_at"].is<const char*>() ? p["fire_at"].as<const char*>() : (c["fireAt"] | (const char*)nullptr);
  k.fireAtMs = 0;
  if (fireAt && fireAt[0] && !parseIsoUtcMs(fireAt, k.fireAtMs)) return failCommand(k, "could not parse fire_at", now);
  k.state = CMD_WAITING;
  if (k.fireAtMs && timeSynced) {
    const int32_t inMs = (int32_t)(k.fireAtMs - epochNow());
    Serial.printf("[CMD] shake received (fire in %.1fs): %.3f g, %.1f s, %.1f Hz, azimuth %.0f deg, id %s\n", inMs / 1000.0f,
                  k.ampG, k.durS, k.freqHz, k.azDeg, k.id);
  } else {
    Serial.printf("[CMD] shake received (%s): %.3f g, %.1f s, %.1f Hz, azimuth %.0f deg, id %s\n",
                  k.fireAtMs ? "fires once the clock is synced" : "fire now", k.ampG, k.durS, k.freqHz, k.azDeg, k.id);
  }
  if (fireAt && timeSynced) {
    char nowIso[40];
    formatIso(epochNow(), nowIso, sizeof nowIso);
    if (serverOffsetKnown) Serial.printf("[SYNC] fire_at %s, device clock %s (UTC, %+ld ms vs server)\n", fireAt, nowIso, (long)serverOffsetMs);
    else Serial.printf("[SYNC] fire_at %s, device clock %s (UTC)\n", fireAt, nowIso);
  }
}

static void pollCommands(uint32_t now) {
  String resp;
  char path[96];
  snprintf(path, sizeof path, "device-commands?device_code=%s", DEVICE_CODE);
  const uint32_t t0 = millis();
  // Empty 200 polls are not logged (every 2 s would flood the monitor); errors are.
  const int code = httpCall("GET", path, nullptr, resp, "device-commands", true);
  const uint32_t t1 = millis();
  if (code != 200) {
    if (code > 0 && resp.length()) Serial.printf("[HTTP] device-commands response: %s\n", resp.c_str());
    nextPollMs = t1 + POLL_ERROR_BACKOFF_MS;  // don't hammer (or flood the log) while the endpoint fails
    return;
  }
  nextPollMs = t1 + POLL_INTERVAL_MS;

  JsonDocument doc;
  if (deserializeJson(doc, resp) != DeserializationError::Ok) {
    Serial.printf("[HTTP] 200 GET device-commands: unparseable body\n");
    return;
  }
  JsonArrayConst list = doc["commands"].as<JsonArrayConst>();
  const size_t count = list.size();
  if (count > 0 || !pollLoggedOnce) {
    Serial.printf("[HTTP] 200 GET device-commands (%lu ms, %u command(s))%s\n", (unsigned long)(t1 - t0), (unsigned)count,
                  pollLoggedOnce ? "" : " - polling every 2 s, empty polls are not logged");
    pollLoggedOnce = true;
  }

  int64_t serverMs;
  if (timeSynced && parseIsoUtcMs(doc["serverTime"] | (const char*)nullptr, serverMs)) {
    const int32_t offset = (int32_t)(epochAt(t0 + (t1 - t0) / 2) - serverMs);  // device minus server
    serverOffsetMs = offset;
    serverOffsetKnown = true;
    if (!offsetLogged || abs(offset - lastLoggedOffsetMs) > 250) {
      Serial.printf("[SYNC] clock offset vs server: %+ld ms (round trip %lu ms)\n", (long)offset, (unsigned long)(t1 - t0));
      offsetLogged = true;
      lastLoggedOffsetMs = offset;
    }
  }
  for (JsonObjectConst c : list) acceptCommand(c, now);
}

static void sendAck(Command& c, uint32_t now) {
  const char* delivered = "queued";
  if (dryRun) delivered = "dry_run";
  else if (c.triggered && !readingQueued(c.readingId)) delivered = "sent";

  String body;
  {
    JsonDocument d;
    d["deviceId"] = DEVICE_CODE;
    d["commandId"] = c.id;
    d["status"] = c.ok ? "done" : "failed";
    JsonObject r = d["result"].to<JsonObject>();
    if (c.ok) {
      char iso[40];
      formatIso(c.firedAtEpochMs, iso, sizeof iso);
      r["firedAt"] = iso;
      r["lateMs"] = c.lateMs;
      r["peakG"] = round3(c.peakG);
      if (c.triggered) {
        r["peakDisplacementMm"] = round2(c.dispMm);
        r["direction"] = c.dir;
        r["readingId"] = c.readingId;
        r["delivered"] = delivered;
      } else {
        r["triggered"] = false;
      }
    }
    if (c.note[0]) r["note"] = c.note;
    serializeJson(d, body);
  }
  String resp;
  const int code = httpCall("POST", "device-commands/ack", &body, resp, "device-commands/ack");
  if (code == 200 || code == 201) {
    Serial.printf("[CMD] acked %s: %s%s%s\n", c.id, c.ok ? "done" : "failed", c.triggered ? ", reading " : "",
                  c.triggered ? delivered : "");
    strlcpy(lastCommandId, c.id, ID_LEN);
    lastCommandStatus = c.ok ? "done" : "failed";
    c.state = CMD_FREE;
    return;
  }
  if (code > 0 && resp.length()) Serial.printf("[HTTP] device-commands/ack response: %s\n", resp.c_str());
  const bool permanent = code >= 400 && code < 500 && code != 408 && code != 429;
  if (permanent || ++c.ackTries >= ACK_MAX_TRIES) {
    Serial.printf("[CMD] giving up on ack for %s (HTTP %d)\n", c.id, code);
    strlcpy(lastCommandId, c.id, ID_LEN);
    lastCommandStatus = c.ok ? "done" : "failed";
    c.state = CMD_FREE;
    return;
  }
  c.nextAckMs = now + ACK_RETRY_MS;
}

static bool calibrated() { return calibCount >= CALIB_SAMPLES; }

// Fires due commands; turns fired-but-silent commands into "done, not triggered".
static void serviceCommands(uint32_t now) {
  if (!timeSynced || !calibrated()) return;
  const int64_t nowEpoch = epochNow();
  for (int i = 0; i < MAX_COMMANDS; ++i) {
    Command& c = cmds[i];
    if (c.state == CMD_WAITING && (c.fireAtMs == 0 || nowEpoch >= c.fireAtMs)) {
      c.lateMs = c.fireAtMs ? (int32_t)(nowEpoch - c.fireAtMs) : 0;
      if (c.lateMs > 50) Serial.printf("[CMD] shake executed %ld ms late (fire_at had already passed)\n", (long)c.lateMs);
      else Serial.printf("[CMD] shake executed on time (late %ld ms)\n", (long)c.lateMs);
      c.state = CMD_FIRED;
      c.firedAtMillis = now;
      c.firedAtEpochMs = epochAt(now);
      c.peakG = 0;
      injectWave(c.ampG, c.durS, c.freqHz, c.azDeg, TRIG_COMMAND, (int8_t)i, now);
      return;  // one wave per loop iteration
    }
    if (c.state == CMD_FIRED && !ev.open && now - c.firedAtMillis > (uint32_t)(c.durS * 1000.0f) + 500) {
      c.state = CMD_READY;
      c.ok = true;
      c.triggered = false;
      snprintf(c.note, sizeof c.note, "peak %.3f g stayed below the %.2f g trigger: no reading produced", c.peakG, TRIGGER_G);
      c.nextAckMs = now;
      Serial.printf("[CMD] %s: %s\n", c.id, c.note);
    }
  }
}

// True when no HTTP call may start: an event window is open, a wave is running,
// or a command is about to fire (an HTTP call blocks sampling for up to ~8 s).
static bool networkBusyWindow() {
  if (ev.open || wave.active) return true;
  if (!timeSynced) return false;
  const int64_t nowEpoch = epochNow();
  for (int i = 0; i < MAX_COMMANDS; ++i)
    if (cmds[i].state == CMD_WAITING && cmds[i].fireAtMs - nowEpoch < (int64_t)QUIET_BEFORE_FIRE_MS) return true;
  return false;
}

// At most ONE HTTP call per loop() iteration, so sampling and buttons get serviced in between.
static void serviceNetwork(uint32_t now) {
  if (!isOnline() || networkBusyWindow()) return;

  if (qCount > 0 && timeSynced && (int32_t)(now - nextFlushMs) >= 0) {
    flushQueue(now);
    return;
  }
  for (int i = 0; i < MAX_COMMANDS; ++i) {
    if (cmds[i].state == CMD_READY && (int32_t)(now - cmds[i].nextAckMs) >= 0) {
      sendAck(cmds[i], now);
      return;
    }
  }
  if (dryRun) {
    if (!dryPollNoticeShown) {
      Serial.printf("[CMD] DRY RUN: command polling is disabled (no device key configured)\n");
      dryPollNoticeShown = true;
    }
  } else if ((int32_t)(now - nextPollMs) >= 0) {
    pollCommands(now);
    return;
  }
  const bool firstDue = !heartbeatSent && (timeSynced || now - wifiUpSinceMs >= FIRST_HEARTBEAT_NTP_WAIT_MS);
  if (firstDue || (heartbeatSent && now - lastHeartbeatMs >= HEARTBEAT_INTERVAL_MS)) {
    sendHeartbeat();
    heartbeatSent = true;
    lastHeartbeatMs = millis();
  }
}

// ---------------------------------------------------------------------------
// Wi-Fi, NTP, buttons, LED
// ---------------------------------------------------------------------------
static void serviceWifi(uint32_t now) {
  const bool up = WiFi.status() == WL_CONNECTED;
  if (up == wifiUp) return;
  wifiUp = up;
  if (up) {
    wifiUpSinceMs = now;
    const IPAddress me = WiFi.localIP();
    // Wokwi gateways hand out fixed addresses: 10.10.0.2 = public gateway, 10.13.37.2 = private gateway (VS Code).
    const char* gw = (me[0] == 10 && me[1] == 10) ? "Wokwi public gateway" : (me[0] == 10 && me[1] == 13) ? "Wokwi private gateway" : "gateway";
    Serial.printf("[NET] WiFi... OK (%s, IP %s, %s, RSSI %d dBm)\n", WIFI_SSID, me.toString().c_str(), gw, WiFi.RSSI());
    if (!dryRun && apiHost[0]) {
      IPAddress addr;
      const uint32_t t0 = millis();
      if (WiFi.hostByName(apiHost, addr) == 1) {
        Serial.printf("[NET] DNS %s -> %s (%lu ms)\n", apiHost, addr.toString().c_str(), (unsigned long)(millis() - t0));
        // Plain TCP to port 443 first: tells a gateway problem apart from a TLS problem.
        WiFiClient probe;
        const uint32_t t1 = millis();
        if (probe.connect(addr, 443, 5000)) {
          Serial.printf("[NET] TCP %s:443 OK (%lu ms): internet reachable\n", addr.toString().c_str(), (unsigned long)(millis() - t1));
          probe.stop();
        } else {
          Serial.printf("[NET] TCP %s:443 FAILED after %lu ms\n", addr.toString().c_str(), (unsigned long)(millis() - t1));
        }
      } else {
        Serial.printf("[NET] DNS lookup for %s FAILED after %lu ms: no internet through the Wokwi gateway\n", apiHost,
                      (unsigned long)(millis() - t0));
      }
    }
    if (!ntpStarted) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");  // UTC
      ntpStarted = true;
      Serial.printf("[SYNC] NTP requested (pool.ntp.org, time.google.com)\n");
    }
    nextFlushMs = now;
  } else {
    Serial.printf("[NET] Wi-Fi lost, reconnecting...\n");
    tls.stop();
  }
}

static void serviceClock(uint32_t now) {
  if (timeSynced || !ntpStarted || now - lastClockCheckMs < 100) return;
  lastClockCheckMs = now;
  struct timeval tv;
  gettimeofday(&tv, nullptr);
  if (tv.tv_sec < 1700000000) return;  // still 1970: not synced yet
  syncEpochMs = (int64_t)tv.tv_sec * 1000LL + tv.tv_usec / 1000;
  syncMillis = millis();
  timeSynced = true;
  char iso[40];
  formatIso(syncEpochMs, iso, sizeof iso);
  Serial.printf("[SYNC] NTP time acquired: %s (UTC)\n", iso);
}

static void serviceButtons(uint32_t now) {
  for (uint16_t n = takePresses(btnShake, now); n > 0; --n) {
    if (!calibrated()) {
      Serial.printf("[EVENT] SHAKE ignored: still calibrating\n");
      continue;
    }
    injectWave(SHAKE_AMPLITUDE_G, SHAKE_DURATION_S, SHAKE_FREQ_HZ, SHAKE_AZIMUTH_DEG, TRIG_BUTTON, -1, now);
  }
  for (uint16_t n = takePresses(btnNetwork, now); n > 0; --n) {
    simOffline = !simOffline;
    if (simOffline) {
      Serial.printf("[NET] NETWORK button: simulated OFFLINE (Wi-Fi stays connected; readings are queued, no polling, no heartbeats)\n");
    } else {
      Serial.printf("[NET] NETWORK button: back ONLINE (%d queued reading(s) to send)\n", qCount);
      nextFlushMs = now;
      flushFails = 0;
    }
  }
}

static void serviceLed(uint32_t now) {
  const bool on = ev.open || (simOffline && (now % 2000) < 1000);  // solid during an event, slow blink offline
  if (on != ledState) {
    ledState = on;
    digitalWrite(PIN_LED, on ? HIGH : LOW);
  }
}

// ---------------------------------------------------------------------------
void setup() {
  Serial.begin(115200);
  delay(100);

  strlcpy(apiBase, FAKO_API_BASE, sizeof apiBase);
  for (size_t len = strlen(apiBase); len > 0 && apiBase[len - 1] == '/'; --len) apiBase[len - 1] = '\0';
  {
    const char* h = strstr(apiBase, "://");
    h = h ? h + 3 : apiBase;
    size_t n = strcspn(h, "/:");
    if (n >= sizeof apiHost) n = sizeof apiHost - 1;
    memcpy(apiHost, h, n);
    apiHost[n] = '\0';
  }
  dryRun = strstr(DEVICE_KEY, "REPLACE") != nullptr || strstr(apiBase, "YOUR_") != nullptr || DEVICE_KEY[0] == '\0';

  Serial.println();
  Serial.println("==============================================================");
  Serial.println(" Fako Watch seismoscope - simulated ESP32 + MPU6050 (firmware \"wokwi\")");
  Serial.printf(" device %s | API %s\n", DEVICE_CODE, apiBase);
  Serial.printf(" mode: %s\n", dryRun ? "DRY RUN (placeholder secrets: requests are printed, not sent)" : "LIVE");
  Serial.println(" SHAKE = GPIO12 (red) | NETWORK = GPIO14 (blue) | LED = GPIO2");
  Serial.println("==============================================================");

  pinMode(PIN_LED, OUTPUT);
  digitalWrite(PIN_LED, LOW);
  pinMode(PIN_SHAKE, INPUT_PULLUP);
  pinMode(PIN_NETWORK, INPUT_PULLUP);
  attachInterrupt(digitalPinToInterrupt(PIN_SHAKE), onShakeEdge, CHANGE);
  attachInterrupt(digitalPinToInterrupt(PIN_NETWORK), onNetworkEdge, CHANGE);

  Wire.begin(PIN_SDA, PIN_SCL);
  Wire.setClock(400000);
  mpuOk = mpu.begin();
  if (mpuOk) {
    mpu.setAccelerometerRange(MPU6050_RANGE_2_G);
    mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);
    Serial.printf("[EVENT] MPU6050 found; calibrating baseline (%d samples at 100 Hz, keep still)...\n", CALIB_SAMPLES);
  } else {
    Serial.printf("[EVENT] MPU6050 NOT found on SDA %d / SCL %d: running on synthetic waves only\n", PIN_SDA, PIN_SCL);
  }

  // setInsecure() SKIPS TLS certificate verification: acceptable for this demo only.
  // A real device must pin the Supabase CA (setCACert) instead.
  tls.setInsecure();
  tls.setHandshakeTimeout(TLS_HANDSHAKE_TIMEOUT_S);
  http.setReuse(true);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.setConnectTimeout(HTTP_TIMEOUT_MS);

  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(WIFI_SSID, WIFI_PASS, WIFI_CHANNEL);
  Serial.printf("[NET] WiFi... connecting to %s (channel %d)\n", WIFI_SSID, WIFI_CHANNEL);

  nextSampleUs = micros();
}

void loop() {
  const uint32_t now = millis();
  serviceButtons(now);
  serviceSampler();
  serviceWifi(now);
  serviceClock(now);
  serviceCommands(now);
  serviceLed(now);
  serviceNetwork(now);
}
