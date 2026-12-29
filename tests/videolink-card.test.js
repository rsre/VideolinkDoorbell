const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

global.HTMLElement = class {
  attachShadow() {
    this.shadowRoot = {};
  }
};
global.customElements = { get: () => undefined, define: () => undefined };
global.window = { customCards: [], setTimeout, clearTimeout };

const source = fs.readFileSync(
  "frontend/videolink-doorbell.js",
  "utf8",
);
vm.runInThisContext(`${source}\nglobal.CardUnderTest = VideolinkDoorbellCard;`);

function keyboardEnvironment(t) {
  const previousWindow = global.window;
  const previousDocument = global.document;
  global.window = Object.assign(new EventTarget(), { isSecureContext: true, setTimeout, clearTimeout });
  global.document = Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true });
  const cards = [];
  t.after(async () => {
    for (const card of cards) {
      card.disconnectedCallback();
      await card._haCleanup;
    }
    global.window = previousWindow;
    if (previousDocument === undefined) delete global.document;
    else global.document = previousDocument;
  });

  return {
    card(talk_mode = "rtsp") {
      const card = new CardUnderTest();
      card.isConnected = true;
      card._config = { talk_mode, mute_while_talking: true };
      card._streamReady = true;
      card._talkButton = { disabled: false, getClientRects: () => [{}] };
      card._render = card._bindHaConnection = card._updateTalkButton
        = card._updateSoundButton = card._updateDiagnosticsView
        = card._prepareNativeMixPlayback = () => undefined;
      card._start = async () => undefined;
      card._cleanup = () => card._stopMicrophone();
      card._ensureNativeTalkSession = async () => { card._nativeSessionReady = true; };
      card._startNativeTalkCapture = async () => { card._nativeTalking = true; };
      card._stopNativeTalkCapture = async () => { card._nativeTalking = false; };
      card.attachedTracks = [];
      card._audioSender = {
        getStats: async () => new Map(),
        replaceTrack: async (track) => { card.attachedTracks.push(track); },
      };
      card.micRequests = 0;
      card.tracks = [];
      card._getMicrophoneStream = async () => {
        card.micRequests += 1;
        const track = { readyState: "live", stop() { this.readyState = "ended"; } };
        card.tracks.push(track);
        return { getTracks: () => [track], getAudioTracks: () => [track] };
      };
      cards.push(card);
      card.connectedCallback();
      return card;
    },
    key(type, properties = {}, path = []) {
      const event = Object.assign(new Event(type, { cancelable: true }), {
        key: " ", code: "Space", composedPath: () => path, ...properties,
      });
      document.dispatchEvent(event);
      return event;
    },
    flush: () => new Promise(setImmediate),
  };
}

for (const mode of ["rtsp", "native"]) {
  test(`Space opens the ${mode} microphone without button focus and release stops it`, async (t) => {
    const env = keyboardEnvironment(t);
    const card = env.card(mode);
    assert.equal(env.key("keydown").defaultPrevented, true);
    await env.flush();
    assert.equal(card._talking, true);
    assert.deepEqual(card._talkTrace, [], "tracing is disabled by default");
    assert.equal(card.micRequests, 1);
    assert.equal(card.tracks[0].readyState, "live");
    assert.equal(env.key("keydown", { repeat: true }).defaultPrevented, true);
    await env.flush();
    assert.equal(card.micRequests, 1);
    // Release must stop capture even if focus moved into an input meanwhile.
    env.key("keyup", {}, [{ matches: () => true }]);
    await env.flush();
    assert.equal(card._talking, false);
    assert.equal(card._micStream, undefined);
    assert.equal(card.tracks[0].readyState, "ended");
    if (mode === "rtsp") assert.equal(card.attachedTracks.at(-1), null);
    else assert.equal(card._nativeTalking, false);
  });
}

for (const mode of ["rtsp", "native"]) {
  test(`debug diagnostics include the Space and ${mode} microphone lifecycle`, async (t) => {
    const env = keyboardEnvironment(t);
    const card = env.card(mode);
    card._config.debug = true;
    env.key("keydown");
    await env.flush();
    // Holding Space must not fill the trace with repeat events.
    const traceLength = card._talkTrace.length;
    for (let i = 0; i < 50; i++) env.key("keydown", { repeat: true });
    assert.equal(card._talkTrace.length, traceLength);
    env.key("keyup");
    await env.flush();
    card._diagnosticsOutput = { textContent: "" };
    CardUnderTest.prototype._updateDiagnosticsView.call(card);
    const output = card._diagnosticsOutput.textContent;
    assert.match(output, /PTT availability: secure=true, streamReady=true, audioSender=true/);
    assert.match(output, /PTT state: spaceHeld=false, requested=false, micPending=false, talking=false/);
    assert.match(output, /Space keydown captured:/);
    assert.match(output, /Space keydown accepted; starting talk/);
    assert.match(output, /Requesting microphone permission\/capture/);
    assert.match(output, new RegExp(`Microphone active \\(${mode}\\)`));
    assert.match(output, /Space keyup: stopping talk/);
    assert.match(output, /Microphone tracks stopped/);
  });
}

