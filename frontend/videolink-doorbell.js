const CARD_VERSION = "0.13.18";

class VideolinkDoorbellCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._hass = undefined;
    this._haConnection = undefined;
    this._haCleanup = Promise.resolve();
    this._socketDisconnected = false;
    this._config = undefined;
    this._peer = undefined;
    this._remoteStream = undefined;
    this._micStream = undefined;
    this._keepaliveContext = undefined;
    this._keepaliveSource = undefined;
    this._keepaliveGain = undefined;
    this._microphoneSource = undefined;
    this._microphoneGain = undefined;
    this._keepaliveTrack = undefined;
    this._audioSender = undefined;
    this._nativeContext = undefined;
    this._nativeSource = undefined;
    this._nativeProcessor = undefined;
    this._nativeGain = undefined;
    this._nativeWorkletUrl = undefined;
    this._nativeSampleRate = 16000;
    this._nativeFrameSamples = 1024;
    this._nativePlaybackContext = undefined;
    this._nativePlaybackGain = undefined;
    this._nativePlaybackNextTime = 0;
    this._nativePlaybackChain = Promise.resolve();
    this._nativeMixUnsubscribe = undefined;
    this._nativeSessionReady = false;
    this._nativeSessionStarting = undefined;
    this._micGeneration = 0;
    this._nativeToken = undefined;
    this._nativeMixAvailable = false;
    this._nativeUsesMix = false;
    this._nativeMixFallbackTimer = undefined;
    this._nativeMixWatchdog = undefined;
    this._nativeMixSubscribedAt = undefined;
    this._nativeMixLastFrameAt = undefined;
    this._nativeMixTalkStartedAt = undefined;
    this._nativeMixTalkStartFrameCount = 0;
    this._nativeMixFallbackReason = undefined;
    this._nativeMixLoggedReasons = new Set();
    this._nativeMixFramesReceived = 0;
    this._nativeMixFramesScheduled = 0;
    this._nativePcm = [];
    this._nativePendingSends = new Set();
    this._nativeQueueLimit = 2;
    this._nativeFrameCount = 0;
    this._nativeLastCaptureAt = undefined;
    this._nativeDiagnosticsLastPollAt = undefined;
    this._nativeTalking = false;
    this._toneTesting = false;
    this._sessionId = undefined;
    this._pendingCandidates = [];
    this._pendingRemoteCandidates = [];
    this._unsubscribe = undefined;
    this._startingGeneration = undefined;
    this._connectionGeneration = 0;
    this._reconnectTimer = undefined;
    this._reconnectAttempt = 0;
    this._streamReady = false;
    this._micPending = false;
    this._talking = false;
    this._talkRequested = false;
    this._spaceHeld = false;
    this._talkTrace = [];
    this._muted = true;
    this._mutedBeforeTalk = undefined;
    this._audioBlocked = false;
    this._ringRegistry = undefined;
    this._ringEntity = undefined;
    this._lastRingTime = undefined;
    this._handledRing = undefined;
    this._urlRingHandled = false;
    this._ringDecision = "";
    this._cancelOpeningRing = undefined;
    this._ringContext = undefined;
    this._ringNotice = "";
    this._buttonPending = false;
    this._buttonError = "";
    this._diagnosticTimer = undefined;
    this._collectingStats = false;
    this._diagnosticStatsSample = undefined;
    this._diagnostics = {};
    this._outboundPacketsAtAttach = undefined;
  }

  static getStubConfig(hass, entities) {
    const entity = entities?.find((candidate) => candidate.startsWith("camera."));
    const title = entity
      ? hass?.states?.[entity]?.attributes?.friendly_name || entity
      : "";
    return { entity: entity || "", title, video_fit: "contain" };
  }

  static getConfigForm() {
    return {
      schema: [
        { name: "entity", required: true, selector: { entity: { domain: "camera" } } },
        { name: "title", selector: { text: {} } },
        { name: "video_fit", default: "contain", selector: { select: { mode: "dropdown", options: [
          { value: "cover", label: "Cropped" },
          { value: "contain", label: "Scaled" },
          { value: "fill", label: "Stretched" },
          { value: "full", label: "Full" },
        ] } } },
        { name: "card_style", selector: { select: { mode: "dropdown", options: [
          { value: "video", label: "Video only" },
          { value: "audio", label: "Audio only" },
          { value: "audio_video", label: "Audio and video" },
          { value: "kiosk", label: "Kiosk" },
        ] } } },
        { name: "ring_entity", selector: { entity: { domain: "event", device_class: "doorbell" } } },
        { name: "button_entity", selector: { entity: { domain: "button" } } },
        { name: "button_label", selector: { text: {} } },
        { name: "enable_popup", selector: { boolean: {} } },
        { name: "talk_mode", selector: { select: { mode: "dropdown", options: [
          { value: "rtsp", label: "RTSP" },
          { value: "native", label: "Native" },
        ] } } },
        { name: "mute_while_talking", default: true, selector: { boolean: {} } },
        { name: "debug", selector: { boolean: {} } },
      ],
      computeLabel: (schema) => ({
        entity: "Camera entity",
        title: "Title",
        video_fit: "Video fit",
        card_style: "Card style",
        ring_entity: "Doorbell event (automatic for Videolink)",
        button_entity: "Kiosk button entity",
        button_label: "Kiosk button label",
        enable_popup: "Enable video popup",
        talk_mode: "Talk mode",
        mute_while_talking: "Mute while talking",
        debug: "Show stream diagnostics",
      })[schema.name],
    };
  }

  setConfig(config) {
    if (!config.entity || !config.entity.startsWith("camera.")) {
      throw new Error("A camera entity is required");
    }
    if (config.button_entity && !/^button\.[a-z0-9_]+$/.test(config.button_entity)) {
      throw new Error("The kiosk button must be a button entity");
    }
    if (config.ring_entity && !/^event\.[a-z0-9_]+$/.test(config.ring_entity)) {
      throw new Error("The doorbell must be an event entity");
    }
    const previous = this._config;
    const changed = previous?.entity !== config.entity;
    const cardStyle = ["video", "audio", "audio_video", "kiosk"].includes(config.card_style)
      ? config.card_style
      : "audio_video";
    const mediaChanged = changed || previous?.card_style !== cardStyle;
    const controlsHidden = Boolean(previous) && previous.card_style !== "video" && cardStyle === "video";
    const videoFit = ["cover", "contain", "fill", "full"].includes(config.video_fit)
      ? config.video_fit
      : "contain";
    const talkMode = ["rtsp", "native"].includes(config.talk_mode)
      ? config.talk_mode
      : "rtsp";
    const talkModeChanged = Boolean(previous) && previous.talk_mode !== talkMode;
    const nativeTalkDisabled = previous?.talk_mode === "native" && talkMode !== "native";
    this._config = {
      card_style: cardStyle,
      enable_popup: false,
      talk_mode: talkMode,
      mute_while_talking: true,
      debug: false,
      ...config,
      card_style: cardStyle,
      video_fit: videoFit,
      talk_mode: talkMode,
    };
    if (!previous || changed || (previous.card_style === "kiosk") !== (cardStyle === "kiosk")) {
      this._muted = cardStyle !== "kiosk";
      this._audioBlocked = false;
    }
    if (mediaChanged || previous?.ring_entity !== config.ring_entity) {
      this._resetKioskDisplay();
    }
    if (previous?.button_entity !== config.button_entity) this._buttonError = "";
    if ((changed && previous) || controlsHidden || talkModeChanged || nativeTalkDisabled) {
      this._runLifecycle("stop talk on card change", async () => {
        await this._stopMicrophone();
        if (changed || nativeTalkDisabled || (controlsHidden && this._config.talk_mode === "native")) {
          await this._stopNativeTalkSession();
        }
      });
    }
    this._render();
    this._updateKioskRing();
    if (this._config.debug && !previous?.debug && this._nativeMixFallbackReason) {
      this._noteNativeMixFallback(this._nativeMixFallbackReason);
    }
    if ((mediaChanged || talkModeChanged) && this.isConnected) {
      this._runLifecycle("restart stream", () => this._restart());
    }
  }

  set hass(hass) {
    const firstUpdate = !this._hass;
    this._hass = hass;
    const connectionChanged = this._bindHaConnection();
    if (connectionChanged) {
      this._resetKioskDisplay();
      this._queueHaCleanup("clean up replaced HA connection");
    }
    this._updateKioskRing();
    if ((firstUpdate || connectionChanged) && this.isConnected) {
      this._runLifecycle("start stream", () => this._start());
    }
    this._updateTitle();
    this._updateTalkButton();
    this._updateProxyButton();
  }

  getCardSize() {
    return this._audioOnly ? 2 : 5;
  }

  get _audioOnly() {
    return this._config?.card_style === "audio";
  }

  get _kiosk() {
    return this._config?.card_style === "kiosk";
  }

  get _titleVisible() {
    const title = this._config?.title;
    return title == null || String(title).trim() !== "";
  }

  get _controlsHidden() {
    return this._config?.card_style === "video";
  }

  getGridOptions() {
    // Video height follows the stream aspect ratio; fixed rows can overlap the next section.
    return this._audioOnly
      ? { rows: 2, columns: 12, min_rows: 1, min_columns: 4 }
      : { rows: "auto", columns: 12, min_rows: 3, min_columns: 6 };
  }

  connectedCallback() {
    this._render();
    this._updateKioskRing();
    this._bindHaConnection();
    this._runLifecycle("start stream", () => this._start());
    document.addEventListener("visibilitychange", this._visibilityHandler);
    document.addEventListener("keydown", this._traceSpaceCapture, true);
    document.addEventListener("keydown", this._spaceKeyDown);
    document.addEventListener("keyup", this._spaceKeyUp, true);
    window.addEventListener("blur", this._windowBlurHandler);
    window.addEventListener("location-changed", this._ringLocationChanged);
    window.addEventListener("popstate", this._ringLocationChanged);
    window.addEventListener("resize", this._updateKioskHeight);
    window.visualViewport?.addEventListener("resize", this._updateKioskHeight);
  }

  disconnectedCallback() {
    this._urlRingHandled = false;
    this._resetKioskDisplay();
    document.removeEventListener("visibilitychange", this._visibilityHandler);
    document.removeEventListener("keydown", this._traceSpaceCapture, true);
    document.removeEventListener("keydown", this._spaceKeyDown);
    document.removeEventListener("keyup", this._spaceKeyUp, true);
    window.removeEventListener("blur", this._windowBlurHandler);
    window.removeEventListener("location-changed", this._ringLocationChanged);
    window.removeEventListener("popstate", this._ringLocationChanged);
    window.removeEventListener("resize", this._updateKioskHeight);
    window.visualViewport?.removeEventListener("resize", this._updateKioskHeight);
    this._traceTalk("Card disconnected; cleaning up talk");
    this._bindHaConnection();
    this._queueHaCleanup("clean up stream");
  }

  _bindHaConnection() {
    const connection = this.isConnected ? this._hass?.connection : undefined;
    if (connection === this._haConnection) return false;
    const previous = this._haConnection;
    previous?.removeEventListener?.("disconnected", this._haDisconnected);
    previous?.removeEventListener?.("ready", this._haReady);
    this._haConnection = connection;
    connection?.addEventListener?.("disconnected", this._haDisconnected);
    connection?.addEventListener?.("ready", this._haReady);
    return Boolean(previous && connection);
  }

  _queueHaCleanup(operation) {
    // Invalidate pending negotiation and disable PTT before any async teardown.
    this._connectionGeneration += 1;
    this._streamReady = false;
    this._updateTalkButton();
    const previous = this._haCleanup;
    this._haCleanup = this._runLifecycle(operation, async () => {
      await previous;
      await this._cleanup();
    });
    return this._haCleanup;
  }

  _haDisconnected = () => {
    // HA already disposes subscriptions and their native owners on socket loss.
    // Old command IDs must never be unsubscribed on a newly opened socket.
    this._socketDisconnected = true;
    this._lastRingTime = undefined;
    this._updateProxyButton();
    this._queueHaCleanup("clean up lost HA connection");
  };

  _haReady = () => {
    this._updateProxyButton();
    this._runLifecycle("restore HA connection", () => this._start());
  };

  async _subscribeMessage(callback, message, connection = this._hass.connection) {
    // The HA connection library leaves an unacknowledged, non-resubscribing
    // subscription pending after socket loss. Release our waiter explicitly.
    let disconnected;
    const interrupted = new Promise((_resolve, reject) => {
      disconnected = () => reject(new Error("Home Assistant connection lost"));
      connection.addEventListener?.("disconnected", disconnected);
    });
    try {
      if (connection.connected === false) throw new Error("Home Assistant connection lost");
      return await Promise.race([
        connection.subscribeMessage(callback, message, { resubscribe: false }),
        interrupted,
      ]);
    } finally {
      connection.removeEventListener?.("disconnected", disconnected);
    }
  }

  _visibilityHandler = () => {
    this._traceTalk(`Page visibility: ${document.hidden ? "hidden; cleaning up talk" : "visible"}`);
    if (document.hidden) {
      // If the display sleeps during layout, recheck the request on wake.
      if (this._cancelOpeningRing) this._lastRingTime = undefined;
      this._stopRing();
      this._queueHaCleanup("clean up hidden stream");
    } else {
      this._updateKioskRing();
      this._runLifecycle("restart visible stream", () => this._start());
    }
  };

  _windowBlurHandler = () => {
    this._traceTalk("Window blurred; stopping talk");
    this._runLifecycle("stop talk on window blur", () => this._endTalk());
  };

  _resetKioskDisplay() {
    this._ringRegistry = undefined;
    this._ringEntity = undefined;
    this._lastRingTime = undefined;
    this._ringNotice = "";
    this._ringDecision = "";
    this._stopRing();
  }

  _ringStatus(message) {
    if (this._ringDecision === message) return;
    this._ringDecision = message;
    this._updateDiagnosticsView();
  }

  _ringLocationChanged = () => this._updateKioskRing();

  _updateKioskRing() {
    if (!this._kiosk || !this.isConnected) return;
    const location = window.location;
    const path = (location?.pathname || "") + (location?.search || "");
    if (path !== this._ringPath) {
      this._cancelOpeningRing?.();
      this._ringPath = path;
      this._urlRingHandled = false;
      this._urlRingRequested = new URLSearchParams(location?.search).get("ring") === "true";
    }
    const urlRing = this._urlRingRequested;
    if (urlRing && !this._urlRingHandled && !this._cancelOpeningRing) {
      if (document.hidden) {
        this._ringStatus("Waiting for the display to wake");
      } else {
        this._waitForKioskDisplay();
      }
    }
    if (!this._hass?.states || this._hass.connection?.connected === false) return;

    // Both entities share a device even when users rename their entity IDs.
    const { entities, states } = this._hass;
    if (this._ringRegistry !== entities || !this._ringEntity) {
      this._ringRegistry = entities;
      const device = entities?.[this._config.entity]?.device_id;
      const id = this._config.ring_entity || (device && Object.keys(entities).find((key) =>
        key.startsWith("event.") && entities[key].device_id === device
          && (entities[key].translation_key === "doorbell"
            || states[key]?.attributes?.device_class === "doorbell"))) || null;
      if (id !== this._ringEntity) {
        this._ringEntity = id;
        this._lastRingTime = undefined;
        if (!urlRing) this._stopRing();
      }
    }
    const event = states[this._ringEntity];
    // The URL requests its own chime. Use the current event only as a
    // baseline for subsequent physical presses, even if HA connects late.
    if (urlRing && (!this._urlRingHandled || this._lastRingTime === undefined)) {
      const time = Date.parse(event?.state);
      if (Number.isFinite(time)) this._lastRingTime = time;
      else if (event?.state === "unknown") this._lastRingTime = 0;
      return;
    }
    if (!this._ringEntity) return this._ringStatus("No paired doorbell found. Set ring_entity on this card.");
    if (!event || event.state === "unavailable") return this._ringStatus("Waiting for the doorbell entity");
    if (event.state === "unknown") {
      if (!document.hidden) this._lastRingTime ??= 0;
      if (!urlRing) this._ringStatus("No press recorded");
      return;
    }
    // HA restores the last event on startup. Only a newer timestamp is a press.
    const time = Date.parse(event.state);
    const initial = this._lastRingTime === undefined;
    if (!Number.isFinite(time)) return this._ringStatus("Invalid doorbell timestamp");
    if (!initial && time <= this._lastRingTime) return;
    // TouchKio can load the dashboard while the display is still waking.
    // Defer only the initial snapshot. Hidden live presses stay silent.
    if (initial && document.hidden) return this._ringStatus("Waiting for the display to wake");
    this._lastRingTime = time;
    this._cancelOpeningRing?.();
    if (event.attributes?.event_type !== "ring") return this._ringStatus("Latest event is not a ring");
    if (document.hidden) return this._ringStatus("Press received while hidden");
    if (initial && !this._matchesOpeningRing(event.state, time)) return;
    if (initial && window.IntersectionObserver) {
      this._waitForKioskDisplay(event.state, time);
      return;
    }
    const rect = this.getBoundingClientRect();
    if (!rect.width || !rect.height || rect.bottom <= 0 || rect.top >= window.innerHeight
      || rect.right <= 0 || rect.left >= window.innerWidth) {
      if (window.IntersectionObserver && this._matchesOpeningRing(event.state, time)) {
        this._waitForKioskDisplay(event.state, time);
      } else {
        this._ringStatus("Card outside the viewport");
      }
      return;
    }
    this._playRing(false, event.state);
  }

  _matchesOpeningRing(timestamp, time) {
    const params = new URLSearchParams(window.location?.search);
    const requested = this._config.ring_timestamp ?? params.get("ring_timestamp");
    if (requested !== timestamp) {
      this._ringStatus(requested != null ? "Timestamp mismatch" : "Opened without ring=true");
      return false;
    }
    const age = Date.now() - time;
    if (Math.abs(age) > 10000) {
      this._ringStatus(`Outside the 10-second window (age ${age} ms). Check loading time and clock sync.`);
      return false;
    }
    return true;
  }

  _waitForKioskDisplay(timestamp, time) {
    // Home Assistant may populate the card before its dashboard view is laid out.
    const play = () => {
      if (!this.isConnected || document.hidden) return;
      if (timestamp === undefined) {
        this._urlRingHandled = true;
      } else if (this._lastRingTime !== time || !this._matchesOpeningRing(timestamp, time)) {
        return;
      }
      this._playRing(false, timestamp);
    };
    if (!window.IntersectionObserver) return play();
    this._ringStatus("Waiting for the card to become visible");
    const observer = new window.IntersectionObserver((entries) => {
      if (this._cancelOpeningRing !== cancel || !entries.some(entry => entry.isIntersecting)) return;
      cancel();
      play();
    });
    const cancel = () => {
      observer.disconnect();
      window.clearTimeout(timer);
      this._cancelOpeningRing = undefined;
    };
    const timer = timestamp === undefined ? undefined : window.setTimeout(() => {
      cancel();
      this._ringStatus("Card did not become visible within 10 seconds");
    }, 10000);
    this._cancelOpeningRing = cancel;
    observer.observe(this);
  }

  _alreadyPlayed(timestamp) {
    const key = `videolink:last-url-ring:${this._ringEntity}`;
    if (this._handledRing?.entity === this._ringEntity && this._handledRing.timestamp === timestamp) return true;
    if (this._config.ring_timestamp != null) return false;
    try {
      return window.sessionStorage.getItem(key) === timestamp;
    } catch {
      return false;
    }
  }

  _rememberRing(timestamp) {
    const key = `videolink:last-url-ring:${this._ringEntity}`;
    this._handledRing = { entity: this._ringEntity, timestamp };
    if (this._config.ring_timestamp == null) {
      // A live press can reach the card before the automation navigates to it.
      // Remember both paths in this tab so a navigation or reload stays silent.
      try {
        window.sessionStorage.setItem(key, timestamp);
      } catch {
        // Storage may be disabled. Consume the parameter in this history entry.
        const params = new URLSearchParams(window.location?.search);
        if (params.has("ring_timestamp")) {
          const url = new URL(window.location.href);
          url.searchParams.delete("ring_timestamp");
          window.history.replaceState(window.history.state, "", url);
        }
      }
    }
  }

  async _playRing(fromUserGesture = false, timestamp) {
    if (timestamp && this._alreadyPlayed(timestamp)) return this._ringStatus("Already played in this tab");
    this._stopRing();
    let context;
    try {
      const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextConstructor) throw new Error("Ring sound is unavailable in this browser.");
      context = new AudioContextConstructor();
      this._ringContext = context;
      if (context.state === "suspended" && context.resume) {
        // Audio can be suspended briefly while a kiosk wakes. An autoplay
        // policy can also leave resume() pending until the next interaction.
        let timer;
        try {
          if (fromUserGesture) {
            await context.resume();
          } else {
            this._ringStatus("Waiting for browser audio");
            await Promise.race([
              context.resume(),
              new Promise(resolve => { timer = window.setTimeout(resolve, 1000); }),
            ]);
          }
        } finally {
          if (timer !== undefined) window.clearTimeout(timer);
        }
        // The card may have closed or another ring may have replaced this one.
        if (this._ringContext !== context) return;
        if (timestamp && (document.hidden || this._alreadyPlayed(timestamp))) {
          this._stopRing();
          return;
        }
      }
      // A suspended context would play a stale ring on a later user gesture.
      if (context.state !== "running") {
        throw new Error("Ring sound blocked. Allow audio autoplay in the kiosk browser.");
      }
      this._scheduleRing(context);
      if (timestamp) this._rememberRing(timestamp);
      if (!fromUserGesture) this._ringStatus("Melody started");
      this._ringNotice = "";
    } catch (error) {
      if (context && this._ringContext !== context) return;
      this._ringNotice = error?.message || "Ring sound could not be played.";
      if (!fromUserGesture) this._ringStatus(this._ringNotice);
      this._stopRing();
    }
    this._updateKioskNotice();
  }

  _scheduleRing(context) {
    // Four bars at 96 BPM. Each pair is a pitch in Hz and its length in beats.
    const beat = 60 / 96;
    const [C, D, E, G, A, B, highC] = [523.25, 587.33, 659.25, 783.99, 880, 987.77, 1046.50];
    const melody = [
      [C, 1], [E, 0.5], [G, 1.5], [E, 1],
      [D, 1], [G, 0.5], [A, 1.5], [G, 1],
      [E, 0.5], [G, 0.5], [highC, 1.5], [B, 0.5], [A, 1],
      [G, 1], [D, 1], [C, 2],
    ];
    const tone = (frequency, start, end, volume) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(volume, start + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, end - 0.01);
      gain.gain.linearRampToValueAtTime(0, end);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(end);
      return oscillator;
    };

    let start = context.currentTime;
    for (const [index, [frequency, beats]] of melody.entries()) {
      const end = start + beats * beat;
      const last = index === melody.length - 1;
      // Let the bell decay across notes, with a softer, short octave above it.
      const bell = tone(frequency, start, last ? end : end + 0.25, 0.16);
      tone(frequency * 2, start, start + 0.3, 0.035);
      if (last) bell.onended = () => {
        if (this._ringContext === context) this._stopRing();
      };
      start = end;
    }
  }

  _stopRing() {
    this._cancelOpeningRing?.();
    const context = this._ringContext;
    this._ringContext = undefined;
    if (context) context.close().catch(() => undefined);
  }

  _updateKioskNotice() {
    if (this._kioskNotice) this._kioskNotice.textContent = this._ringNotice;
    if (this._buttonErrorOutput) this._buttonErrorOutput.textContent = this._buttonError;
  }

  _unlockKioskAudio() {
    if (!this._kiosk) return;
    this._stopRing();
    if (!this._talkRequested && !this._micPending && !this._talking) {
      this._muted = false;
      this._audioBlocked = false;
      this._prepareNativeMixPlayback(true);
      this._attachRemoteStream();
      this._updateSoundButton();
    }
  }

  _proxyButtonAvailable() {
    const state = this._hass?.states?.[this._config?.button_entity];
    return Boolean(state && state.state !== "unavailable" && this._hass?.callService
      && this._hass.connection?.connected !== false);
  }

  _updateProxyButton() {
    if (!this._proxyButton) return;
    const entity = this._config.button_entity;
    const state = this._hass?.states?.[entity];
    const label = this._config.button_label || state?.attributes?.friendly_name || entity || "Configure button";
    this._proxyButton.textContent = this._buttonPending ? "Sending…" : label;
    this._proxyButton.disabled = this._buttonPending || !this._proxyButtonAvailable();
    this._proxyButton.title = !entity ? "Select a button entity in the card settings"
      : !this._proxyButtonAvailable() ? "Button entity unavailable" : label;
    this._proxyButton.setAttribute("aria-busy", String(this._buttonPending));
  }

  _pressProxyButton = async () => {
    if (this._buttonPending || !this._proxyButtonAvailable()) return;
    this._unlockKioskAudio();
    const entity = this._config.button_entity;
    this._buttonPending = true;
    this._buttonError = "";
    this._updateProxyButton();
    this._updateKioskNotice();
    try {
      await this._hass.callService("button", "press", { entity_id: entity });
    } catch (error) {
      if (this._config.button_entity === entity) {
        this._buttonError = `Button action failed: ${error?.message || error}`;
      }
    } finally {
      this._buttonPending = false;
      this._updateProxyButton();
      this._updateKioskNotice();
    }
  };

  _updateKioskHeight = () => {
    if (!this._kiosk || !this.isConnected || !this.style || !this.getBoundingClientRect) return;
    const viewport = window.visualViewport;
    const height = viewport?.height ?? window.innerHeight;
    const top = this.getBoundingClientRect().top - (viewport?.offsetTop ?? 0);
    this.style.setProperty("--videolink-kiosk-height", `${Math.max(0, height - Math.max(0, top))}px`);
  };

  _render() {
    if (!this.shadowRoot || !this._config) return;
    const audioOnly = this._audioOnly;
    const diagnostics = this._config.debug ? `<details class="diagnostics" open><summary>Stream diagnostics</summary><pre></pre>
      ${this._kiosk ? '<button class="play-ring" type="button">Play ring</button>' : ""}
      <button class="copy-diagnostics" type="button">Copy diagnostics</button></details>` : "";
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        ha-card { overflow: hidden; background: var(--ha-card-background, var(--card-background-color)); }
        ha-card.kiosk { display: flex; flex-direction: column; box-sizing: border-box;
          min-height: var(--videolink-kiosk-height, calc(100dvh - var(--header-height, 56px))); }
        .kiosk > * { flex-shrink: 0; }
        .header { padding: 12px 16px; font-size: 16px; font-weight: 500; }
        .audio-only .header { padding-bottom: 0; }
        .stage { position: relative; background: #000; aspect-ratio: 16 / 9; }
        .stage.fit-full, .kiosk .stage { aspect-ratio: auto; }
        .stage.popup-enabled { cursor: pointer; }
        video { width: 100%; height: 100%; display: block; object-fit: ${this._config.video_fit}; background: #000; }
        .stage.fit-full video, .kiosk .stage video { height: auto; object-fit: contain; }
        audio { display: none; }
        .status { position: absolute; inset: auto 10px 10px; padding: 6px 9px; border-radius: 6px;
          color: white; background: rgba(0,0,0,.68); font-size: 12px; pointer-events: none; }
        .status:empty { display: none; }
        .audio-only .status { position: static; padding: 8px 16px 0; text-align: center;
          color: var(--secondary-text-color); background: none; }
        .security-warning { margin: 12px 12px 0; padding: 10px 12px; border-radius: 8px;
          color: var(--warning-color, #fbd150); background: color-mix(in srgb, var(--warning-color, #fbd150) 14%, transparent);
          font-size: 13px; line-height: 1.4; }
        .controls { display: flex; align-items: center; justify-content: center; gap: 12px; padding: 12px; }
        .kiosk .controls { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; padding: 16px;
          margin-top: auto; padding-bottom: max(16px, env(safe-area-inset-bottom, 0px)); }
        .kiosk .controls button { width: 100%; min-width: 0; min-height: 96px; height: auto;
          padding: 20px; font-size: 20px; overflow-wrap: anywhere; }
        .sound-status { position: absolute; top: 10px; right: 10px; z-index: 1;
          display: grid; place-items: center; width: 32px; height: 32px; border-radius: 50%;
          color: white; background: rgba(0,0,0,.68); }
        .sound-status svg { display: block; width: 22px; height: 22px; pointer-events: none; }
        .sound-status .sound-muted, .sound-status[data-muted="true"] .sound-waves { display: none; }
        .sound-status[data-muted="true"] .sound-muted { display: inline; }
        .stage-messages { position: absolute; inset: auto 0 0; z-index: 1; pointer-events: none; }
        .stage-messages .status { position: static; margin: 0 10px 10px; }
        .kiosk-notice { padding: 10px 12px; background: #b3261e; color: white;
          font-size: 13px; line-height: 1.4; overflow-wrap: anywhere; }
        .button-error { padding: 8px 16px 0; font-size: 13px; }
        .kiosk-notice:empty, .button-error:empty { display: none; }
        .button-error { color: var(--error-color, #db4437); }
        button { border: 0; border-radius: 999px; min-width: 44px; height: 44px; padding: 0 14px;
          background: var(--secondary-background-color); color: var(--primary-text-color); cursor: pointer;
          touch-action: none; user-select: none; font: inherit; }
        button:hover { filter: brightness(1.08); }
        button:focus-visible { outline: 2px solid var(--primary-color); outline-offset: 2px; }
        .talk { min-width: 132px; background: var(--primary-color); color: var(--text-primary-color, white); }
        .talk.loading::before { content: ""; display: inline-block; width: 14px; height: 14px; margin-right: 8px;
          border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; vertical-align: -2px;
          animation: spin .8s linear infinite; }
        .talk.active { background: var(--error-color, #db4437); transform: scale(.97); }
        .talk:disabled { opacity: .55; cursor: wait; }
        .proxy:disabled { opacity: .55; cursor: default; }
        @keyframes spin { to { transform: rotate(360deg); } }
        .diagnostics { margin: 0 12px 12px; padding: 8px 10px; border-radius: 8px;
          background: var(--secondary-background-color); color: var(--secondary-text-color); font-size: 12px; }
        .diagnostics summary { cursor: pointer; color: var(--primary-text-color); font-weight: 500; }
        .diagnostics pre { margin: 8px 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 11px/1.45 monospace;
          user-select: text; -webkit-user-select: text; cursor: text; }
        .copy-diagnostics, .play-ring { min-width: 0; height: 32px; padding: 0 12px; font-size: 12px; }
      </style>
      <ha-card class="${audioOnly ? "audio-only" : this._kiosk ? "kiosk" : ""}">
        ${this._titleVisible ? '<div class="header"></div>' : ""}
        ${audioOnly ? `<audio autoplay playsinline muted></audio>
        <div class="status">Connecting…</div>` : `<div class="stage ${this._config.enable_popup ? "popup-enabled" : ""} ${this._config.video_fit === "full" ? "fit-full" : ""}"
          ${this._config.enable_popup ? 'role="button" tabindex="0" aria-label="Open camera stream"' : ""}>
          <video autoplay playsinline muted></video>
          ${this._kiosk ? `<span class="sound-status" role="img" aria-live="polite">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"
              stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <path d="M11 5 6 9H3v6h3l5 4Z"/>
              <path class="sound-waves" d="M15 8a6 6 0 0 1 0 8M18 5a10 10 0 0 1 0 14"/>
              <path class="sound-muted" d="m3 3 18 18"/>
            </svg>
          </span>` : ""}
          ${this._kiosk ? `<div class="stage-messages">
            <div class="status">Connecting…</div>
            <div class="kiosk-notice" role="alert"></div>
          </div>` : '<div class="status">Connecting…</div>'}
        </div>`}
        ${this._kiosk ? '<div class="button-error" role="alert"></div>' : ""}
        ${window.isSecureContext || this._controlsHidden ? "" : '<div class="security-warning" role="alert">HTTPS is required for microphone access. Open Home Assistant through a secure HTTPS address to use push-to-talk.</div>'}
        ${this._kiosk ? diagnostics : ""}
        ${this._controlsHidden ? "" : `<div class="controls">
          ${this._kiosk ? "" : '<button class="sound" type="button" title="Enable camera audio" aria-label="Enable camera audio">🔇</button>'}
          <button class="talk" type="button" aria-label="Hold to talk" aria-keyshortcuts="Space Enter">Hold to talk</button>
          ${this._kiosk ? '<button class="proxy" type="button"></button>' : ""}
          ${!this._kiosk && this._config.talk_mode === "native" && this._config.debug ? '<button class="tone" type="button" title="Send a one-second test tone" aria-label="Send test tone">Test tone</button>' : ""}
        </div>`}
        ${this._kiosk ? "" : diagnostics}
      </ha-card>`;

    this._video = this.shadowRoot.querySelector("video, audio");
    this._video.muted = this._muted || this._nativeUsesMix;
    this._attachRemoteStream();
    this._status = this.shadowRoot.querySelector(".status");
    this._talkButton = this.shadowRoot.querySelector(".talk");
    this._soundButton = this.shadowRoot.querySelector(".sound");
    this._soundStatus = this.shadowRoot.querySelector(".sound-status");
    this._kioskNotice = this.shadowRoot.querySelector(".kiosk-notice");
    this._buttonErrorOutput = this.shadowRoot.querySelector(".button-error");
    this._proxyButton = this.shadowRoot.querySelector(".proxy");
    this._toneButton = this.shadowRoot.querySelector(".tone");
    this._diagnosticsOutput = this.shadowRoot.querySelector(".diagnostics pre");
    this._copyDiagnosticsButton = this.shadowRoot.querySelector(".copy-diagnostics");
    this.shadowRoot.querySelector(".play-ring")?.addEventListener("click", () => this._playRing(true));

    this._talkButton?.addEventListener("pointerdown", this._safeBeginTalk);
    this._talkButton?.addEventListener("pointerup", this._safeEndTalk);
    this._talkButton?.addEventListener("pointercancel", this._safeEndTalk);
    this._talkButton?.addEventListener("pointerleave", this._safeEndTalk);
    this._talkButton?.addEventListener("lostpointercapture", this._safeEndTalk);
    this._talkButton?.addEventListener("blur", this._safeEndTalk);
    this._talkButton?.addEventListener("keydown", this._talkKeyDown);
    this._talkButton?.addEventListener("keyup", this._talkKeyUp);
    this._soundButton?.addEventListener("click", this._toggleSound);
    this._proxyButton?.addEventListener("click", this._pressProxyButton);
    this._toneButton?.addEventListener("click", (event) => {
      this._runLifecycle("send test tone", () => this._sendTestTone(event));
    });
    this._copyDiagnosticsButton?.addEventListener("click", () => {
      this._runLifecycle("copy diagnostics", () => this._copyDiagnostics());
    });
    const stage = this.shadowRoot.querySelector(".stage");
    if (stage && this._config.enable_popup) {
      stage.addEventListener("click", this._openMoreInfo);
      stage.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") this._openMoreInfo(event);
      });
    }
    this._updateTitle();
    this._updateSoundButton();
    this._updateProxyButton();
    this._updateKioskNotice();
    this._updateTalkButton();
    this._updateDiagnosticsView();
    if (this._config.debug && this._peer) this._startDiagnostics();
    else if (!this._config.debug) this._stopDiagnostics();
    this._updateKioskHeight();
  }

  _attachRemoteStream() {
    if (!this._video || !this._remoteStream) return;
    const video = this._video;
    const stream = this._remoteStream;
    // Reassigning even the same stream resets video playback during PTT.
    if (video.srcObject !== stream) video.srcObject = stream;
    video.muted = this._muted || this._nativeUsesMix;
    video.play().catch((error) => {
      if (video !== this._video || stream !== this._remoteStream || error?.name === "AbortError") return;
      if (!this._muted) {
        this._muted = true;
        this._audioBlocked = error?.name === "NotAllowedError";
        video.muted = true;
        if (this._nativePlaybackGain) this._nativePlaybackGain.gain.value = 0;
        this._updateSoundButton();
        this._updateDiagnosticsView();
        if (!this._kiosk) this._setStatus("Tap the speaker button to enable audio");
        video.play().catch(() => undefined);
      }
    });
  }

  _updateNativeAudioRoute() {
    // Keep WebRTC audible until native mix frames have actually been scheduled.
    if (!this._nativeMixAvailable) this._nativeUsesMix = false;
    if (this._video) this._video.muted = this._muted || this._nativeUsesMix;
    this._updateDiagnosticsView();
  }

  _setNativeMixActive(active) {
    this._nativeUsesMix = active && this._nativeMixAvailable;
    if (this._nativePlaybackGain) {
      this._nativePlaybackGain.gain.value = this._nativeUsesMix && !this._muted ? 1 : 0;
    }
    this._updateNativeAudioRoute();
  }

  _noteNativeMixFallback(reason) {
    this._nativeMixFallbackReason = reason;
    if (reason && this._config?.debug && !this._nativeMixLoggedReasons.has(reason)) {
      this._nativeMixLoggedReasons.add(reason);
      console.warn(`[Videolink] Native mix fallback: ${reason}`);
    }
    this._updateDiagnosticsView();
  }

  _refreshNativeMixFallback() {
    if (this._nativeMixFallbackTimer !== undefined) window.clearTimeout(this._nativeMixFallbackTimer);
    this._nativeMixFallbackTimer = window.setTimeout(() => {
      this._nativeMixFallbackTimer = undefined;
      this._setNativeMixActive(false);
      this._noteNativeMixFallback("native mix frames stopped for 500 ms");
    }, 500);
  }

  _checkNativeMixHealth() {
    if (!this._nativeSessionReady || !this._nativeMixAvailable) return;
    const now = performance.now();
    if (this._nativeTalking && this._nativeMixTalkStartedAt !== undefined
      && now - this._nativeMixTalkStartedAt >= 2000
      && this._nativeMixFramesReceived === this._nativeMixTalkStartFrameCount) {
      this._noteNativeMixFallback("no native mix PCM frames received while talking for 2 seconds");
    } else if (this._nativeMixFramesReceived === 0 && this._nativeMixSubscribedAt !== undefined
      && now - this._nativeMixSubscribedAt >= 2000) {
      this._noteNativeMixFallback("no native mix PCM frames received within 2 seconds");
    } else {
      this._updateDiagnosticsView();
    }
  }

  _incomingAudioSource() {
    if (this._nativeUsesMix) return "Native mix (Baichuan)";
    if (this._remoteStream?.getAudioTracks().some((track) => track.readyState !== "ended")) {
      return "WebRTC camera track";
    }
    return "none (waiting for audio track)";
  }

  _updateTitle() {
    const header = this.shadowRoot?.querySelector(".header");
    if (!header || !this._config) return;
    const state = this._hass?.states?.[this._config.entity];
    header.textContent = this._config.title == null
      ? state?.attributes?.friendly_name || this._config.entity
      : this._config.title;
  }

  _setStatus(message) {
    if (this._status) this._status.textContent = message || "";
  }

  _openMoreInfo = (event) => {
    event.preventDefault();
    if (!this._config.enable_popup) return;
    this.dispatchEvent(new CustomEvent("hass-more-info", {
      bubbles: true,
      composed: true,
      detail: { entityId: this._config.entity },
    }));
  };

  async _restart() {
    await this._cleanup();
    await this._start();
  }

  _runLifecycle(operation, callback) {
    return Promise.resolve()
      .then(callback)
      .catch((error) => {
        const message = error?.message || String(error);
        this._diagnostics = { ...this._diagnostics, lifecycleError: `${operation}: ${message}` };
        this._traceTalk(`Lifecycle failed (${operation}): ${message}`);
        console.error(`[Videolink] ${operation} failed`, error);
        this._updateDiagnosticsView();
        if (this._config?.debug) this._setStatus(`${operation} failed: ${message}`);
      });
  }

  _isCurrentConnection(generation) {
    return generation === this._connectionGeneration && this.isConnected && !document.hidden
      && this._hass?.connection?.connected !== false;
  }

  _scheduleReconnect(immediate = false) {
    if (this._reconnectTimer !== undefined || !this.isConnected || document.hidden
      || this._hass?.connection?.connected === false) return;
    const delay = immediate ? 0 : Math.min(30000, 1000 * (2 ** this._reconnectAttempt));
    this._reconnectAttempt += 1;
    this._reconnectTimer = window.setTimeout(() => {
      this._reconnectTimer = undefined;
      this._runLifecycle("reconnect stream", () => this._restart());
    }, delay);
  }

  async _start() {
    await this._haCleanup;
    if (this._startingGeneration !== undefined || this._peer || !this.isConnected
      || !this._hass || !this._config || document.hidden || this._hass.connection?.connected === false) return;
    const generation = ++this._connectionGeneration;
    this._startingGeneration = generation;
    this._streamReady = false;
    this._diagnostics = { startedAt: performance.now(), phase: "connecting" };
    this._diagnosticStatsSample = undefined;
    this._updateTalkButton();
    this._updateDiagnosticsView();
    this._setStatus("Connecting…");
    try {
      if (!window.RTCPeerConnection) throw new Error("This browser does not support WebRTC");
      const clientConfig = await this._hass.callWS({
        type: "camera/webrtc/get_client_config",
        entity_id: this._config.entity,
      });
      if (!this._isCurrentConnection(generation)) return;
      const peer = new RTCPeerConnection(clientConfig.configuration);
      this._peer = peer;
      this._startDiagnostics();
      if (clientConfig.dataChannel) peer.createDataChannel(clientConfig.dataChannel);

      if (this._config.talk_mode !== "native") this._createKeepaliveAudio();

      this._remoteStream = new MediaStream();
      peer.ontrack = (event) => {
        if (!this._isCurrentConnection(generation) || this._peer !== peer) return;
        this._remoteStream.addTrack(event.track);
        if (event.track.kind === "audio") this._updateNativeAudioRoute();
        this._attachRemoteStream();
      };
      peer.onicecandidate = (event) => {
        this._handleLocalCandidate(event.candidate, generation).catch((error) => {
          if (this._isCurrentConnection(generation)) this._setStatus(`ICE failed: ${error?.message || error}`);
        });
      };
      peer.onconnectionstatechange = () => {
        if (!this._isCurrentConnection(generation) || this._peer !== peer) return;
        if (peer.connectionState === "connected") {
          if (this._reconnectTimer !== undefined) window.clearTimeout(this._reconnectTimer);
          this._reconnectTimer = undefined;
          this._reconnectAttempt = 0;
          this._streamReady = true;
          this._diagnostics.phase = "connected";
          this._diagnostics.connectMs = performance.now() - this._diagnostics.startedAt;
          this._setStatus("");
          this._updateTalkButton();
          if (this._config.talk_mode === "native" && !this._controlsHidden) {
            if (!this._nativeSessionLost) this._ensureNativeTalkSession().catch((error) => {
              if (!this._isCurrentConnection(generation)) return;
              this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
              console.error("[Videolink] Native talk unavailable", error);
              this._setStatus("Native talk is unavailable. Try again.");
            });
          }
        }
        if (["failed", "disconnected"].includes(peer.connectionState)) {
          this._streamReady = false;
          this._diagnostics.phase = peer.connectionState;
          this._setStatus(`WebRTC ${peer.connectionState}`);
          this._updateTalkButton();
          this._scheduleReconnect(peer.connectionState === "failed");
        }
      };

      const nativeTalk = this._config.talk_mode === "native";
      const audioTransceiver = peer.addTransceiver("audio", {
        direction: nativeTalk ? "recvonly" : "sendrecv",
      });
      this._preferLowLatencyAudio(audioTransceiver);
      this._setAudioPlayoutDelay(audioTransceiver);
      this._audioSender = audioTransceiver.sender;
      if (!nativeTalk && this._keepaliveTrack) await this._audioSender.replaceTrack(this._keepaliveTrack);
      if (!this._audioOnly) peer.addTransceiver("video", { direction: "recvonly" });
      const offer = await peer.createOffer({
        offerToReceiveAudio: true,
        offerToReceiveVideo: !this._audioOnly,
      });
      await peer.setLocalDescription(this._setLowLatencyAudioPacketization(offer));
      this._diagnostics.localAudioDirection = this._audioSdpDirection(peer.localDescription?.sdp);
      if (!this._isCurrentConnection(generation) || this._peer !== peer) {
        peer.close();
        return;
      }

      this._unsubscribe = this._subscribeMessage(
        (event) => this._handleSignal(event, generation).catch((error) => {
          if (this._isCurrentConnection(generation)) {
            this._setStatus(`WebRTC signaling failed: ${error?.message || error}`);
            this._scheduleReconnect();
          }
        }),
        {
          type: "camera/webrtc/offer",
          entity_id: this._config.entity,
          offer: peer.localDescription?.sdp || offer.sdp,
        },
      );
      // Rejection before the subscription is acknowledged produces no signal event.
      await this._unsubscribe;
    } catch (error) {
      if (generation === this._connectionGeneration) {
        this._setStatus(error?.message || String(error));
        await this._cleanup(false);
        this._scheduleReconnect();
      }
    } finally {
      if (this._startingGeneration === generation) this._startingGeneration = undefined;
    }
  }

  _createKeepaliveAudio() {
    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor || this._keepaliveTrack) return;
    try {
      const context = new AudioContextConstructor({ latencyHint: "interactive" });
      const source = context.createConstantSource();
      const keepaliveGain = context.createGain();
      const microphoneGain = context.createGain();
      const destination = context.createMediaStreamDestination();
      keepaliveGain.gain.value = 0;
      microphoneGain.gain.value = 0;
      source.connect(keepaliveGain).connect(destination);
      microphoneGain.connect(destination);
      source.start();
      this._keepaliveContext = context;
      this._keepaliveSource = source;
      this._keepaliveGain = keepaliveGain;
      this._microphoneGain = microphoneGain;
      this._keepaliveTrack = destination.stream.getAudioTracks()[0];
    } catch {
      // Browsers without an AudioContext keep the previous behavior.
      this._keepaliveContext = undefined;
      this._keepaliveSource = undefined;
      this._keepaliveGain = undefined;
      this._microphoneGain = undefined;
      this._keepaliveTrack = undefined;
    }
  }

  async _closeKeepaliveAudio() {
    this._keepaliveTrack?.stop();
    this._keepaliveTrack = undefined;
    try {
      this._keepaliveSource?.stop();
    } catch {
      // The source may already have stopped during connection cleanup.
    }
    this._keepaliveSource = undefined;
    this._keepaliveGain = undefined;
    this._microphoneGain = undefined;
    await this._keepaliveContext?.close().catch(() => undefined);
    this._keepaliveContext = undefined;
  }

  _preferLowLatencyAudio(transceiver) {
    const getCapabilities = globalThis.RTCRtpReceiver?.getCapabilities;
    if (!getCapabilities || !transceiver.setCodecPreferences) return;
    const codecs = getCapabilities("audio")?.codecs;
    if (!codecs?.length) return;
    const lowLatency = codecs.filter((codec) => /audio\/(PCMU|PCMA)$/i.test(codec.mimeType));
    if (!lowLatency.length) return;
    const remaining = codecs.filter((codec) => !lowLatency.includes(codec));
    try {
      // Prefer G.711 for the camera backchannel. It avoids an Opus↔G.711
      // transcode when the ONVIF speaker advertises PCMU/PCMA, while retaining
      // the other browser codecs as fallbacks.
      transceiver.setCodecPreferences([...lowLatency, ...remaining]);
    } catch {
      // Older browsers may expose capabilities but reject this preference list.
    }
  }

  _setLowLatencyAudioPacketization(offer) {
    if (!offer?.sdp) return offer;
    // SDP ends in CRLF. Insert attributes before that terminator, especially
    // when audio is the final (or only) media section.
    const lines = offer.sdp.trimEnd().split(/\r?\n/);
    const audioIndex = lines.findIndex((line) => line.startsWith("m=audio "));
    if (audioIndex < 0) return offer;
    const nextMediaIndex = lines.findIndex(
      (line, index) => index > audioIndex && line.startsWith("m="),
    );
    const audioEnd = nextMediaIndex < 0 ? lines.length : nextMediaIndex;
    const audioLines = lines.slice(audioIndex, audioEnd);
    const ptimeOffset = audioLines.findIndex((line) => line.startsWith("a=ptime:"));
    if (ptimeOffset >= 0) lines[audioIndex + ptimeOffset] = "a=ptime:20";
    else lines.splice(audioEnd, 0, "a=ptime:20");
    const updatedNextMediaIndex = lines.findIndex(
      (line, index) => index > audioIndex && line.startsWith("m="),
    );
    const updatedAudioEnd = updatedNextMediaIndex < 0 ? lines.length : updatedNextMediaIndex;
    const updatedAudioLines = lines.slice(audioIndex, updatedAudioEnd);
    if (!updatedAudioLines.some((line) => line.startsWith("a=maxptime:"))) {
      lines.splice(updatedAudioEnd, 0, "a=maxptime:20");
    }
    return { ...offer, sdp: `${lines.join("\r\n")}\r\n` };
  }

  _setAudioPlayoutDelay(transceiver) {
    // Keep the browser receiver from growing an unbounded buffer when packet
    // timing varies. Browsers without this optional hint ignore it.
    if (!("playoutDelayHint" in transceiver.receiver)) return;
    try {
      transceiver.receiver.playoutDelayHint = 0.2;
    } catch {
      // Older browsers may expose the property as read-only.
    }
  }

  async _handleSignal(event, generation) {
    if (!this._isCurrentConnection(generation) || !this._peer) return;
    if (event.type === "session") {
      this._sessionId = event.session_id;
      for (const candidate of this._pendingCandidates.splice(0)) {
        await this._sendCandidate(candidate, generation);
      }
    } else if (event.type === "answer") {
      await this._peer.setRemoteDescription({ type: "answer", sdp: event.answer });
      this._diagnostics.remoteAudioDirection = this._audioSdpDirection(event.answer);
      for (const candidate of this._pendingRemoteCandidates.splice(0)) {
        await this._peer.addIceCandidate(candidate);
      }
    } else if (event.type === "candidate") {
      const candidate = { ...event.candidate };
      if (candidate.sdpMid == null && candidate.sdpMLineIndex == null) candidate.sdpMid = "0";
      if (this._peer.remoteDescription) await this._peer.addIceCandidate(candidate);
      else this._pendingRemoteCandidates.push(candidate);
    } else if (event.type === "error") {
      this._setStatus(`WebRTC failed: ${event.message}`);
      await this._cleanup(false);
      this._scheduleReconnect();
    }
  }

  _audioSdpDirection(sdp) {
    if (!sdp) return undefined;
    const lines = sdp.split(/\r?\n/);
    let inAudio = false;
    for (const line of lines) {
      if (line.startsWith("m=")) inAudio = line.startsWith("m=audio ");
      else if (inAudio && /^a=(sendrecv|sendonly|recvonly|inactive)$/.test(line)) return line.slice(2);
    }
    return undefined;
  }

  async _handleLocalCandidate(candidate, generation) {
    if (!candidate?.candidate || !this._isCurrentConnection(generation)) return;
    if (!this._sessionId) {
      this._pendingCandidates.push(candidate.toJSON());
      return;
    }
    await this._sendCandidate(candidate.toJSON(), generation);
  }

  _sendCandidate(candidate, generation) {
    if (!this._isCurrentConnection(generation) || !this._sessionId) return Promise.resolve();
    return this._hass.callWS({
      type: "camera/webrtc/candidate",
      entity_id: this._config.entity,
      session_id: this._sessionId,
      candidate,
    });
  }

  _beginTalk = async (event) => {
    event.preventDefault();
    this._traceTalk(`Talk start requested (${event.type || "unknown gesture"})`);
    if (!window.isSecureContext) {
      this._traceTalk("Talk start blocked: insecure context (HTTPS required)");
      this._setStatus("HTTPS is required for microphone access");
      return;
    }
    if (this._talking || this._toneTesting || this._micPending || !this._streamReady || !this._audioSender) {
      this._traceTalk(`Talk start blocked: talking=${this._talking}, tone=${this._toneTesting}, micPending=${this._micPending}, streamReady=${this._streamReady}, audioSender=${!!this._audioSender}`);
      return;
    }
    this._unlockKioskAudio();
    const generation = ++this._micGeneration;
    const current = () => generation === this._micGeneration;
    this._talkRequested = true;
    this._micPending = true;
    this._diagnostics.micRequestedAt = performance.now();
    this._diagnostics.micPermissionMs = undefined;
    this._diagnostics.trackAttachMs = undefined;
    this._diagnostics.firstOutboundPacketMs = undefined;
    if (event.pointerId != null) this._talkButton.setPointerCapture?.(event.pointerId);
    this._mutedBeforeTalk = this._muted;
    // The native mix is played by AudioContext and can be picked up by the
    // browser microphone. Honor the same half-duplex safeguard in both modes.
    this._muted = !!this._config.mute_while_talking;
    if (this._video) this._video.muted = this._muted || this._nativeUsesMix;
    if (this._nativePlaybackGain) {
      this._nativePlaybackGain.gain.value = this._nativeUsesMix && !this._muted ? 1 : 0;
    }
    if (this._config.talk_mode === "native") this._prepareNativeMixPlayback(true);
    this._updateSoundButton();
    this._updateTalkButton();
    try {
      this._traceTalk("Requesting microphone permission/capture");
      const stream = await this._getMicrophoneStream();
      if (!current()) {
        this._traceTalk("Talk cancelled before microphone permission resolved; stopping late tracks");
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      this._micStream = stream;
      this._traceTalk("Microphone stream received");
      this._diagnostics.micPermissionMs = performance.now() - this._diagnostics.micRequestedAt;
      const track = stream.getAudioTracks()[0];
      if (!track) throw new Error("Browser did not provide a microphone audio track");
      const sender = this._audioSender;
      if (!sender) throw new Error("WebRTC audio sender is unavailable");
      await this._keepaliveContext?.resume().catch(() => undefined);
      if (!current()) return;
      if (this._config.talk_mode !== "native" && this._keepaliveTrack) {
        await sender.replaceTrack(this._keepaliveTrack);
        if (!current()) return;
      }
      const packets = await this._getOutboundAudioPackets();
      if (!current()) return;
      this._outboundPacketsAtAttach = packets;
      if (track.readyState === "ended") {
        await this._stopMicrophone();
        return;
      }
      if (this._config.talk_mode === "native") {
        this._traceTalk("Waiting for native talk session");
        await this._ensureNativeTalkSession();
        if (!current()) return;
        if (!this._nativeSessionReady) {
          await this._stopMicrophone();
          return;
        }
        await this._startNativeTalkCapture(stream);
      } else if (this._keepaliveContext && this._microphoneGain && this._keepaliveTrack) {
        this._microphoneSource = this._keepaliveContext.createMediaStreamSource(stream);
        this._microphoneSource.connect(this._microphoneGain);
        this._microphoneGain.gain.setValueAtTime(1, this._keepaliveContext.currentTime);
      } else {
        this._traceTalk("Attaching microphone track to WebRTC sender");
        await sender.replaceTrack(track);
      }
      if (!current()) return;
      if (sender !== this._audioSender) {
        await this._stopMicrophone();
        return;
      }
      this._diagnostics.trackAttachedAt = performance.now();
      this._diagnostics.trackAttachMs = this._diagnostics.trackAttachedAt - this._diagnostics.micRequestedAt;
      this._talking = true;
      this._micPending = false;
      this._traceTalk(`Microphone active (${this._config.talk_mode})`);
      if (this._soundButton) this._soundButton.disabled = true;
      this._updateTalkButton();
      this._updateSoundButton();
      this._updateDiagnosticsView();
    } catch (error) {
      if (!current()) return;
      this._traceTalk(`Microphone start failed: ${error?.name || "Error"}: ${error?.message || error}`);
      this._setStatus(`Microphone unavailable: ${error?.message || error}`);
      this._diagnostics.microphoneError = error?.message || String(error);
      await this._stopMicrophone();
    } finally {
      if (current()) {
        this._micPending = false;
        this._updateTalkButton();
        this._updateDiagnosticsView();
      }
    }
  };

  _endTalk = async (event) => {
    event?.preventDefault();
    this._talkRequested = false;
    await this._stopMicrophone();
  };

  async _getMicrophoneStream() {
    const audio = {
      // Native mix playback is local AudioContext output, not a WebRTC remote
      // track. Boolean true lets the browser also cancel local speaker audio.
      echoCancellation: this._config.talk_mode === "native" ? true : "remote-only",
      noiseSuppression: true,
      autoGainControl: true,
    };
    try {
      return await navigator.mediaDevices.getUserMedia({ audio, video: false });
    } catch (error) {
      // Older browsers only accept boolean echoCancellation values. Retry
      // compatibility failures without prompting again for permission errors.
      if (!["OverconstrainedError", "NotSupportedError", "TypeError"].includes(error?.name)) {
        throw error;
      }
      return navigator.mediaDevices.getUserMedia({
        audio: { ...audio, echoCancellation: true },
        video: false,
      });
    }
  }

  _safeBeginTalk = (event) => {
    this._runLifecycle("start talk", () => this._beginTalk(event));
  };

  _safeEndTalk = (event) => {
    this._runLifecycle("stop talk", () => this._endTalk(event));
  };

  _sendTestTone = async (event) => {
    event?.preventDefault();
    if (
      this._config.talk_mode !== "native" || this._toneTesting || this._talking
      || !this._streamReady || !this._hass
    ) return;
    this._toneTesting = true;
    this._updateToneButton();
    this._setStatus("Sending test tone…");
    try {
      await this._ensureNativeTalkSession();
      const session = this._nativeSession;
      if (!this._nativeSessionReady || session?.cancelled) throw new Error("Native session is not ready");
      await session.hass.callWS({
        type: "videolink_doorbell/native_talk",
        action: "tone",
        entity_id: session.entity,
        token: session.token,
      });
      this._setStatus("Test tone sent");
    } catch (error) {
      this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
      console.error("[Videolink] Test tone failed", error);
      this._setStatus("Test tone failed. Try again.");
    } finally {
      this._toneTesting = false;
      this._updateToneButton();
    }
  };

  _talkKeyDown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (!event.repeat) this._safeBeginTalk(event);
    }
  };

  _talkKeyUp = (event) => {
    if (event.key === "Enter") this._safeEndTalk(event);
  };

  _traceTalk(message) {
    if (!this._config?.debug) return;
    this._talkTrace.push(`${new Date().toISOString().slice(11, 23)}Z ${message}`);
    if (this._talkTrace.length > 40) this._talkTrace.shift();
    this._updateDiagnosticsView();
  }

  _talkTargetLabel(node) {
    // Record control types only, without field contents, IDs or typed text.
    const tag = node?.localName || node?.nodeName || "unknown";
    const role = node?.getAttribute?.("role");
    return `${tag}${role ? `[role=${role}]` : ""}`;
  }

  _traceSpaceCapture = (event) => {
    if (!this._config?.debug || event.repeat || (event.code !== "Space" && event.key !== " ")) return;
    const path = event.composedPath().filter((node) => node.localName || node.nodeName);
    this._traceTalk(`Space keydown captured: target=${path.slice(0, 8).map((node) => this._talkTargetLabel(node)).join(" > ") || "unknown"}, defaultPrevented=${event.defaultPrevented}`);
  };

  _spaceKeyDown = (event) => {
    if (event.code !== "Space" && event.key !== " ") return;
    if (this._spaceHeld) {
      if (!event.repeat) this._traceTalk("Space keydown ignored: shortcut already held; waiting for keyup");
      event.preventDefault();
      return;
    }
    let reason;
    if (event.defaultPrevented) reason = "event already prevented (another card/control may have handled it)";
    else if (event.repeat) reason = "repeated keydown without a fresh press";
    else if (event.isComposing) reason = "text composition active";
    else if (event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) reason = "modifier key held";
    else if (document.hidden) reason = "page hidden";
    else if (!document.hasFocus()) reason = "document does not have focus";
    else if (!this.isConnected) reason = "card disconnected";
    else if (this._controlsHidden) reason = "talk controls hidden (video-only card)";
    else if (!this._talkButton) reason = "talk button missing";
    else if (this._talkButton.disabled) reason = `talk button disabled (${this._talkButton.title || "unavailable"})`;
    else if (!this._talkButton.getClientRects().length) reason = "talk button not visible";
    else if (this._talking || this._talkRequested || this._micPending || this._toneTesting) reason = "talk or test tone already active/pending";
    if (reason) {
      if (!event.repeat) this._traceTalk(`Space keydown ignored: ${reason}`);
      return;
    }

    const path = event.composedPath();
    // Respect controls throughout HA's shadow DOM and target a focused card
    // before falling back to the first available card on the page.
    if (path.some((node) => node instanceof VideolinkDoorbellCard && node !== this)) {
      this._traceTalk("Space keydown ignored: another Videolink card has focus");
      return;
    }
    const control = path.find((node) => node !== this._talkButton && (node.isContentEditable
      || node.matches?.('input, textarea, select, button, a[href], summary, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="combobox"], [role="button"], [role="slider"], [role="checkbox"], [role="switch"]')));
    if (control) {
      this._traceTalk(`Space keydown ignored: focus inside control ${this._talkTargetLabel(control)}`);
      return;
    }

    // Claim the gesture synchronously to prevent scrolling and keep another
    // card from opening its microphone for the same key press.
    event.preventDefault();
    this._spaceHeld = true;
    this._traceTalk("Space keydown accepted; starting talk");
    this._safeBeginTalk(event);
  };

  _spaceKeyUp = (event) => {
    if (event.code !== "Space" && event.key !== " ") return;
    this._traceTalk(`Space keyup: ${this._spaceHeld ? "stopping talk" : "no held shortcut"}`);
    if (this._spaceHeld) {
      event.preventDefault();
      this._spaceHeld = false;
      this._safeEndTalk(event);
    }
  };

  async _stopMicrophone() {
    this._micGeneration += 1;
    const wasActive = this._talkRequested || this._spaceHeld || this._talking || this._micPending || !!this._micStream;
    if (wasActive) this._traceTalk("Stopping microphone and releasing talk shortcut");
    // Native and kiosk talk resume listening after a successful PTT. If capture was
    // cancelled or failed, restore the user's previous sound state instead.
    const restoreMuted = (this._config?.talk_mode === "native" || this._kiosk) && this._talking
      ? false
      : this._mutedBeforeTalk;
    this._talkRequested = false;
    this._spaceHeld = false;
    if (this._microphoneGain && this._keepaliveContext) {
      this._microphoneGain.gain.setValueAtTime(0, this._keepaliveContext.currentTime);
    }
    this._microphoneSource?.disconnect();
    this._microphoneSource = undefined;
    this._micStream?.getTracks().forEach((track) => track.stop());
    this._talking = false;
    if (wasActive) this._traceTalk("Microphone tracks stopped");
    const sender = this._audioSender;
    this._micPending = false;
    this._mutedBeforeTalk = undefined;
    if (restoreMuted !== undefined) {
      this._muted = restoreMuted;
      if (this._video) this._video.muted = restoreMuted || this._nativeUsesMix;
      if (this._nativePlaybackGain) {
        this._nativePlaybackGain.gain.value = this._nativeUsesMix && !restoreMuted ? 1 : 0;
      }
      if (this._kiosk && !restoreMuted) this._attachRemoteStream();
    }
    if (this._soundButton) this._soundButton.disabled = false;
    this._updateSoundButton();
    this._updateTalkButton();
    this._updateDiagnosticsView();
    this._micStream = undefined;
    if (this._nativeTalking || this._nativeContext) {
      await this._stopNativeTalkCapture();
    } else if (sender && this._config?.talk_mode !== "native") {
      // Stop sending the RTSP backchannel when PTT ends. The WebRTC session
      // remains available, but no silent RTP keepalive is sent to the camera.
      await sender.replaceTrack(null).catch(() => undefined);
    }
  }

  async _startNativeTalkCapture(stream) {
    const targetSampleRate = this._nativeSampleRate;
    const frameSamples = this._nativeFrameSamples;
    const context = new AudioContext({ sampleRate: targetSampleRate });
    this._nativeContext = context;
    await context.resume();
    if (context !== this._nativeContext) return;
    const source = context.createMediaStreamSource(stream);
    const gain = context.createGain();
    gain.gain.value = 0;
    this._nativeSource = source;
    this._nativeGain = gain;
    this._nativePendingSends.clear();
    this._nativeFrameCount = 0;
    this._nativeLastCaptureAt = undefined;
    this._diagnostics.nativeFrames = 0;
    this._diagnostics.nativeQueueDepth = 0;
    this._diagnostics.nativeQueueOverflow = false;
    this._diagnostics.nativeBrowserDroppedFrames = 0;
    this._diagnostics.nativeQueueWaitMs = undefined;
    this._diagnostics.nativeCallbackIntervalMs = undefined;
    this._diagnostics.nativeWsAckMs = undefined;
    this._diagnostics.nativeCaptureToWsAckMs = undefined;
    this._diagnostics.nativePttToFirstFrameMs = undefined;
    this._nativeTalking = true;
    this._nativeMixTalkStartedAt = performance.now();
    this._nativeMixTalkStartFrameCount = this._nativeMixFramesReceived;
    const workletCode = `
      class VideolinkCaptureProcessor extends AudioWorkletProcessor {
        constructor() {
          super();
          this.buffer = [];
          this.position = 0;
          this.ratio = sampleRate / ${JSON.stringify(targetSampleRate)};
        }
        process(inputs) {
          const input = inputs[0] && inputs[0][0];
          if (!input) return true;
          for (const sample of input) this.buffer.push(sample);
          while (this.position + 1 < this.buffer.length) {
            const available = this.buffer.length - this.position - 1;
            if (available < ${JSON.stringify(frameSamples)} * this.ratio) break;
            const pcm = new Int16Array(${JSON.stringify(frameSamples)});
            for (let index = 0; index < pcm.length; index++) {
              const position = this.position + index * this.ratio;
              const left = Math.floor(position);
              const fraction = position - left;
              const sample = this.buffer[left] * (1 - fraction) + this.buffer[left + 1] * fraction;
              pcm[index] = Math.max(-32768, Math.min(32767, Math.round(sample * 32767)));
            }
            this.position += ${JSON.stringify(frameSamples)} * this.ratio;
            const consumed = Math.floor(this.position);
            if (consumed > 0) {
              this.buffer.splice(0, consumed);
              this.position -= consumed;
            }
            this.port.postMessage(pcm.buffer, [pcm.buffer]);
          }
          return true;
        }
      }
      registerProcessor("videolink-native-capture", VideolinkCaptureProcessor);
    `;
    const workletUrl = URL.createObjectURL(new Blob([workletCode], { type: "application/javascript" }));
    this._nativeWorkletUrl = workletUrl;
    if (!context.audioWorklet || typeof AudioWorkletNode === "undefined") {
      throw new Error("AudioWorklet is unavailable");
    }
    await context.audioWorklet.addModule(workletUrl);
    if (context !== this._nativeContext) return;
    const processor = new AudioWorkletNode(context, "videolink-native-capture", {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      channelCount: 1,
    });
    this._nativeProcessor = processor;
    processor.port.onmessage = (event) => this._handleNativePcm(event.data);
    source.connect(processor);
    processor.connect(gain);
    gain.connect(context.destination);
  }

  _handleNativePcm(data) {
    if (!this._nativeTalking || !(data instanceof ArrayBuffer)) return;
    const capturedAt = performance.now();
    this._nativeFrameCount += 1;
    if (this._nativeFrameCount === 1 && this._diagnostics.micRequestedAt !== undefined) {
      this._diagnostics.nativePttToFirstFrameMs = capturedAt - this._diagnostics.micRequestedAt;
    }
    this._diagnostics.nativeFrames = this._nativeFrameCount;
    if (this._nativeLastCaptureAt !== undefined) {
      this._diagnostics.nativeCallbackIntervalMs = capturedAt - this._nativeLastCaptureAt;
    }
    this._nativeLastCaptureAt = capturedAt;
    if (this._nativePendingSends.size >= this._nativeQueueLimit) {
      // Discard this live frame rather than queue seconds of stale speech.
      this._diagnostics.nativeQueueOverflow = true;
      this._diagnostics.nativeBrowserDroppedFrames += 1;
      return;
    }
    const bytes = new Uint8Array(data);
    let binary = "";
    for (let index = 0; index < bytes.length; index += 0x8000) {
      binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
    }
    const encoded = btoa(binary);
    const sentAt = performance.now();
    this._diagnostics.nativeCaptureToDispatchMs = sentAt - capturedAt;
    this._diagnostics.nativeQueueWaitMs = 0;
    const session = this._nativeSession;
    const captureGeneration = this._micGeneration;
    const request = (session?.hass || this._hass).callWS({
      type: "videolink_doorbell/native_talk",
      action: "audio",
      entity_id: session?.entity || this._config.entity,
      token: session?.token || this._nativeToken,
      pcm: encoded,
    }).then((result) => {
      if (session !== this._nativeSession || captureGeneration !== this._micGeneration) return;
      this._diagnostics.nativeWsAckMs = performance.now() - sentAt;
      this._diagnostics.nativeCaptureToWsAckMs = performance.now() - capturedAt;
      this._diagnostics.nativeHaReceiveToEnqueueMs = result?.ha_receive_to_enqueue_ms;
    }).catch((error) => {
      if (session !== this._nativeSession || captureGeneration !== this._micGeneration) return;
      this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
      if (session === this._nativeSession && (error?.code === "session_lost" || /no longer active|not active|another card/i.test(this._formatNativeTalkError(error)))) {
        this._nativeSessionReady = false;
        this._nativeSessionLost = true;
        this._nativeToken = undefined;
        this._setStatus("Camera is in use. Press talk to reconnect.");
        void this._stopMicrophone();
      }
    });
    this._nativePendingSends.add(request);
    this._diagnostics.nativeQueueDepth = this._nativePendingSends.size;
    request.then(
      () => {
        this._nativePendingSends.delete(request);
        this._diagnostics.nativeQueueDepth = this._nativePendingSends.size;
      },
      () => {
        this._nativePendingSends.delete(request);
        this._diagnostics.nativeQueueDepth = this._nativePendingSends.size;
      },
    );
  }

  async _ensureNativeTalkSession() {
    if (this._config?.talk_mode !== "native" || this._controlsHidden || !this._hass
      || this._hass.connection?.connected === false) return;
    if (this._nativeSessionLost && !this._nativeSessionStarting) await this._stopNativeTalkSession();
    if (this._nativeSessionReady) return;
    if (this._nativeSessionStarting) return this._nativeSessionStarting;
    const hass = this._hass;
    const session = { hass, entity: this._config.entity, token: undefined, cancelled: false };
    this._nativeSession = session;
    this._nativeSessionHass = hass;
    this._nativeSessionStarting = (async () => {
      const config = await hass.callWS({
        type: "videolink_doorbell/native_talk",
        action: "start",
        entity_id: session.entity,
        claim: true,
      });
      session.token = config.token;
      const release = () => hass.callWS({
        type: "videolink_doorbell/native_talk", action: "stop",
        entity_id: session.entity, token: session.token,
      }).catch(() => undefined);
      if (session.cancelled || this._nativeSession !== session || this._config.entity !== session.entity) {
        await release();
        return;
      }
      this._nativeToken = config.token;
      this._nativeDiagnosticsLastPollAt = undefined;
      this._nativeSampleRate = Number(config?.sample_rate) || 16000;
      this._nativeFrameSamples = Number(config?.samples_per_frame) || 1024;
      this._nativeMixFramesReceived = 0;
      this._nativeMixFramesScheduled = 0;
      this._nativeMixLastFrameAt = undefined;
      this._nativeMixTalkStartedAt = undefined;
      this._nativeMixFallbackReason = undefined;
      this._nativeMixLoggedReasons.clear();
      this._nativeMixAvailable = config.audio_stream_mode === "mixAudioStream";
      this._setNativeMixActive(false);
      if (!this._nativeMixAvailable) {
        this._noteNativeMixFallback("camera did not advertise mixAudioStream");
      }
      try {
        const sessionToken = this._nativeToken;
        const unsubscribe = await this._subscribeMessage(
          (message) => {
            if (this._nativeToken === sessionToken) this._playNativeMix(message);
          },
          {
            type: "videolink_doorbell/native_talk",
            action: "subscribe",
            entity_id: session.entity,
            token: session.token,
          },
          hass.connection,
        );
        if (session.cancelled || this._nativeSession !== session || this._config.entity !== session.entity) {
          await this._settleNativeRemote(Promise.resolve(unsubscribe()));
          await this._settleNativeRemote(release());
          return;
        }
        this._nativeMixUnsubscribe = unsubscribe;
        if (this._nativeMixAvailable) {
          this._nativeMixSubscribedAt = performance.now();
          this._nativeMixWatchdog = window.setInterval(() => this._checkNativeMixHealth(), 1000);
        }
      } catch (error) {
        if (hass.connection?.connected !== false) await this._settleNativeRemote(release());
        if (this._nativeSession === session) {
          this._nativeToken = undefined;
          this._nativeMixAvailable = false;
          this._nativeUsesMix = false;
          if (this._video) this._video.muted = this._muted;
        }
        throw error;
      }
      this._nativeSessionLost = false;
      this._nativeSessionReady = true;
    })();
    const startup = this._nativeSessionStarting;
    try {
      await startup;
    } finally {
      if (this._nativeSessionStarting === startup) this._nativeSessionStarting = undefined;
    }
  }

  async _stopNativeTalkCapture() {
    const context = this._nativeContext;
    this._nativeTalking = false;
    this._nativeMixTalkStartedAt = undefined;
    if (this._nativeProcessor) this._nativeProcessor.port.onmessage = null;
    this._nativeProcessor?.disconnect();
    this._nativeSource?.disconnect();
    this._nativeGain?.disconnect();
    // Remote acknowledgements do not own local microphone resources.
    void this._settleNativeRemote(Promise.allSettled([...this._nativePendingSends]));
    this._nativePendingSends.clear();
    if (this._nativeWorkletUrl) URL.revokeObjectURL(this._nativeWorkletUrl);
    this._nativeContext = undefined;
    this._nativeSource = undefined;
    this._nativeProcessor = undefined;
    this._nativeGain = undefined;
    this._nativeWorkletUrl = undefined;
    this._diagnostics.nativeQueueDepth = 0;
    if (context) await context.close().catch(() => undefined);
  }

  async _settleNativeRemote(work) {
    let timer;
    try {
      await Promise.race([
        Promise.resolve(work).catch(() => undefined),
        new Promise((resolve) => { timer = setTimeout(resolve, 2000); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  async _stopNativeTalkSession() {
    if (!this._nativeSessionReady && !this._nativeMixUnsubscribe && !this._nativeSessionStarting && !this._nativeToken) return;
    const session = this._nativeSession;
    if (session) session.cancelled = true;
    await this._settleNativeRemote(this._nativeSessionStarting);
    if (this._nativeMixWatchdog !== undefined) {
      window.clearInterval(this._nativeMixWatchdog);
      this._nativeMixWatchdog = undefined;
    }
    const hass = this._nativeSessionHass || this._hass;
    if (this._nativeMixUnsubscribe && !this._socketDisconnected && hass.connection?.connected !== false) {
      const unsubscribe = this._nativeMixUnsubscribe;
      await this._settleNativeRemote(Promise.resolve()
        .then(() => unsubscribe())
        .catch((error) => {
          this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
        }));
    }
    this._nativeMixUnsubscribe = undefined;
    const token = session?.token || this._nativeToken;
    if (token && !this._socketDisconnected && hass.connection?.connected !== false) {
      await this._settleNativeRemote(hass.callWS({
        type: "videolink_doorbell/native_talk",
        action: "stop",
        entity_id: session?.entity || this._config.entity,
        token,
      }).catch((error) => {
        this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
      }));
    }
    await this._nativePlaybackChain.catch(() => undefined);
    if (this._nativeMixFallbackTimer !== undefined) {
      window.clearTimeout(this._nativeMixFallbackTimer);
      this._nativeMixFallbackTimer = undefined;
    }
    if (this._nativePlaybackContext) await this._nativePlaybackContext.close().catch(() => undefined);
    this._nativeContext = undefined;
    this._nativeSource = undefined;
    this._nativeProcessor = undefined;
    this._nativeGain = undefined;
    this._nativePlaybackContext = undefined;
    this._nativePlaybackGain = undefined;
    this._nativePlaybackNextTime = 0;
    this._nativePlaybackChain = Promise.resolve();
    this._nativeSessionReady = false;
    this._nativeToken = undefined;
    this._nativeSessionHass = undefined;
    this._nativeMixAvailable = false;
    this._nativeUsesMix = false;
    this._nativeMixSubscribedAt = undefined;
    this._nativeMixLastFrameAt = undefined;
    this._nativeMixTalkStartedAt = undefined;
    if (this._video) this._video.muted = this._muted;
    this._updateDiagnosticsView();
  }

  _playNativeMix(message) {
    this._nativePlaybackChain = this._nativePlaybackChain
      .then(() => this._playNativeMixFrame(message?.pcm || message?.event?.pcm))
      .catch((error) => {
        this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
      });
  }

  _formatNativeTalkError(error) {
    if (error?.code && error?.message) return `${error.code}: ${error.message}`;
    if (error?.message) return error.message;
    if (error?.code) return String(error.code);
    try {
      return JSON.stringify(error);
    } catch (_serializationError) {
      return String(error);
    }
  }

  _prepareNativeMixPlayback(fromUserGesture = false) {
    if (this._config?.talk_mode !== "native") return;
    try {
      if (!this._nativePlaybackContext) {
        const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
        if (!AudioContextConstructor) {
          if (!this._muted) this._noteNativeMixFallback("browser has no AudioContext for native mix playback");
          return;
        }
        this._nativePlaybackContext = new AudioContextConstructor({ sampleRate: 16000 });
        this._nativePlaybackGain = this._nativePlaybackContext.createGain();
        this._nativePlaybackGain.gain.value = this._nativeUsesMix && !this._muted ? 1 : 0;
        this._nativePlaybackGain.connect(this._nativePlaybackContext.destination);
        this._nativePlaybackNextTime = this._nativePlaybackContext.currentTime;
      }
      this._nativePlaybackGain.gain.value = this._nativeUsesMix && !this._muted ? 1 : 0;
      const context = this._nativePlaybackContext;
      if (fromUserGesture && context.state !== "running") {
        context.resume().catch((error) => {
          this._noteNativeMixFallback(`browser blocked native mix playback: ${this._formatNativeTalkError(error)}`);
        });
      }
    } catch (error) {
      this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
      this._noteNativeMixFallback(`native mix playback setup failed: ${this._formatNativeTalkError(error)}`);
    }
  }

  async _playNativeMixFrame(encoded) {
    if (!encoded || !this._nativeMixAvailable) return;
    try {
      const binary = atob(encoded);
      const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
      if (!bytes.length || bytes.length % 2 === 1) {
        this._noteNativeMixFallback("native mix PCM frame is empty or malformed");
        return;
      }
      const samples = new Int16Array(bytes.buffer);
      this._nativeMixFramesReceived += 1;
      this._nativeMixLastFrameAt = performance.now();
      this._prepareNativeMixPlayback();
      const context = this._nativePlaybackContext;
      if (context?.state !== "running") {
        if (!this._muted) this._noteNativeMixFallback("native mix playback context is not running");
        else this._updateDiagnosticsView();
        return;
      }
      // Do not mute a working WebRTC track for empty/silent mix data. Once
      // active, quiet frames keep the native stream alive between sounds.
      if (!this._nativeUsesMix && !samples.some((sample) => Math.abs(sample) >= 64)) {
        this._noteNativeMixFallback("native mix PCM frames are silent");
        return;
      }
      const buffer = context.createBuffer(1, samples.length, 16000);
      const channel = buffer.getChannelData(0);
      for (let index = 0; index < samples.length; index++) channel[index] = samples[index] / 32768;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(this._nativePlaybackGain);
      if (this._nativePlaybackNextTime - context.currentTime > 0.25) {
        this._nativePlaybackNextTime = context.currentTime;
      }
      const start = Math.max(context.currentTime, this._nativePlaybackNextTime);
      source.start(start);
      this._nativePlaybackNextTime = start + buffer.duration;
      this._nativeMixFramesScheduled += 1;
      this._setNativeMixActive(true);
      this._noteNativeMixFallback(undefined);
      this._refreshNativeMixFallback();
    } catch (error) {
      this._diagnostics.nativeTalkError = this._formatNativeTalkError(error);
      this._setNativeMixActive(false);
      this._noteNativeMixFallback(`native mix frame failed: ${this._formatNativeTalkError(error)}`);
    }
  }

  _toggleSound = () => {
    if (!this._video) return;
    this._muted = !this._muted;
    this._video.muted = this._muted || this._nativeUsesMix;
    if (this._nativePlaybackGain) {
      this._nativePlaybackGain.gain.value = this._nativeUsesMix && !this._muted ? 1 : 0;
    }
    if (!this._muted) this._prepareNativeMixPlayback(true);
    this._video.play().catch(() => undefined);
    this._updateSoundButton();
    this._updateDiagnosticsView();
  };

  _updateSoundButton() {
    if (this._soundStatus) {
      const label = this._muted
        ? this._audioBlocked ? "Camera audio muted — autoplay blocked" : "Camera audio muted"
        : "Camera audio on";
      this._soundStatus.setAttribute("data-muted", String(this._muted));
      this._soundStatus.setAttribute("aria-label", label);
      this._soundStatus.setAttribute("title", label);
    }
    if (!this._soundButton) return;
    this._soundButton.textContent = this._muted ? "🔇" : "🔊";
    this._soundButton.title = this._muted ? "Enable camera audio" : "Mute camera audio";
    this._soundButton.setAttribute("aria-label", this._soundButton.title);
  }

  _updateTalkButton() {
    if (!this._talkButton) return;
    const insecure = !window.isSecureContext;
    const loading = !insecure && (!this._streamReady || this._micPending);
    const backchannelUnavailable = this._config?.talk_mode !== "native"
      && this._hass?.states?.[this._config?.entity]?.attributes?.rtsp_talk_available === false;
    this._talkButton.disabled = insecure || !this._streamReady || backchannelUnavailable;
    this._talkButton.classList.toggle("loading", loading);
    this._talkButton.classList.toggle("active", this._talking);
    this._talkButton.textContent = insecure
      ? "HTTPS required"
      : this._talking
        ? "Talking…"
        : loading
          ? "Loading…"
          : "Hold to talk";
    this._talkButton.title = insecure ? "HTTPS is required for microphone access"
      : backchannelUnavailable ? "RTSP talk unavailable. Check the go2rtc provider in Home Assistant."
        : "Hold Space to talk while Home Assistant is the active tab";
    this._talkButton.setAttribute("aria-busy", String(loading));
    this._updateToneButton();
  }

  _updateToneButton() {
    if (!this._toneButton) return;
    this._toneButton.disabled = this._toneTesting || this._talking || !this._streamReady;
    this._toneButton.textContent = this._toneTesting ? "Sending…" : "Test tone";
  }

  _startDiagnostics() {
    this._stopDiagnostics();
    if (!this._config?.debug) return;
    this._diagnosticTimer = window.setInterval(() => this._collectDiagnostics(), 250);
    this._collectDiagnostics();
  }

  _stopDiagnostics() {
    if (this._diagnosticTimer !== undefined) window.clearInterval(this._diagnosticTimer);
    this._diagnosticTimer = undefined;
  }

  async _getOutboundAudioPackets() {
    if (!this._audioSender) return 0;
    const stats = await this._audioSender.getStats();
    return [...stats.values()]
      .filter((report) => report.type === "outbound-rtp" && (report.kind || report.mediaType) === "audio")
      .reduce((total, report) => total + (report.packetsSent || 0), 0);
  }

  async _collectDiagnostics() {
    if (!this._config?.debug || !this._peer || this._collectingStats) return;
    this._collectingStats = true;
    try {
      const stats = await this._peer.getStats();
      this._diagnostics.negotiatedAudioDirection = (this._peer.getTransceivers?.() || [])
        .find((transceiver) => transceiver.receiver?.track?.kind === "audio")?.currentDirection;
      const reports = [...stats.values()];
      const inbound = reports.find((report) => report.type === "inbound-rtp" && (report.kind || report.mediaType) === "audio");
      const outbound = reports.find((report) => report.type === "outbound-rtp" && (report.kind || report.mediaType) === "audio");
      const remoteInbound = reports.find((report) => report.type === "remote-inbound-rtp" && (report.kind || report.mediaType) === "audio");
      const transport = reports.find((report) => report.type === "transport" && report.selectedCandidatePairId);
      const pair = stats.get(transport?.selectedCandidatePairId)
        || reports.find((report) => report.type === "candidate-pair" && report.state === "succeeded" && report.nominated);
      const codec = inbound && stats.get(inbound.codecId);
      const outboundCodec = outbound && stats.get(outbound.codecId);
      const packetsSent = outbound?.packetsSent || 0;
      const statsNow = performance.now();
      const previousSample = this._diagnosticStatsSample;
      if (previousSample) {
        const elapsedSeconds = (statsNow - previousSample.at) / 1000;
        if (elapsedSeconds > 0) {
          if (inbound?.packetsReceived != null) {
            this._diagnostics.inboundPacketRate = (inbound.packetsReceived - previousSample.inbound) / elapsedSeconds;
          }
          if (outbound?.packetsSent != null) {
            this._diagnostics.outboundPacketRate = (outbound.packetsSent - previousSample.outbound) / elapsedSeconds;
          }
        }
      }
      this._diagnosticStatsSample = {
        at: statsNow,
        inbound: inbound?.packetsReceived || 0,
        outbound: outbound?.packetsSent || 0,
      };
      if (this._diagnostics.trackAttachedAt !== undefined && this._diagnostics.firstOutboundPacketMs === undefined
          && packetsSent > (this._outboundPacketsAtAttach || 0)) {
        this._diagnostics.firstOutboundPacketMs = performance.now() - this._diagnostics.trackAttachedAt;
      }
      this._diagnostics.rttMs = pair?.currentRoundTripTime == null ? undefined : pair.currentRoundTripTime * 1000;
      this._diagnostics.remoteInboundRttMs = remoteInbound?.roundTripTime == null
        ? undefined : remoteInbound.roundTripTime * 1000;
      this._diagnostics.inboundJitterMs = inbound?.jitter == null ? undefined : inbound.jitter * 1000;
      this._diagnostics.jitterBufferMs = inbound?.jitterBufferEmittedCount
        ? inbound.jitterBufferDelay * 1000 / inbound.jitterBufferEmittedCount
        : undefined;
      this._diagnostics.inboundConcealedSamples = inbound?.concealedSamples;
      this._diagnostics.inboundSilentConcealedSamples = inbound?.silentConcealedSamples;
      this._diagnostics.jitterBufferFlushes = inbound?.jitterBufferFlushes;
      this._diagnostics.remoteOutboundLost = remoteInbound?.packetsLost;
      const transportRttMs = this._diagnostics.remoteInboundRttMs ?? this._diagnostics.rttMs;
      this._diagnostics.webrtcAudioBudgetMs = transportRttMs == null
        ? undefined
        : transportRttMs / 2 + 10 + (this._diagnostics.jitterBufferMs || 0);
      this._diagnostics.inboundPackets = inbound?.packetsReceived;
      this._diagnostics.inboundLost = inbound?.packetsLost;
      this._diagnostics.outboundPackets = outbound?.packetsSent;
      this._diagnostics.outboundBytes = outbound?.bytesSent;
      this._diagnostics.codec = codec?.mimeType;
      this._diagnostics.codecClockRate = codec?.clockRate;
      this._diagnostics.codecChannels = codec?.channels;
      this._diagnostics.outboundCodec = outboundCodec?.mimeType;
      this._diagnostics.outboundCodecClockRate = outboundCodec?.clockRate;
      this._diagnostics.outboundCodecChannels = outboundCodec?.channels;
      if (this._config.talk_mode === "native" && this._nativeToken
          && (this._nativeDiagnosticsLastPollAt === undefined
            || statsNow - this._nativeDiagnosticsLastPollAt >= 1000)) {
        this._nativeDiagnosticsLastPollAt = statsNow;
        const session = this._nativeSession;
        const token = session?.token || this._nativeToken;
        try {
          const native = await (session?.hass || this._hass).callWS({
            type: "videolink_doorbell/native_talk",
            action: "diagnostics",
            entity_id: session?.entity || this._config.entity,
            token,
          });
          if (token === this._nativeToken) {
            this._diagnostics.nativeMetricsError = undefined;
            this._diagnostics.nativeHaQueueDepth = native.audio_queue_depth;
            this._diagnostics.nativeHaQueueWaitMs = native.audio_queue_wait_ms;
            this._diagnostics.nativeHaEncodeMs = native.audio_encode_ms;
            this._diagnostics.nativeHaTcpWriteMs = native.audio_tcp_write_ms;
            this._diagnostics.nativeHaDroppedFrames = native.audio_dropped_frames;
          }
        } catch (error) {
          if (token === this._nativeToken) {
            this._diagnostics.nativeMetricsError = this._formatNativeTalkError(error);
          }
        }
      }
      this._updateDiagnosticsView();
    } catch (error) {
      this._diagnostics.statsError = error?.message || String(error);
      this._updateDiagnosticsView();
    } finally {
      this._collectingStats = false;
    }
  }

  _updateDiagnosticsView() {
    if (!this._diagnosticsOutput) return;
    const ms = (value) => value == null ? "waiting" : `${value.toFixed(1)} ms`;
    const value = (item) => item == null ? "waiting" : String(item);
    const codec = (name, clockRate, channels) => {
      if (name == null) return "waiting";
      const rate = clockRate == null ? "?" : `${clockRate}`;
      const channelCount = channels == null ? "?" : `${channels}`;
      return `${name}/${rate}/${channelCount}`;
    };
    this._diagnosticsOutput.textContent = [
      `Card version: ${CARD_VERSION}`,
      ...(this._kiosk ? [
        `Doorbell entity: ${this._ringEntity || "unresolved"}`,
        `Automatic ring: ${this._ringDecision || "waiting for Home Assistant"}`,
      ] : []),
      `Phase: ${this._diagnostics.phase || "idle"}`,
      `PTT availability: secure=${!!window.isSecureContext}, streamReady=${this._streamReady}, audioSender=${!!this._audioSender}, controlsHidden=${this._controlsHidden}, buttonDisabled=${value(this._talkButton?.disabled)}`,
      `PTT state: spaceHeld=${this._spaceHeld}, requested=${this._talkRequested}, micPending=${this._micPending}, talking=${this._talking}`,
      `Page state: hidden=${value(globalThis.document?.hidden)}, focused=${value(globalThis.document?.hasFocus?.())}`,
      `Incoming audio source: ${this._incomingAudioSource()}`,
      `Outgoing talk path: ${this._config?.talk_mode === "native" ? "Native Baichuan" : "WebRTC / RTSP backchannel"}`,
      `WebRTC audio direction (offer/answer/negotiated): ${value(this._diagnostics.localAudioDirection)} / ${value(this._diagnostics.remoteAudioDirection)} / ${value(this._diagnostics.negotiatedAudioDirection)}`,
      `Audio output: ${this._muted ? "muted" : "unmuted"}`,
      `Native mix advertised: ${this._nativeMixAvailable ? "yes" : "no"}`,
      `Native mix frames: ${this._nativeMixFramesReceived} received, ${this._nativeMixFramesScheduled} scheduled`,
      `Native mix last frame: ${this._nativeMixLastFrameAt === undefined ? "never" : ms(performance.now() - this._nativeMixLastFrameAt) + " ago"}`,
      `Native mix playback: ${this._nativePlaybackContext?.state || "not initialized"}`,
      `Native mix fallback: ${this._nativeMixFallbackReason || "none"}`,
      `WebRTC connect: ${ms(this._diagnostics.connectMs)}`,
      `WebRTC RTT: ${ms(this._diagnostics.rttMs)}`,
      `Remote inbound RTT: ${ms(this._diagnostics.remoteInboundRttMs)}`,
      `Estimated browser/WebRTC audio budget: ${ms(this._diagnostics.webrtcAudioBudgetMs)}`,
      `Inbound jitter: ${ms(this._diagnostics.inboundJitterMs)}`,
      `Inbound jitter buffer: ${ms(this._diagnostics.jitterBufferMs)}`,
      `Inbound concealed samples: ${value(this._diagnostics.inboundConcealedSamples)}`,
      `Inbound silent concealment: ${value(this._diagnostics.inboundSilentConcealedSamples)}`,
      `Jitter buffer flushes: ${value(this._diagnostics.jitterBufferFlushes)}`,
      `Inbound audio: ${value(this._diagnostics.inboundPackets)} packets, ${value(this._diagnostics.inboundLost)} lost`,
      `Outbound audio: ${value(this._diagnostics.outboundPackets)} packets, ${value(this._diagnostics.outboundBytes)} bytes`,
      `Inbound packet rate: ${value(this._diagnostics.inboundPacketRate)} packets/s`,
      `Outbound packet rate: ${value(this._diagnostics.outboundPacketRate)} packets/s`,
      `Remote outbound loss: ${value(this._diagnostics.remoteOutboundLost)}`,
      `Inbound codec: ${codec(this._diagnostics.codec, this._diagnostics.codecClockRate, this._diagnostics.codecChannels)}`,
      `Outbound codec/backchannel: ${codec(this._diagnostics.outboundCodec, this._diagnostics.outboundCodecClockRate, this._diagnostics.outboundCodecChannels)}`,
      `Mic permission: ${ms(this._diagnostics.micPermissionMs)}`,
      `PTT to track attached: ${ms(this._diagnostics.trackAttachMs)}`,
      `Track assignment: ${ms(this._diagnostics.trackAttachMs == null || this._diagnostics.micPermissionMs == null
        ? undefined : this._diagnostics.trackAttachMs - this._diagnostics.micPermissionMs)}`,
      `Track attached to first packet: ${ms(this._diagnostics.firstOutboundPacketMs)}`,
      `Native audio frames: ${value(this._diagnostics.nativeFrames)}`,
      `Native capture interval: ${ms(this._diagnostics.nativeCallbackIntervalMs)}`,
      `PTT to first native frame: ${ms(this._diagnostics.nativePttToFirstFrameMs)}`,
      `Native capture to WS dispatch: ${ms(this._diagnostics.nativeCaptureToDispatchMs)}`,
      `Native capture to HA enqueue ack: ${ms(this._diagnostics.nativeCaptureToWsAckMs)}`,
      `HA receive to enqueue: ${ms(this._diagnostics.nativeHaReceiveToEnqueueMs)}`,
      `HA queue wait: ${ms(this._diagnostics.nativeHaQueueWaitMs)}`,
      `HA ADPCM encode: ${ms(this._diagnostics.nativeHaEncodeMs)}`,
      `HA TCP write: ${ms(this._diagnostics.nativeHaTcpWriteMs)}`,
      `HA queue depth: ${value(this._diagnostics.nativeHaQueueDepth)}`,
      `HA dropped audio frames: ${value(this._diagnostics.nativeHaDroppedFrames)}`,
      this._diagnostics.nativeMetricsError ? `HA timing error: ${this._diagnostics.nativeMetricsError}` : "",
      `Native dispatch wait: ${ms(this._diagnostics.nativeQueueWaitMs)}`,
      `Native queue depth: ${value(this._diagnostics.nativeQueueDepth)}`,
      this._diagnostics.nativeQueueOverflow ? "Native queue overflow: yes" : "",
      `Browser dropped native frames: ${value(this._diagnostics.nativeBrowserDroppedFrames)}`,
      `Native WebSocket ack: ${ms(this._diagnostics.nativeWsAckMs)}`,
      this._diagnostics.nativeTalkError ? `Native talk error: ${this._diagnostics.nativeTalkError}` : "",
      this._diagnostics.microphoneError ? `Microphone error: ${this._diagnostics.microphoneError}` : "",
      this._diagnostics.lifecycleError ? `Lifecycle error: ${this._diagnostics.lifecycleError}` : "",
      this._diagnostics.statsError ? `Stats error: ${this._diagnostics.statsError}` : "",
      this._config?.debug ? `PTT trace (last 40 events, UTC):\n${this._talkTrace.join("\n") || "No events recorded; press and release Space to trace the shortcut."}` : "",
    ].filter(Boolean).join("\n");
  }

  _copyDiagnostics = async () => {
    const text = this._diagnosticsOutput?.textContent;
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      this._copyDiagnosticsButton.textContent = "Copied";
    } catch {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(this._diagnosticsOutput);
      selection.removeAllRanges();
      selection.addRange(range);
      this._copyDiagnosticsButton.textContent = "Text selected";
    }
    window.setTimeout(() => {
      if (this._copyDiagnosticsButton) this._copyDiagnosticsButton.textContent = "Copy diagnostics";
    }, 1500);
  };

  async _cleanup(clearStatus = true) {
    this._connectionGeneration += 1;
    this._startingGeneration = undefined;
    if (this._reconnectTimer !== undefined) window.clearTimeout(this._reconnectTimer);
    this._reconnectTimer = undefined;
    this._streamReady = false;
    this._updateTalkButton();
    this._stopDiagnostics();
    await this._stopMicrophone();
    await this._stopNativeTalkSession();
    await this._closeKeepaliveAudio();
    this._remoteStream?.getTracks().forEach((track) => track.stop());
    this._remoteStream = undefined;
    this._peer?.close();
    this._peer = undefined;
    this._audioSender = undefined;
    this._sessionId = undefined;
    this._pendingCandidates = [];
    this._pendingRemoteCandidates = [];
    if (this._video) this._video.srcObject = null;
    if (this._unsubscribe) {
      const unsubscribe = await this._unsubscribe.catch(() => undefined);
      if (!this._socketDisconnected) unsubscribe?.();
      this._unsubscribe = undefined;
    }
    this._socketDisconnected = false;
    if (clearStatus) this._setStatus("");
  }
}

if (!customElements.get("videolink-doorbell")) {
  customElements.define("videolink-doorbell", VideolinkDoorbellCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: "videolink-doorbell",
    name: "Videolink Doorbell",
    description: "Videolink camera and intercom card with WebRTC push-to-talk",
    preview: true,
    documentationURL: "https://github.com/rsre/VideolinkDoorbell",
  });
  console.info(`%c VIDEOLINK-DOORBELL-CARD %c ${CARD_VERSION} `, "color:white;background:#067a9c", "color:#067a9c");
}