test("Space debug trace explains rejected gestures without recording field contents", async (t) => {
  const env = keyboardEnvironment(t);
  const card = env.card();
  card._config.debug = true;
  card._talkButton.disabled = true;
  card._talkButton.title = "HTTPS is required for microphone access";
  env.key("keydown");
  assert.match(card._talkTrace.at(-1), /talk button disabled \(HTTPS is required/);
  card._talkButton.disabled = false;
  env.key("keydown", {}, [{ localName: "input", value: "private text", matches: () => true }]);
  assert.match(card._talkTrace.at(-1), /focus inside control input/);
  assert.doesNotMatch(card._talkTrace.join("\n"), /private text/);
  env.key("keydown", { ctrlKey: true });
  assert.match(card._talkTrace.at(-1), /modifier key held/);
  document.hasFocus = () => false;
  env.key("keydown");
  assert.match(card._talkTrace.at(-1), /document does not have focus/);
  await env.flush();
  assert.equal(card.micRequests, 0);
});

test("debug trace retains microphone failures after release and bounds its history", async (t) => {
  const env = keyboardEnvironment(t);
  const card = env.card();
  card._config.debug = true;
  card._setStatus = () => undefined;
  card._getMicrophoneStream = async () => {
    throw Object.assign(new Error("Permission denied"), { name: "NotAllowedError" });
  };
  env.key("keydown");
  await env.flush();
  env.key("keyup");
  assert.match(card._talkTrace.join("\n"), /Microphone start failed: NotAllowedError: Permission denied/);
  assert.equal(card._talking, false);
  for (let i = 0; i < 50; i++) env.key("keyup");
  assert.equal(card._talkTrace.length, 40);
});

test("Space leaves typing, other controls and modified shortcuts alone", async (t) => {
  const env = keyboardEnvironment(t);
  const card = env.card();
  // composedPath includes controls nested inside HA's shadow roots.
  for (const node of [{ matches: () => true }, { isContentEditable: true }]) {
    assert.equal(env.key("keydown", {}, [{}, node, {}]).defaultPrevented, false);
  }
  for (const property of ["ctrlKey", "altKey", "metaKey", "shiftKey", "repeat", "isComposing"]) {
    assert.equal(env.key("keydown", { [property]: true }).defaultPrevented, false);
  }
  const prevented = new Event("keydown", { cancelable: true });
  Object.assign(prevented, { key: " ", code: "Space" });
  prevented.preventDefault();
  document.dispatchEvent(prevented);
  await env.flush();
  assert.equal(card.micRequests, 0);
});

test("Space requires an active tab and an available visible talk control", async (t) => {
  const env = keyboardEnvironment(t);
  const card = env.card();
  for (const [object, property, value] of [
    [document, "hidden", true], [document, "hasFocus", () => false],
    [card, "isConnected", false], [card._config, "card_style", "video"],
    [card._talkButton, "disabled", true], [card._talkButton, "getClientRects", () => []],
    [card, "_talking", true], [card, "_micPending", true], [card, "_toneTesting", true],
  ]) {
    const previous = object[property];
    object[property] = value;
    assert.equal(env.key("keydown").defaultPrevented, false, property);
    object[property] = previous;
  }
  await env.flush();
  assert.equal(card.micRequests, 0);
});

test("only one card handles Space and focusing a card selects it", async (t) => {
  const env = keyboardEnvironment(t);
  const first = env.card();
  const second = env.card();
  env.key("keydown");
  await env.flush();
  assert.equal(first.micRequests, 1);
  assert.equal(second.micRequests, 0);
  env.key("keyup");
  await env.flush();
  env.key("keydown", {}, [second._talkButton, second]);
  await env.flush();
  assert.equal(first.micRequests, 1);
  assert.equal(second.micRequests, 1);
  env.key("keyup");
  await env.flush();
});

for (const interruption of ["blur", "hidden", "removed"]) {
  test(`Space stops the microphone when the page is ${interruption}`, async (t) => {
    const env = keyboardEnvironment(t);
    const card = env.card();
    env.key("keydown");
    await env.flush();
    if (interruption === "blur") window.dispatchEvent(new Event("blur"));
    if (interruption === "hidden") {
      document.hidden = true;
      document.dispatchEvent(new Event("visibilitychange"));
    }
    if (interruption === "removed") {
      card.isConnected = false;
      card.disconnectedCallback();
    }
    await env.flush();
    assert.equal(card._talking, false);
    assert.equal(card._spaceHeld, false);
    assert.equal(card.tracks[0].readyState, "ended");
    document.hidden = false;
    card.isConnected = true;
    // Returning while Space is still physically held must require a new press.
    assert.equal(env.key("keydown", { repeat: true }).defaultPrevented, false);
    env.key("keyup");
    await env.flush();
    assert.equal(card.micRequests, 1);
    if (interruption === "removed") {
      assert.equal(env.key("keydown").defaultPrevented, false);
      await env.flush();
      assert.equal(card.micRequests, 1);
    }
  });
}

test("releasing Space before microphone permission resolves stops the late track", async (t) => {
  const env = keyboardEnvironment(t);
  const card = env.card();
  let resolveMic;
  card._getMicrophoneStream = () => new Promise((resolve) => { resolveMic = resolve; });
  env.key("keydown");
  await env.flush();
  env.key("keyup");
  await env.flush();
  const track = { readyState: "live", stop() { this.readyState = "ended"; } };
  resolveMic({ getTracks: () => [track], getAudioTracks: () => [track] });
  await env.flush();
  assert.equal(track.readyState, "ended");
  assert.equal(card._talking, false);
  assert.equal(card._micStream, undefined);
  assert.deepEqual(card.attachedTracks, [null]);
});

test("new cards default to scaled video", () => {
  assert.equal(CardUnderTest.getStubConfig(undefined, ["camera.front_door"]).video_fit, "contain");
});

test("kiosk style uses video, attempts listening, and exposes a button selector", () => {
  const card = new CardUnderTest();
  card._render = () => undefined;
  card.setConfig({ entity: "camera.front_door", card_style: "kiosk", button_entity: "button.gate" });
  assert.equal(card._kiosk, true);
  assert.equal(card._audioOnly, false);
  assert.equal(card._controlsHidden, false);
  assert.equal(card._muted, false);
  assert.equal(card.getGridOptions().rows, "auto");
  const field = CardUnderTest.getConfigForm().schema.find(({ name }) => name === "button_entity");
  assert.equal(field.selector.entity.domain, "button");
  assert.throws(() => card.setConfig({ entity: "camera.front_door", button_entity: "switch.gate" }), /button entity/);
});

function kioskDoorbell(env, config = {}) {
  const card = env.card();
  card._updateTitle = () => {};
  card.getBoundingClientRect = () => ({ width: 400, height: 600, top: 0, bottom: 600, left: 0, right: 400 });
  const entities = {
    "camera.front": { device_id: "front" },
    "event.other": { device_id: "back" },
    "event.renamed": { device_id: "front" },
  };
  card.rings = 0;
  window.AudioContext = class {
    state = "running";
    async close() {}
  };
  card._scheduleRing = () => { card.rings += 1; };
  card.setConfig({ entity: "camera.front", card_style: "kiosk", ...config });
  card.update = (state, event_type = "ring", other = "unknown") => {
    card.hass = { entities, states: {
      "event.renamed": { state, attributes: { device_class: "doorbell", event_type } },
      "event.other": { state: other, attributes: { device_class: "doorbell", event_type: "ring" } },
    } };
  };
  return card;
}

test("manual kiosk opens are silent and each new press on the paired doorbell rings once", (t) => {
  const card = kioskDoorbell(keyboardEnvironment(t));
  const recent = new Date().toISOString();
  const next = new Date(Date.parse(recent) + 1000).toISOString();
  card.update(recent);
  card.update(recent, "ring", next);
  card.disconnectedCallback();
  card.connectedCallback();
  card.update(recent);
  assert.equal(card.rings, 0);
  card.update(next);
  card.update(next);
  card.update("unavailable");
  card.update(next);
  assert.equal(card.rings, 1);
  card.update(new Date(Date.parse(next) + 1000).toISOString());
  assert.equal(card.rings, 2);
});

test("first press after unknown rings, but hidden and unrelated events never replay", (t) => {
  const card = kioskDoorbell(keyboardEnvironment(t));
  card.update("unknown", null);
  card.update("2026-01-01T10:00:00Z");
  assert.equal(card.rings, 1);
  document.hidden = true;
  card.update("2026-01-01T10:01:00Z");
  document.hidden = false;
  card._visibilityHandler();
  card.update("2026-01-01T10:01:00Z");
  card.update("2026-01-01T10:02:00Z", "motion");
  const bounds = card.getBoundingClientRect;
  card.getBoundingClientRect = () => ({ ...bounds(), bottom: -1 });
  card.update("2026-01-01T10:03:00Z");
  card.getBoundingClientRect = bounds;
  card.update("2026-01-01T10:03:00Z");
  assert.equal(card.rings, 1);
});

test("explicit doorbell selection overrides automatic pairing", (t) => {
  const card = kioskDoorbell(keyboardEnvironment(t), { ring_entity: "event.other" });
  card.update("unknown");
  card.update("2026-01-01T10:00:00Z");
  assert.equal(card.rings, 0);
  card.update("unknown", null, "2026-01-01T10:01:00Z");
  assert.equal(card.rings, 1);
  assert.throws(() => card.setConfig({ entity: "camera.front", ring_entity: "button.gate" }), /event entity/);
});

test("popup playback requires an explicit matching fresh ring timestamp", (t) => {
  const env = keyboardEnvironment(t);
  const now = new Date().toISOString();
  const stale = new Date(Date.now() - 60000).toISOString();
  const popup = kioskDoorbell(env, { ring_timestamp: now });
  popup.update(now);
  popup.update(now);
  popup.disconnectedCallback();
  popup.connectedCallback();
  assert.equal(popup.rings, 1);
  const old = kioskDoorbell(env, { ring_timestamp: stale });
  old.update(stale);
  assert.equal(old.rings, 0);
  const mismatch = kioskDoorbell(env, { ring_timestamp: stale });
  mismatch.update(now);
  assert.equal(mismatch.rings, 0);
});

function kioskUrlEnvironment(t) {
  const storage = new Map();
  const env = keyboardEnvironment(t);
  window.sessionStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  let card;
  return (search, state, type = "ring") => {
    card?.disconnectedCallback();
    window.location = { search };
    card = kioskDoorbell(env);
    card.update(state, type);
    return card;
  };
}

test("ring=true plays once per open regardless of the previous event and keeps listening", (t) => {
  const open = kioskUrlEnvironment(t);
  const url = "?kiosk=1&ring=true";
  const now = new Date().toISOString();
  const yesterday = new Date(Date.now() - 86_400_000).toISOString();
  assert.equal(open("?ring=false", now).rings, 0);
  assert.equal(open(url, "unknown").rings, 1);
  assert.equal(open(url, "unavailable").rings, 1);
  assert.equal(open(url, now, "motion").rings, 1);
  assert.equal(open(url + "&ring_timestamp=invalid", now).rings, 1);
  const card = open(url, yesterday);
  assert.equal(card.rings, 1);
  assert.equal(card._ringDecision, "Melody started");
  card.update(yesterday);
  assert.equal(card.rings, 1);
  card.update(now);
  card.update(now);
  assert.equal(card.rings, 2);
  assert.equal(open(url, now).rings, 1);
  assert.equal(open(url, now).rings, 1);
});

test("ring=true works before Home Assistant or the doorbell entity is available", (t) => {
  const env = keyboardEnvironment(t);
  window.location = { search: "?ring=true" };
  const card = kioskDoorbell(env, { ring_timestamp: "old" });
  assert.equal(card.rings, 1);
  const context = card._ringContext;
  card.hass = { entities: {}, states: {} };
  card.update(new Date().toISOString());
  assert.equal(card._ringContext, context);
  assert.equal(card.rings, 1);
  window.dispatchEvent(new Event("location-changed"));
  assert.equal(card.rings, 1);
  window.location.search = "";
  window.dispatchEvent(new Event("location-changed"));
  assert.equal(card.rings, 1);
  window.location.search = "?ring=true";
  window.dispatchEvent(new Event("popstate"));
  assert.equal(card.rings, 2);
  card.disconnectedCallback();
  card.connectedCallback();
  assert.equal(card.rings, 3);
});

test("ring=true waits for wake and a plain URL stays silent", (t) => {
  const open = kioskUrlEnvironment(t);
  const stale = new Date(Date.now() - 60000).toISOString();
  for (const [url, count] of [["", 0], ["?ring=true", 1]]) {
    document.hidden = true;
    const card = open(url, stale);
    assert.equal(card.rings, 0);
    document.hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(card.rings, count);
    document.dispatchEvent(new Event("visibilitychange"));
    assert.equal(card.rings, count);
    card._diagnosticsOutput = {};
    CardUnderTest.prototype._updateDiagnosticsView.call(card);
    assert.match(card._diagnosticsOutput.textContent, /Doorbell entity: event.renamed/);
    assert.match(card._diagnosticsOutput.textContent, count ? /Melody started/ : /Opened without ring=true/);
  }
});

test("automatic playback resumes a temporarily suspended audio device once", async (t) => {
  const env = keyboardEnvironment(t);
  const card = kioskDoorbell(env);
  window.AudioContext = class {
    state = "suspended";
    async resume() { this.state = "running"; }
    async close() {}
  };
  card.update("unknown");
  const now = new Date().toISOString();
  card.update(now);
  await env.flush();
  card.update(now);
  assert.equal(card.rings, 1);
  assert.equal(card._ringDecision, "Melody started");
});

test("a pending autoplay request times out and never plays after a later gesture", async (t) => {
  const env = keyboardEnvironment(t);
  const card = kioskDoorbell(env);
  let resume;
  let expire;
  window.setTimeout = (callback, delay) => {
    assert.equal(delay, 1000);
    expire = callback;
  };
  window.AudioContext = class {
    state = "suspended";
    async resume() {
      await new Promise(resolve => { resume = resolve; });
      this.state = "running";
    }
    async close() {}
  };
  card.update("unknown");
  card.update(new Date().toISOString());
  expire();
  await env.flush();
  assert.match(card._ringDecision, /autoplay/);
  assert.equal(card._ringContext, undefined);
  resume();
  await env.flush();
  assert.equal(card.rings, 0);
});

test("failed automatic audio does not consume the ring on a subsequent navigation", (t) => {
  const open = kioskUrlEnvironment(t);
  const card = open("", "unknown");
  window.AudioContext = class {
    state = "suspended";
    close() { return Promise.resolve(); }
  };
  const now = new Date().toISOString();
  card.update(now);
  assert.match(card._ringNotice, /blocked/);
  assert.equal(open("?ring_timestamp=" + encodeURIComponent(now), now).rings, 1);
});

test("doorbell pairing retries if HA supplies event attributes after the registry", (t) => {
  const card = kioskDoorbell(keyboardEnvironment(t));
  const now = new Date().toISOString();
  window.location = { search: "?ring_timestamp=" + encodeURIComponent(now) };
  window.sessionStorage = { getItem: () => null, setItem() {} };
  const entities = {
    "camera.front": { device_id: "front" },
    "event.renamed": { device_id: "front" },
  };
  card.hass = { entities, states: {} };
  card.hass = { entities, states: {
    "event.renamed": { state: now, attributes: { device_class: "doorbell", event_type: "ring" } },
  } };
  assert.equal(card.rings, 1);
});

test("ring=true stays in the URL when session storage is disabled", (t) => {
  const env = keyboardEnvironment(t);
  window.location = new URL("https://example.test/doorbell?kiosk=1&ring=true#view");
  window.history = { replaceState: (_, __, url) => { window.location = url; } };
  const now = new Date().toISOString();
  const card = kioskDoorbell(env);
  card.update(now);
  assert.equal(card.rings, 1);
  assert.equal(window.location.href, "https://example.test/doorbell?kiosk=1&ring=true#view");
  const reloaded = kioskDoorbell(env);
  reloaded.update(now);
  assert.equal(reloaded.rings, 1);
});

test("a kiosk URL accepts only its fresh ring, once per tab, and keeps listening", (t) => {
  const openUrl = kioskUrlEnvironment(t);
  const now = new Date().toISOString().replace("Z", "+00:00");
  const stale = new Date(Date.now() - 60000).toISOString();
  const open = (timestamp, state, type) =>
    openUrl("?kiosk=1&ring_timestamp=" + encodeURIComponent(timestamp), state, type);
  assert.equal(open(stale, stale).rings, 0);
  assert.equal(open(now, stale).rings, 0);
  assert.equal(open(now, now, "motion").rings, 0);
  assert.equal(open(now, now).rings, 1);
  const reloaded = open(now, now);
  assert.equal(reloaded.rings, 0);
  reloaded.update(new Date(Date.parse(now) + 1000).toISOString());
  assert.equal(reloaded.rings, 1);
});

test("kiosk melody plays once for ten seconds and releases its audio context", async (t) => {
  const previous = window.AudioContext;
  t.after(() => { window.AudioContext = previous; });
  const notes = [];
  let closes = 0;
  window.AudioContext = class {
    state = "running";
    currentTime = 2;
    destination = {};
    createOscillator() {
      const note = { frequency: {}, connect() {}, start(at) { this.startAt = at; }, stop(at) { this.stopAt = at; } };
      notes.push(note);
      return note;
    }
    createGain() {
      return { connect() {}, gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } };
    }
    close() { closes += 1; return Promise.resolve(); }
  };
  const card = new CardUnderTest();
  await card._playRing();
  const count = notes.length;
  assert.ok(new Set(notes.map((note) => note.frequency.value)).size > 4);
  assert.equal(Math.min(...notes.map((note) => note.startAt)), 2);
  assert.equal(Math.max(...notes.map((note) => note.stopAt)), 12);
  const finish = notes.find((note) => note.stopAt === 12).onended;
  assert.equal(closes, 0);
  finish();
  assert.equal(closes, 1);
  assert.equal(card._ringContext, undefined);
  assert.equal(notes.length, count, "completion must not schedule another melody");

  await card._playRing(true);
  const previousFinish = notes.slice(count).find((note) => note.stopAt === 12).onended;
  await card._playRing(true);
  const replacement = card._ringContext;
  previousFinish();
  assert.equal(card._ringContext, replacement, "a late callback must not stop a new preview");
  assert.equal(closes, 2);
  card._stopRing();
});

test("blocked kiosk chime is reported and discarded without a delayed ring", (t) => {
  const previous = window.AudioContext;
  t.after(() => { window.AudioContext = previous; });
  let closes = 0;
  window.AudioContext = class {
    state = "suspended";
    close() { closes += 1; return Promise.resolve(); }
    createOscillator() { assert.fail("must not schedule a blocked ring"); }
  };
  const card = new CardUnderTest();
  card._kioskNotice = {};
  card._playRing();
  assert.match(card._kioskNotice.textContent, /Allow audio autoplay/);
  assert.equal(card._ringContext, undefined);
  assert.equal(closes, 1);
});

test("manual ring resumes suspended audio on a user gesture and clears the blocked notice", async (t) => {
  const previous = window.AudioContext;
  t.after(() => { window.AudioContext = previous; });
  const notes = [];
  let resumes = 0;
  window.AudioContext = class {
    state = "suspended";
    currentTime = 0;
    destination = {};
    async resume() { if (++resumes === 2) this.state = "running"; }
    createOscillator() {
      const note = { frequency: {}, connect() {}, start() {}, stop() {} };
      notes.push(note);
      return note;
    }
    createGain() {
      return { connect() {}, gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} } };
    }
    close() { return Promise.resolve(); }
  };
  const card = new CardUnderTest();
  card._kioskNotice = {};
  await card._playRing();
  assert.match(card._kioskNotice.textContent, /blocked/);
  assert.equal(resumes, 1);
  await card._playRing(true);
  assert.equal(resumes, 2);
  assert.ok(notes.length > 0);
  assert.equal(card._kioskNotice.textContent, "");
  const count = notes.length;
  notes.find((note) => note.onended).onended();
  assert.equal(notes.length, count);
  assert.equal(card._ringContext, undefined);
});

for (const action of ["PTT", "configured button"]) {
  test(`${action} acknowledges the ring before its action completes`, async (t) => {
    const env = keyboardEnvironment(t);
    const card = env.card();
    card._config.card_style = "kiosk";
    let closes = 0;
    card._ringContext = { close: async () => { closes += 1; } };
    if (action === "PTT") {
      let resolveMic;
      card._getMicrophoneStream = () => new Promise((resolve) => { resolveMic = resolve; });
      const talking = card._beginTalk({ preventDefault() {} });
      assert.equal(card._micPending, true);
      assert.equal(card._ringContext, undefined);
      assert.equal(closes, 1);
      await card._endTalk({ preventDefault() {} });
      resolveMic({ getTracks: () => [] });
      await talking;
    } else {
      card._config.button_entity = "button.gate";
      let rejectAction;
      card._hass = {
        states: { "button.gate": { state: "unknown" } },
        callService: () => new Promise((_, reject) => { rejectAction = reject; }),
      };
      const pressing = card._pressProxyButton();
      assert.equal(card._buttonPending, true);
      assert.equal(card._ringContext, undefined);
      assert.equal(closes, 1);
      rejectAction(new Error("Action failed"));
      await pressing;
      assert.equal(card._ringContext, undefined, "action failure must not resume ringing");
    }
  });
}

test("closing the card during manual audio resume prevents a late ring", async (t) => {
  const previous = window.AudioContext;
  t.after(() => { window.AudioContext = previous; });
  let resume;
  window.AudioContext = class {
    state = "suspended";
    resume() { return new Promise((resolve) => { resume = resolve; }); }
    createOscillator() { assert.fail("must not schedule a ring after cleanup"); }
    close() { return Promise.resolve(); }
  };
  const card = new CardUnderTest();
  const playing = card._playRing(true);
  card._resetKioskDisplay();
  resume();
  await playing;
  assert.equal(card._ringContext, undefined);
  assert.equal(card._ringNotice, "");
});

test("kiosk camera autoplay falls back to muted video with a read-only status", async () => {
  const card = new CardUnderTest();
  card._config = { card_style: "kiosk" };
  card._muted = false;
  const attributes = new Map();
  card._soundStatus = { setAttribute: (name, value) => attributes.set(name, value) };
  let plays = 0;
  card._video = { play: () => ++plays === 1
    ? Promise.reject(Object.assign(new Error("blocked"), { name: "NotAllowedError" })) : Promise.resolve() };
  card._remoteStream = {};
  card._attachRemoteStream();
  await new Promise(setImmediate);
  assert.equal(plays, 2);
  assert.equal(card._video.muted, true);
  assert.equal(attributes.get("data-muted"), "true");
  assert.match(attributes.get("aria-label"), /muted.*autoplay blocked/);
});

test("proxy button presses the configured HA entity once while pending and reports failures", async () => {
  const card = new CardUnderTest();
  card._config = { card_style: "kiosk", button_entity: "button.gate" };
  card._proxyButton = { setAttribute() {} };
  card._buttonErrorOutput = {};
  const calls = [];
  let reject;
  card._hass = {
    states: { "button.gate": { state: "unknown", attributes: { friendly_name: "Open gate" } } },
    callService: (...args) => { calls.push(args); return new Promise((_, fail) => { reject = fail; }); },
  };
  card._updateProxyButton();
  assert.equal(card._proxyButton.textContent, "Open gate");
  assert.equal(card._proxyButton.disabled, false);
  const press = card._pressProxyButton();
  await card._pressProxyButton();
  assert.deepEqual(calls, [["button", "press", { entity_id: "button.gate" }]]);
  assert.equal(card._proxyButton.disabled, true);
  reject(new Error("Permission denied"));
  await press;
  assert.match(card._buttonErrorOutput.textContent, /Permission denied/);
  assert.equal(card._proxyButton.disabled, false);
  card._hass.callService = async (...args) => { calls.push(args); };
  await card._pressProxyButton();
  assert.equal(card._buttonErrorOutput.textContent, "");
  card._hass.states["button.gate"].state = "unavailable";
  card._updateProxyButton();
  await card._pressProxyButton();
  assert.equal(card._proxyButton.disabled, true);
  assert.equal(calls.length, 2);
});

for (const mode of ["rtsp", "native"]) {
  test(`kiosk ${mode} PTT mutes while held and resumes listening on release`, async (t) => {
    const env = keyboardEnvironment(t);
    const card = env.card(mode);
    card._config.card_style = "kiosk";
    let source;
    let attachments = 0;
    card._video = {
      muted: true,
      get srcObject() { return source; },
      set srcObject(stream) { source = stream; attachments += 1; },
      play: () => Promise.resolve(),
    };
    card._remoteStream = {};
    card._attachRemoteStream();
    assert.equal(attachments, 1);
    card._muted = true;
    card._audioBlocked = true;
    env.key("keydown");
    await env.flush();
    assert.equal(card._talking, true);
    assert.equal(card._muted, true);
    assert.equal(card._video.muted, true);
    assert.equal(card._audioBlocked, false);
    assert.equal(attachments, 1, "PTT press must not reattach the video stream");
    env.key("keyup");
    await env.flush();
    assert.equal(card._talking, false);
    assert.equal(card._muted, false);
    assert.equal(card._video.muted, false);
    assert.equal(card.tracks[0].readyState, "ended");
    assert.equal(attachments, 1, "PTT release must not reattach the video stream");
  });
}

test("video attachment still updates when the remote stream changes", () => {
  const card = new CardUnderTest();
  card._video = { play: () => Promise.resolve() };
  const first = card._remoteStream = {};
  card._attachRemoteStream();
  assert.equal(card._video.srcObject, first);
  const second = card._remoteStream = {};
  card._attachRemoteStream();
  assert.equal(card._video.srcObject, second);
});

test("audio-only packetization preserves valid SDP line termination", () => {
  const card = new CardUnderTest();
  const offer = { type: "offer", sdp: "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=recvonly\r\n" };
  const result = card._setLowLatencyAudioPacketization(offer);
  assert.equal(result.type, "offer");
  assert.equal(result.sdp, "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=recvonly\r\na=ptime:20\r\na=maxptime:20\r\n");
  assert.equal(card._setLowLatencyAudioPacketization(result).sdp, result.sdp);
});

test("new cards prefill the title from the camera entity", () => {
  const config = CardUnderTest.getStubConfig(
    { states: { "camera.front_door": { attributes: { friendly_name: "Front Door" } } } },
    ["camera.front_door"],
  );
  assert.equal(config.title, "Front Door");
});

test("the editor exposes the supported video modes", () => {
  const field = CardUnderTest.getConfigForm().schema.find(({ name }) => name === "video_fit");
  assert.equal(field.selector.select.mode, "dropdown");
  assert.deepEqual(field.selector.select.options.map(({ value }) => value), [
    "cover", "contain", "fill", "full",
  ]);
});

test("talking mutes audio by default and exposes the override", () => {
  const field = CardUnderTest.getConfigForm().schema.find(
    ({ name }) => name === "mute_while_talking",
  );
  assert.equal(field.default, true);
  const card = new CardUnderTest();
  card._render = () => undefined;
  card.setConfig({ entity: "camera.front_door" });
  assert.equal(card._config.mute_while_talking, true);
  card.setConfig({ entity: "camera.front_door", mute_while_talking: false });
  assert.equal(card._config.mute_while_talking, false);
});

test("native talk mutes both playback paths before microphone permission", async () => {
  const previousSecureContext = window.isSecureContext;
  window.isSecureContext = true;
  const card = new CardUnderTest();
  card._config = { talk_mode: "native", mute_while_talking: true };
  card._streamReady = true;
  card._audioSender = {};
  card._video = { muted: false };
  card._nativeUsesMix = true;
  card._nativePlaybackGain = { gain: { value: 1 } };
  card._talkButton = { setPointerCapture: () => undefined };
  card._prepareNativeMixPlayback = () => undefined;
  card._updateTalkButton = () => undefined;
  card._updateSoundButton = () => undefined;
  card._updateDiagnosticsView = () => undefined;
  let resolveMic;
  card._getMicrophoneStream = () => new Promise((resolve) => { resolveMic = resolve; });
  const starting = card._beginTalk({ preventDefault: () => undefined, pointerId: 1 });
  assert.equal(card._muted, true);
  assert.equal(card._video.muted, true);
  assert.equal(card._nativePlaybackGain.gain.value, 0);
  await card._endTalk({ preventDefault: () => undefined });
  resolveMic({ getTracks: () => [] });
  await starting;
  assert.equal(card._muted, true);
  window.isSecureContext = previousSecureContext;
});

test("native talk resumes incoming audio after a successful PTT", async () => {
  const card = new CardUnderTest();
  card._config = { talk_mode: "native", mute_while_talking: true };
  card._audioSender = {};
  card._video = { muted: true };
  card._nativeUsesMix = true;
  card._nativePlaybackGain = { gain: { value: 0 } };
  card._muted = true;
  card._mutedBeforeTalk = true;
  card._talking = true;
  card._updateTalkButton = () => undefined;
  card._updateSoundButton = () => undefined;
  card._updateDiagnosticsView = () => undefined;
  await card._stopMicrophone();
  assert.equal(card._muted, false);
  assert.equal(card._video.muted, true);
  assert.equal(card._nativePlaybackGain.gain.value, 1);
});

test("native microphone asks browser to cancel local speaker echo", async () => {
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const requests = [];
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { mediaDevices: { getUserMedia: async (request) => { requests.push(request); return {}; } } },
  });
  try {
    const card = new CardUnderTest();
    card._config = { talk_mode: "native" };
    await card._getMicrophoneStream();
    assert.equal(requests[0].audio.echoCancellation, true);
    card._config.talk_mode = "rtsp";
    await card._getMicrophoneStream();
    assert.equal(requests[1].audio.echoCancellation, "remote-only");
  } finally {
    if (previousNavigator) Object.defineProperty(globalThis, "navigator", previousNavigator);
    else delete globalThis.navigator;
  }
});

test("native playback unlocks on push-to-talk gesture while temporarily muted", () => {
  const previousAudioContext = window.AudioContext;
  window.AudioContext = class {
    constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
    createGain() { return { gain: { value: 0 }, connect: () => undefined }; }
    resume() { this.state = "running"; return Promise.resolve(); }
  };
  try {
    const card = new CardUnderTest();
    card._config = { talk_mode: "native" };
    card._muted = true;
    card._prepareNativeMixPlayback(true);
    assert.equal(card._nativePlaybackContext.state, "running");
    assert.equal(card._nativePlaybackGain.gain.value, 0);
  } finally {
    window.AudioContext = previousAudioContext;
  }
});

test("video cards use content height in Sections grids", () => {
  const card = new CardUnderTest();
  card._render = () => undefined;
  for (const card_style of [undefined, "default", "video"]) {
    card.setConfig({ entity: "camera.front_door", card_style });
    assert.deepEqual(card.getGridOptions(), {
      rows: "auto", columns: 12, min_rows: 3, min_columns: 6,
    });
  }
  card.setConfig({ entity: "camera.front_door", card_style: "audio" });
  assert.deepEqual(card.getGridOptions(), {
    rows: 2, columns: 12, min_rows: 1, min_columns: 4,
  });
});

test("card style selects compact audio-only behavior", () => {
  const card = new CardUnderTest();
  card._render = () => undefined;
  card.setConfig({ entity: "camera.front_door", card_style: "audio" });
  assert.equal(card._audioOnly, true);
  assert.equal(card._controlsHidden, false);
  assert.equal(card.getCardSize(), 2);
});

test("video-only card style hides controls", () => {
  const card = new CardUnderTest();
  card._render = () => undefined;
  card.setConfig({ entity: "camera.front_door", card_style: "video" });
  assert.equal(card._audioOnly, false);
  assert.equal(card._controlsHidden, true);
});

test("blank title hides the header while omitted title remains visible", () => {
  const card = new CardUnderTest();
  card._render = () => undefined;
  card.setConfig({ entity: "camera.front_door" });
  assert.equal(card._titleVisible, true);
  card.setConfig({ entity: "camera.front_door", title: "" });
  assert.equal(card._titleVisible, false);
});

test("native mix playback mutes WebRTC audio and follows the sound control", () => {
  const card = new CardUnderTest();
  card._video = { muted: false, play: () => Promise.resolve() };
  card._updateSoundButton = () => undefined;
  card._nativeUsesMix = true;
  card._nativePlaybackGain = { gain: { value: 0 } };
  card._nativePlaybackContext = { resume: () => Promise.resolve() };
  card._muted = true;
  card._toggleSound();
  assert.equal(card._video.muted, true);
  assert.equal(card._nativePlaybackGain.gain.value, 1);
  card._toggleSound();
  assert.equal(card._nativePlaybackGain.gain.value, 0);
});

test("native talk keeps a working FLV WebRTC audio track audible", () => {
  const card = new CardUnderTest();
  card._video = { muted: true, play: () => Promise.resolve() };
  card._nativeMixAvailable = true;
  card._remoteStream = { getAudioTracks: () => [{ readyState: "live" }] };
  card._muted = false;
  card._updateNativeAudioRoute();
  assert.equal(card._nativeUsesMix, false);
  assert.equal(card._video.muted, false);
});

test("native mix replaces WebRTC only while playable frames arrive", async () => {
  const card = new CardUnderTest();
  card._config = { talk_mode: "native" };
  card._video = { muted: false };
  card._nativeMixAvailable = true;
  card._remoteStream = { getAudioTracks: () => [{ readyState: "live" }] };
  card._muted = false;
  card._nativePlaybackContext = {
    state: "running",
    currentTime: 0,
    createBuffer: (_channels, size) => ({
      duration: size / 16000,
      getChannelData: () => new Float32Array(size),
    }),
    createBufferSource: () => ({ connect: () => undefined, start: () => undefined }),
  };
  card._nativePlaybackGain = { gain: { value: 1 } };
  card._updateNativeAudioRoute();
  assert.equal(card._nativeUsesMix, false);
  assert.equal(card._video.muted, false);
  const previousSetTimeout = window.setTimeout;
  const previousClearTimeout = window.clearTimeout;
  let fallback;
  window.setTimeout = (callback) => { fallback = callback; return 1; };
  window.clearTimeout = () => undefined;
  try {
    await card._playNativeMixFrame(Buffer.from([0, 0, 0, 0]).toString("base64"));
    assert.equal(card._nativeUsesMix, false);
    await card._playNativeMixFrame(Buffer.from([100, 0, 100, 0]).toString("base64"));
    assert.equal(card._nativeUsesMix, true);
    assert.equal(card._video.muted, true);
    assert.equal(card._nativePlaybackGain.gain.value, 1);
    assert.equal(card._nativeMixFramesReceived, 2);
    assert.equal(card._nativeMixFramesScheduled, 1);
    fallback();
    assert.equal(card._nativeUsesMix, false);
    assert.equal(card._video.muted, false);
    assert.equal(card._nativePlaybackGain.gain.value, 0);
  } finally {
    window.setTimeout = previousSetTimeout;
    window.clearTimeout = previousClearTimeout;
  }
});

test("suspended native playback keeps WebRTC audio selected", async () => {
  const card = new CardUnderTest();
  card._config = { talk_mode: "native" };
  card._video = { muted: false };
  card._muted = false;
  card._nativeMixAvailable = true;
  card._remoteStream = { getAudioTracks: () => [{ readyState: "live" }] };
  let resumes = 0;
  card._nativePlaybackContext = {
    state: "suspended", resume: () => { resumes += 1; return Promise.resolve(); },
  };
  card._nativePlaybackGain = { gain: { value: 1 } };
  await card._playNativeMixFrame(Buffer.from([100, 0]).toString("base64"));
  assert.equal(card._nativeUsesMix, false);
  assert.equal(card._video.muted, false);
  assert.equal(card._nativeMixFramesReceived, 1);
  assert.equal(card._nativeMixFramesScheduled, 0);
  assert.equal(resumes, 0);
});

test("sound button unlocks native mix playback without selecting it early", () => {
  const previousAudioContext = window.AudioContext;
  let resumes = 0;
  window.AudioContext = class {
    constructor() { this.state = "suspended"; this.currentTime = 0; this.destination = {}; }
    createGain() { return { gain: { value: 0 }, connect: () => undefined }; }
    resume() { resumes += 1; this.state = "running"; return Promise.resolve(); }
  };
  try {
    const card = new CardUnderTest();
    card._config = { talk_mode: "native" };
    card._video = { muted: true, play: () => Promise.resolve() };
    card._nativeMixAvailable = true;
    card._toggleSound();
    assert.equal(resumes, 1);
    assert.equal(card._nativePlaybackContext.state, "running");
    assert.equal(card._nativePlaybackGain.gain.value, 0);
    assert.equal(card._nativeUsesMix, false);
    assert.equal(card._video.muted, false);
  } finally {
    window.AudioContext = previousAudioContext;
  }
});

test("debug view identifies the selected audio source and talkback path", () => {
  const card = new CardUnderTest();
  card._config = { talk_mode: "native" };
  card._diagnosticsOutput = { textContent: "" };
  card._nativeMixAvailable = true;
  card._remoteStream = { getAudioTracks: () => [{ readyState: "live" }] };
  card._muted = false;
  card._updateNativeAudioRoute();
  assert.match(card._diagnosticsOutput.textContent, /Incoming audio source: WebRTC camera track/);
  assert.match(card._diagnosticsOutput.textContent, /Outgoing talk path: Native Baichuan/);
  assert.match(card._diagnosticsOutput.textContent, /Audio output: unmuted/);

  card._remoteStream = { getAudioTracks: () => [] };
  card._updateNativeAudioRoute();
  assert.match(card._diagnosticsOutput.textContent, /Incoming audio source: none \(waiting for audio track\)/);
  card._setNativeMixActive(true);
  assert.match(card._diagnosticsOutput.textContent, /Incoming audio source: Native mix \(Baichuan\)/);
  assert.match(card._diagnosticsOutput.textContent, /Native mix advertised: yes/);
  assert.match(card._diagnosticsOutput.textContent, /Native mix frames: 0 received, 0 scheduled/);

  card._nativeMixAvailable = false;
  card._config.talk_mode = "rtsp";
  card._muted = true;
  card._updateNativeAudioRoute();
  assert.match(card._diagnosticsOutput.textContent, /Incoming audio source: none \(waiting for audio track\)/);
  assert.match(card._diagnosticsOutput.textContent, /Outgoing talk path: WebRTC \/ RTSP backchannel/);
  assert.match(card._diagnosticsOutput.textContent, /Audio output: muted/);
  card._video = { muted: true, play: () => Promise.resolve() };
  card._toggleSound();
  assert.match(card._diagnosticsOutput.textContent, /Audio output: unmuted/);
});

test("native mix fallback reasons are logged once and only in debug mode", () => {
  const card = new CardUnderTest();
  const previousWarn = console.warn;
  const warnings = [];
  console.warn = (message) => warnings.push(message);
  try {
    card._render = () => undefined;
    card.setConfig({ entity: "camera.front_door", talk_mode: "native", debug: false });
    card._noteNativeMixFallback("native mix PCM frames are silent");
    assert.equal(warnings.length, 0);
    card.setConfig({ entity: "camera.front_door", talk_mode: "native", debug: true });
    card._noteNativeMixFallback("native mix PCM frames are silent");
    card._noteNativeMixFallback("native mix PCM frames are silent");
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /Native mix fallback: native mix PCM frames are silent/);
    card._noteNativeMixFallback("native mix frames stopped for 500 ms");
    assert.equal(warnings.length, 2);
  } finally {
    console.warn = previousWarn;
  }
});

test("debug continuously checks missing native mix frames, including during talk", async () => {
  const previousWarn = console.warn;
  const previousSetInterval = window.setInterval;
  const previousClearInterval = window.clearInterval;
  const warnings = [];
  let watchdog;
  let watchdogStopped = false;
  console.warn = (message) => warnings.push(message);
  window.setInterval = (callback) => { watchdog = callback; return 1; };
  window.clearInterval = () => { watchdogStopped = true; };
  try {
    const makeCard = (audio_stream_mode) => {
      const card = new CardUnderTest();
      card._config = { entity: "camera.front_door", talk_mode: "native", debug: true };
      card._hass = {
        callWS: async () => ({ token: "owner", audio_stream_mode }),
        connection: { subscribeMessage: async () => () => undefined },
      };
      return card;
    };
    await makeCard("followVideoStream")._ensureNativeTalkSession();
    assert.match(warnings[0], /did not advertise mixAudioStream/);
    const card = makeCard("mixAudioStream");
    await card._ensureNativeTalkSession();
    card._nativeMixSubscribedAt = performance.now() - 2100;
    watchdog();
    assert.match(warnings[1], /no native mix PCM frames received within 2 seconds/);
    watchdog();
    assert.equal(warnings.length, 2);
    card._nativeTalking = true;
    card._nativeMixTalkStartedAt = performance.now() - 2100;
    card._nativeMixTalkStartFrameCount = 0;
    watchdog();
    assert.match(warnings[2], /no native mix PCM frames received while talking for 2 seconds/);
    card._nativeMixFramesReceived = 1;
    card._nativeMixLastFrameAt = performance.now();
    watchdog();
    assert.equal(warnings.length, 3);
    await card._stopNativeTalkSession();
    assert.equal(watchdogStopped, true);
  } finally {
    console.warn = previousWarn;
    window.setInterval = previousSetInterval;
    window.clearInterval = previousClearInterval;
  }
});

test("native card explicitly claims its talk session", async () => {
  const card = new CardUnderTest();
  card._render = () => undefined;
  card.setConfig({ entity: "camera.front_door", talk_mode: "native" });
  const messages = [];
  card._hass = {
    callWS: async (message) => {
      messages.push(message);
      return { token: "new-owner", sample_rate: 16000, samples_per_frame: 1024 };
    },
    connection: { subscribeMessage: async () => () => undefined },
  };
  await card._ensureNativeTalkSession();
  assert.equal(messages[0].action, "start");
  assert.equal(messages[0].claim, true);
  assert.equal(card._nativeToken, "new-owner");
});

function webRTCEnvironment(t) {
  const previousDocument = global.document;
  const previousPeer = window.RTCPeerConnection;
  const previousGlobalPeer = global.RTCPeerConnection;
  const previousSetTimeout = window.setTimeout;
  const previousStream = global.MediaStream;
  const directions = [];
  t.after(() => {
    global.document = previousDocument;
    window.RTCPeerConnection = previousPeer;
    global.RTCPeerConnection = previousGlobalPeer;
    window.setTimeout = previousSetTimeout;
    global.MediaStream = previousStream;
  });
  global.document = { hidden: false };
  global.MediaStream = class { getTracks() { return []; } };
  window.RTCPeerConnection = class {
    constructor() { this.connectionState = "new"; }
    addTransceiver(kind, options) {
      directions.push([kind, options.direction]);
      return { receiver: {}, sender: { replaceTrack: async () => { throw new Error("unexpected track"); } } };
    }
    createOffer() { return Promise.resolve({ sdp: "v=0\r\n" }); }
    setLocalDescription(offer) { this.localDescription = offer; return Promise.resolve(); }
    close() { this.connectionState = "closed"; }
  };
  global.RTCPeerConnection = window.RTCPeerConnection;
  window.setTimeout = () => 1;
  const card = new CardUnderTest();
  card._render = card._startDiagnostics = card._updateTalkButton = card._updateDiagnosticsView = () => {};
  card._setStatus = (message) => { card.status = message; };
  card.setConfig({ entity: "camera.front_door", talk_mode: "native" });
  card.isConnected = true;
  card._hass = {
    callWS: async () => ({ configuration: {} }),
    connection: { subscribeMessage: () => () => undefined },
  };
  return { card, directions };
}

test("native mode receives WebRTC audio without sending a keepalive track", async (t) => {
  const { card, directions } = webRTCEnvironment(t);
  await card._start();
  assert.deepEqual(directions[0], ["audio", "recvonly"], card.status);
  assert.equal(card._keepaliveTrack, undefined);
  assert.equal(card.status, "Connecting…");
});

test("rejected WebRTC offers close the peer and schedule a retry", async (t) => {
  const { card } = webRTCEnvironment(t);
  let peer;
  card._hass.connection.subscribeMessage = async () => {
    peer = card._peer;
    throw new Error("Offer rejected");
  };
  await card._start();
  assert.equal(card.status, "Offer rejected");
  assert.equal(peer.connectionState, "closed");
  assert.equal(card._peer, undefined);
  assert.equal(card._reconnectTimer, 1);
});

test("showing the tab waits for the hidden stream to finish closing", async (t) => {
  const { card } = webRTCEnvironment(t);
  await card._start();
  const previous = card._peer;
  const closing = deferred();
  card._stopNativeTalkSession = () => closing.promise;
  document.hidden = true;
  card._visibilityHandler();
  await new Promise(setImmediate);
  document.hidden = false;
  card._visibilityHandler();
  await new Promise(setImmediate);
  closing.resolve();
  await new Promise(setImmediate);
  assert.equal(previous.connectionState, "closed");
  assert.ok(card._peer && card._peer !== previous);
});

test("native audio diagnostics read the actual offer and answer directions", () => {
  const card = new CardUnderTest();
  const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=recvonly\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n";
  const answer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=sendonly\r\n";
  assert.equal(card._audioSdpDirection(offer), "recvonly");
  assert.equal(card._audioSdpDirection(answer), "sendonly");
  assert.equal(card._audioSdpDirection("v=0\r\nm=video 9 UDP/TLS/RTP/SAVPF 96\r\na=sendonly\r\n"), undefined);
});

test("native browser queue counts frames dropped during WebSocket stalls", () => {
  const card = new CardUnderTest();
  card._nativeTalking = true;
  card._nativePendingSends.add(Promise.resolve());
  card._nativePendingSends.add(Promise.resolve());
  card._diagnostics.nativeBrowserDroppedFrames = 0;
  card._handleNativePcm(new ArrayBuffer(2048));
  assert.equal(card._diagnostics.nativeQueueOverflow, true);
  assert.equal(card._diagnostics.nativeBrowserDroppedFrames, 1);
  assert.equal(card._nativePendingSends.size, 2);
});

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};

for (const mode of ["rtsp", "native"]) {
  test(`late ${mode} microphone acquisition cannot replace a newer press`, async (t) => {
    const env = keyboardEnvironment(t);
    const card = env.card(mode);
    const [first, second] = await Promise.all([card._getMicrophoneStream(), card._getMicrophoneStream()]);
    const late = deferred();
    card._getMicrophoneStream = () => late.promise;
    const event = { preventDefault() {} };
    const pending = card._beginTalk(event);
    await card._endTalk();
    card._getMicrophoneStream = async () => second;
    await card._beginTalk(event);
    late.resolve(first);
    await pending;
    assert.equal(card.tracks[0].readyState, "ended");
    assert.equal(card._micStream, second);
    assert.equal(card._talking, true);
    await card._endTalk();
    assert.equal(card.tracks[1].readyState, "ended");
  });
}

test("native microphone release does not wait for an audio acknowledgement", async () => {
  const card = new CardUnderTest();
  const ack = deferred();
  let stopped = false;
  card._config = { talk_mode: "native" };
  card._micStream = { getTracks: () => [{ stop: () => { stopped = true; } }] };
  card._nativeTalking = true;
  card._nativePendingSends.add(ack.promise);
  const cleanup = card._stopMicrophone();
  assert.equal(stopped, true);
  await cleanup;
  assert.equal(card._nativeTalking, false);
  ack.resolve();
});

for (const phase of ["start", "subscribe"]) {
  test(`native camera change during ${phase} releases the original camera`, async () => {
    const card = new CardUnderTest();
    const pending = deferred();
    const messages = [];
    card._config = { entity: "camera.a", talk_mode: "native" };
    card._hass = {
      callWS: async (msg) => {
        messages.push(msg);
        if (msg.action === "start") {
          if (phase === "start") await pending.promise;
          return { token: "owner-a" };
        }
      },
      connection: { subscribeMessage: async (_handler, msg) => {
        messages.push(msg);
        if (phase === "subscribe") await pending.promise;
        return () => undefined;
      } },
    };
    const startup = card._ensureNativeTalkSession();
    await Promise.resolve();
    card._config = { entity: "camera.b", talk_mode: "native" };
    const cleanup = card._stopNativeTalkSession();
    pending.resolve();
    await Promise.all([startup, cleanup]);
    assert.ok(messages.some((msg) => msg.action === "stop" && msg.entity_id === "camera.a" && msg.token === "owner-a"));
    assert.ok(messages.every((msg) => msg.entity_id === "camera.a"));
    assert.equal(card._nativeSessionReady, false);
  });
}

test("displaced native capture invalidates readiness and can explicitly reacquire", async () => {
  const card = new CardUnderTest();
  card._config = { entity: "camera.a", talk_mode: "native" };
  card._setStatus = () => undefined;
  card._hass = {
    callWS: async (msg) => {
      if (msg.action === "audio") throw { message: "Native talk session is no longer active" };
      return { token: "new-owner" };
    },
    connection: { subscribeMessage: async () => () => undefined },
  };
  card._nativeSession = { entity: "camera.a", hass: card._hass, token: "old-owner" };
  card._nativeToken = "old-owner";
  card._nativeSessionReady = true;
  card._nativeTalking = true;
  card._handleNativePcm(new ArrayBuffer(2048));
  await Promise.allSettled([...card._nativePendingSends]);
  assert.equal(card._nativeSessionReady, false);
  assert.equal(card._nativeTalking, false);
  assert.equal(card._nativeSessionLost, true);
  await card._ensureNativeTalkSession();
  assert.equal(card._nativeSessionReady, true);
  assert.equal(card._nativeToken, "new-owner");
});
