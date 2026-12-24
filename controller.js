(() => {
  const ESP_IP_KEY = "duff_esp32_ip_v1";
  const ESP_WATER_ON_KEY = "duff_esp32_water_on_v1";
  const ESP_WATER_OFF_KEY = "duff_esp32_water_off_v1";
  const ESP_HAND_MIN_KEY = "duff_esp32_hand_min_v1";
  const ESP_HAND_MAX_KEY = "duff_esp32_hand_max_v1";
  const ESP_DIR_MIN_KEY = "duff_esp32_dir_min_v1";
  const ESP_DIR_MAX_KEY = "duff_esp32_dir_max_v1";

  let handHeight = 0; // 0 to 100 (maps to 0°..180°, home is 0)
  let handAngle = 0;  // 0 to 180 degrees (Servo 1)
  let dirAngle = 130; // 0 to 180 degrees (Servo 2, home is 130)
  let angleMoveTimer = null;

  let autoHandActive = false;
  let autoDirActive = false;
  let autoHandDir = 1;
  let autoDirDir = 1;
  let autoLoopTimer = null;

  let pumpOn = false;
  let waterRunning = false;
  let espConnected = false;
  let espSupportsSweepBounds = false;
  let espProbeInFlight = false;
  let softwareSweepTimers = { 1: null, 2: null };
  let toastTimeout = null;

  // ESP32 Connection DOM
  const espIpInput = document.getElementById("espIpInput");
  const espPingBtn = document.getElementById("espPingBtn");
  const espConnBadge = document.getElementById("espConnBadge");

  // Control Buttons DOM
  const btnAutoHand = document.getElementById("btnAutoHand");
  const btnAutoDir = document.getElementById("btnAutoDir");
  const autoHandBadge = document.getElementById("autoHandBadge");
  const autoDirBadge = document.getElementById("autoDirBadge");
  const btnRoboReset = document.getElementById("btnRoboReset");
  const handFromAngle = document.getElementById("handFromAngle");
  const handToAngle = document.getElementById("handToAngle");
  const handAngleSlider = document.getElementById("handAngleSlider");
  const handAngleVal = document.getElementById("handAngleVal");
  const dirFromAngle = document.getElementById("dirFromAngle");
  const dirToAngle = document.getElementById("dirToAngle");
  const dirAngleSlider = document.getElementById("dirAngleSlider");
  const dirAngleVal = document.getElementById("dirAngleVal");

  // Speed & Water Pump DOM
  const speed1Slider = document.getElementById("speed1Slider");
  const speed1Val = document.getElementById("speed1Val");
  const speed2Slider = document.getElementById("speed2Slider");
  const speed2Val = document.getElementById("speed2Val");
  const waterStatusBadge = document.getElementById("waterStatusBadge");
  const btnPumpOn = document.getElementById("btnPumpOn");
  const btnPumpOff = document.getElementById("btnPumpOff");
  const pumpOnSec = document.getElementById("pumpOnSec");
  const pumpOffSec = document.getElementById("pumpOffSec");
  const btnWaterStart = document.getElementById("btnWaterStart");
  const btnWaterStop = document.getElementById("btnWaterStop");
  const toastEl = document.getElementById("toast");

  function loadEspIp() {
    try {
      return localStorage.getItem(ESP_IP_KEY) || "192.168.4.1";
    } catch (_) {
      return "192.168.4.1";
    }
  }

  function getEspBaseUrl() {
    const raw = (espIpInput.value || loadEspIp() || "192.168.4.1").trim();
    const withProto = /^https?:\/\//i.test(raw) ? raw : `http://${raw}`;
    return withProto.replace(/\/+$/, "");
  }

  function syncNativeAlarmSettings() {
    const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AlarmNative;
    if (!plugin || typeof plugin.syncAlarms !== "function") return;
    try {
      const alarmsJson = localStorage.getItem("duff_alarm_ui_v2") || "[]";
      const espIp = localStorage.getItem(ESP_IP_KEY) || "192.168.4.1";
      const robotSync = localStorage.getItem("duff_esp32_alarm_sync_v1") !== "0";
      const robotWater = localStorage.getItem("duff_esp32_alarm_water_v2") !== "0";
      const handMin = parseInt(localStorage.getItem(ESP_HAND_MIN_KEY) || "0", 10);
      const handMax = parseInt(localStorage.getItem(ESP_HAND_MAX_KEY) || "45", 10);
      const dirMin = parseInt(localStorage.getItem(ESP_DIR_MIN_KEY) || "30", 10);
      const dirMax = parseInt(localStorage.getItem(ESP_DIR_MAX_KEY) || "165", 10);
      const waterOn = parseFloat(localStorage.getItem(ESP_WATER_ON_KEY) || "1");
      const waterOff = parseFloat(localStorage.getItem(ESP_WATER_OFF_KEY) || "1");
      plugin.syncAlarms({
        alarmsJson,
        espIp,
        robotSync,
        robotWater,
        handMin: Number.isFinite(handMin) ? handMin : 0,
        handMax: Number.isFinite(handMax) ? handMax : 45,
        dirMin: Number.isFinite(dirMin) ? dirMin : 30,
        dirMax: Number.isFinite(dirMax) ? dirMax : 165,
        waterOn: Number.isFinite(waterOn) && waterOn >= 0.1 ? waterOn : 1,
        waterOff: Number.isFinite(waterOff) && waterOff >= 0.1 ? waterOff : 1,
      }).catch(() => {});
    } catch (_) {}
  }

  function saveEspIp() {
    const clean = espIpInput.value.trim() || "192.168.4.1";
    espIpInput.value = clean;
    try {
      localStorage.setItem(ESP_IP_KEY, clean);
    } catch (_) {}
    syncNativeAlarmSettings();
  }

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      toastEl.classList.remove("show");
    }, 2400);
  }

  function setConnBadge(text, connected) {
    espConnBadge.textContent = text;
    espConnBadge.classList.toggle("active", Boolean(connected));
  }

  async function sendEspCommand(pathAndQuery) {
    const url = `${getEspBaseUrl()}${pathAndQuery}`;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2500);
      await fetch(url, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
      clearTimeout(timer);
      espConnected = true;
      setConnBadge("Connected", true);
      return true;
    } catch (_) {
      espConnected = false;
      setConnBadge("Offline", false);
      return false;
    }
  }

  async function testEspConnection(silent = false) {
    if (espProbeInFlight || (silent && document.hidden)) return;
    espProbeInFlight = true;
    saveEspIp();
    if (!silent) setConnBadge("Checking...", false);
    const base = getEspBaseUrl();
    const probeTimeoutMs = silent ? 1000 : 1800;
    let statusTimedOut = false;

    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => {
        statusTimedOut = true;
        ctrl.abort();
      }, probeTimeoutMs);
      const res = await fetch(`${base}/status`, { cache: "no-store", signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        if (data && data.ok) {
          const wasOffline = !espConnected;
          espConnected = true;
          espSupportsSweepBounds = typeof data.servo1Min === "number" && typeof data.servo2Min === "number";
          setConnBadge("Connected", true);
          // Keep user's custom From/To ranges if already saved locally; only adopt ESP32 defaults if empty
          if (typeof data.servo1Min === "number" && handFromAngle && !localStorage.getItem(ESP_HAND_MIN_KEY)) {
            handFromAngle.value = String(clamp(data.servo1Min, 0, 180));
          }
          if (typeof data.servo1Max === "number" && handToAngle && !localStorage.getItem(ESP_HAND_MAX_KEY)) {
            handToAngle.value = String(clamp(data.servo1Max, 0, 180));
          }
          if (typeof data.servo2Min === "number" && dirFromAngle && !localStorage.getItem(ESP_DIR_MIN_KEY)) {
            dirFromAngle.value = String(clamp(data.servo2Min, 0, 180));
          }
          if (typeof data.servo2Max === "number" && dirToAngle && !localStorage.getItem(ESP_DIR_MAX_KEY)) {
            dirToAngle.value = String(clamp(data.servo2Max, 0, 180));
          }
          syncAllAngleBounds();
          if (typeof data.pos1 === "number") handHeight = angleToHeight(data.pos1);
          if (typeof data.pos2 === "number") dirAngle = clamp(data.pos2, 0, 180);
          if (typeof data.speed1 === "number") {
            speed1Slider.value = String(data.speed1);
            speed1Val.textContent = `${data.speed1} ms/deg`;
          }
          if (typeof data.speed2 === "number") {
            speed2Slider.value = String(data.speed2);
            speed2Val.textContent = `${data.speed2} ms/deg`;
          }
          // Keep active local sweep state if user started software sweep
          if (!softwareSweepTimers[1]) autoHandActive = Boolean(data.sweep1);
          if (!softwareSweepTimers[2]) autoDirActive = Boolean(data.sweep2);
          pumpOn = Boolean(data.pumpState);
          waterRunning = Boolean(data.waterMode);
          syncAutoLoop();
          renderWaterState();
          renderRoboState();
          if (!silent || wasOffline) {
            showToast(`Connected to ESP32 (${espIpInput.value})`);
          }
          espProbeInFlight = false;
          return;
        }
      }
    } catch (_) {
      // Fallback for original sketch without /status or CORS headers
    }

    const wasOffline = !espConnected;
    let reachable = false;
    if (!statusTimedOut) {
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), probeTimeoutMs);
        await fetch(`${base}/`, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
        clearTimeout(timer);
        reachable = true;
      } catch (_) {
        reachable = false;
      }
    }

    espConnected = reachable;
    setConnBadge(reachable ? "Connected" : "Offline", reachable);

    if (reachable && (!silent || wasOffline)) {
      showToast(`Connected to ESP32 (${espIpInput.value})`);
    } else if (!reachable && !silent) {
      showToast(`Connect phone/PC to "ROBOT AlARM" Wi-Fi first`);
    }
    espProbeInFlight = false;
  }

  function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
  }

  function heightToAngle(h) {
    return Math.round((h / 100) * 180);
  }

  function angleToHeight(deg) {
    return (clamp(deg, 0, 180) / 180) * 100;
  }

  function getAngleBounds(fromEl, toEl, defMin, defMax) {
    const rawFrom = parseInt(fromEl ? fromEl.value : String(defMin), 10);
    const rawTo = parseInt(toEl ? toEl.value : String(defMax), 10);
    const a = Number.isFinite(rawFrom) ? clamp(rawFrom, 0, 180) : defMin;
    const b = Number.isFinite(rawTo) ? clamp(rawTo, 0, 180) : defMax;
    return { minDeg: Math.min(a, b), maxDeg: Math.max(a, b) };
  }

  function syncSliderBounds(sliderEl, fromEl, toEl, defMin, defMax) {
    const bounds = getAngleBounds(fromEl, toEl, defMin, defMax);
    if (sliderEl) {
      sliderEl.min = String(bounds.minDeg);
      sliderEl.max = String(bounds.maxDeg);
    }
    return bounds;
  }

  function getHandAngleBounds() {
    return getAngleBounds(handFromAngle, handToAngle, 0, 45);
  }

  function getDirAngleBounds() {
    return getAngleBounds(dirFromAngle, dirToAngle, 30, 165);
  }

  function syncAllAngleBounds() {
    syncSliderBounds(handAngleSlider, handFromAngle, handToAngle, 0, 45);
    syncSliderBounds(dirAngleSlider, dirFromAngle, dirToAngle, 30, 165);
  }

  function renderWaterState() {
    if (waterRunning) {
      waterStatusBadge.textContent = "AUTO";
      waterStatusBadge.classList.add("active");
    } else if (pumpOn) {
      waterStatusBadge.textContent = "ON";
      waterStatusBadge.classList.add("active");
    } else {
      waterStatusBadge.textContent = "OFF";
      waterStatusBadge.classList.remove("active");
    }
    btnPumpOn.classList.toggle("auto-active", pumpOn && !waterRunning);
    btnWaterStart.classList.toggle("auto-active", waterRunning);
  }

  function renderRoboState() {
    handAngle = heightToAngle(handHeight);

    if (handAngleSlider && handAngleVal) {
      const { minDeg, maxDeg } = syncSliderBounds(handAngleSlider, handFromAngle, handToAngle, 0, 45);
      const clampedAngle = clamp(handAngle, minDeg, maxDeg);
      handAngleSlider.value = String(clampedAngle);
      handAngleVal.textContent = `${clampedAngle}°`;
    }

    if (dirAngleSlider && dirAngleVal) {
      const { minDeg, maxDeg } = syncSliderBounds(dirAngleSlider, dirFromAngle, dirToAngle, 30, 165);
      const clampedDir = clamp(Math.round(dirAngle), minDeg, maxDeg);
      dirAngleSlider.value = String(clampedDir);
      dirAngleVal.textContent = `${clampedDir}°`;
    }

    btnAutoHand.classList.toggle("auto-active", autoHandActive);
    btnAutoHand.setAttribute("aria-pressed", String(autoHandActive));
    if (autoHandBadge) {
      autoHandBadge.textContent = autoHandActive ? "ON" : "OFF";
      autoHandBadge.classList.toggle("active", autoHandActive);
    }

    btnAutoDir.classList.toggle("auto-active", autoDirActive);
    btnAutoDir.setAttribute("aria-pressed", String(autoDirActive));
    if (autoDirBadge) {
      autoDirBadge.textContent = autoDirActive ? "ON" : "OFF";
      autoDirBadge.classList.toggle("active", autoDirActive);
    }
  }

  function stopAngleGlide() {
    if (angleMoveTimer) {
      clearInterval(angleMoveTimer);
      angleMoveTimer = null;
    }
  }

  function syncAutoLoop() {
    if ((autoHandActive || autoDirActive) && !autoLoopTimer) {
      autoLoopTimer = setInterval(() => {
        if (autoHandActive) {
          const { minDeg, maxDeg } = getHandAngleBounds();
          if (minDeg === maxDeg) {
            handHeight = angleToHeight(minDeg);
          } else {
            handHeight += autoHandDir * 2.5;
            if (handHeight >= angleToHeight(maxDeg)) {
              handHeight = angleToHeight(maxDeg);
              autoHandDir = -1;
            } else if (handHeight <= angleToHeight(minDeg)) {
              handHeight = angleToHeight(minDeg);
              autoHandDir = 1;
            }
          }
        }
        if (autoDirActive) {
          const { minDeg, maxDeg } = getDirAngleBounds();
          if (minDeg === maxDeg) {
            dirAngle = minDeg;
          } else {
            dirAngle += autoDirDir * 4;
            if (dirAngle >= maxDeg) {
              dirAngle = maxDeg;
              autoDirDir = -1;
            } else if (dirAngle <= minDeg) {
              dirAngle = minDeg;
              autoDirDir = 1;
            }
          }
        }
        renderRoboState();
      }, 75);
    } else if (!autoHandActive && !autoDirActive && autoLoopTimer) {
      clearInterval(autoLoopTimer);
      autoLoopTimer = null;
    }
    renderRoboState();
  }

  function readAndSaveRange(fromEl, toEl, minKey, maxKey) {
    const fromRaw = parseInt(fromEl.value, 10);
    const toRaw = parseInt(toEl.value, 10);
    if (!Number.isFinite(fromRaw) || !Number.isFinite(toRaw) || fromRaw < 0 || toRaw < 0 || fromRaw > 180 || toRaw > 180) {
      showToast("Enter angles between 0° and 180°");
      return null;
    }
    const minDeg = Math.min(fromRaw, toRaw);
    const maxDeg = Math.max(fromRaw, toRaw);
    try {
      localStorage.setItem(minKey, String(minDeg));
      localStorage.setItem(maxKey, String(maxDeg));
    } catch (_) {}
    syncAllAngleBounds();
    syncNativeAlarmSettings();
    return { minDeg, maxDeg };
  }

  function stopSoftwareSweep(id) {
    if (softwareSweepTimers[id]) {
      clearTimeout(softwareSweepTimers[id]);
      softwareSweepTimers[id] = null;
    }
  }

  function startHardwareOrSoftwareSweep(id, range, speedMs) {
    stopSoftwareSweep(id);
    if (espSupportsSweepBounds) {
      sendEspCommand(`/sweep?id=${id}&state=on&min=${range.minDeg}&max=${range.maxDeg}`);
      return;
    }

    // Drive exact [minDeg, maxDeg] via /servo so custom From-To range works even without reflashing ESP32
    let goMax = true;
    const stepCycle = () => {
      const active = id === 1 ? autoHandActive : autoDirActive;
      if (!active) {
        stopSoftwareSweep(id);
        return;
      }
      const curRange = id === 1 ? getHandAngleBounds() : getDirAngleBounds();
      const target = goMax ? curRange.maxDeg : curRange.minDeg;
      goMax = !goMax;
      sendEspCommand(`/servo?id=${id}&angle=${target}`);

      const span = Math.max(10, curRange.maxDeg - curRange.minDeg);
      const waitMs = Math.max(450, span * speedMs + 180);
      softwareSweepTimers[id] = setTimeout(stepCycle, waitMs);
    };
    stepCycle();
  }

  function applyHandAngleRange() {
    const range = readAndSaveRange(handFromAngle, handToAngle, ESP_HAND_MIN_KEY, ESP_HAND_MAX_KEY);
    if (!range) return null;
    const clamped = clamp(heightToAngle(handHeight), range.minDeg, range.maxDeg);
    handHeight = angleToHeight(clamped);
    renderRoboState();
    return { ...range, clamped };
  }

  function applyDirAngleRange() {
    const range = readAndSaveRange(dirFromAngle, dirToAngle, ESP_DIR_MIN_KEY, ESP_DIR_MAX_KEY);
    if (!range) return null;
    dirAngle = clamp(dirAngle, range.minDeg, range.maxDeg);
    renderRoboState();
    return { ...range, clamped: Math.round(dirAngle) };
  }

  [handFromAngle, handToAngle].forEach((el) => {
    el.addEventListener("change", () => {
      const range = applyHandAngleRange();
      if (!range) return;
      if (autoHandActive) {
        startHardwareOrSoftwareSweep(1, range, Number(speed1Slider.value) || 10);
      } else {
        sendEspCommand(`/servo?id=1&angle=${range.clamped}`);
      }
    });
  });

  [dirFromAngle, dirToAngle].forEach((el) => {
    el.addEventListener("change", () => {
      const range = applyDirAngleRange();
      if (!range) return;
      if (autoDirActive) {
        startHardwareOrSoftwareSweep(2, range, Number(speed2Slider.value) || 10);
      } else {
        sendEspCommand(`/servo?id=2&angle=${range.clamped}`);
      }
    });
  });

  handAngleSlider.addEventListener("input", () => {
    stopAngleGlide();
    stopSoftwareSweep(1);
    autoHandActive = false;
    const { minDeg, maxDeg } = getHandAngleBounds();
    const deg = clamp(Number(handAngleSlider.value), minDeg, maxDeg);
    handHeight = angleToHeight(deg);
    handAngleVal.textContent = `${deg}°`;
    syncAutoLoop();
  });

  handAngleSlider.addEventListener("change", () => {
    const { minDeg, maxDeg } = getHandAngleBounds();
    const deg = clamp(Number(handAngleSlider.value), minDeg, maxDeg);
    sendEspCommand(`/servo?id=1&angle=${deg}`);
  });

  dirAngleSlider.addEventListener("input", () => {
    stopSoftwareSweep(2);
    autoDirActive = false;
    const { minDeg, maxDeg } = getDirAngleBounds();
    dirAngle = clamp(Number(dirAngleSlider.value), minDeg, maxDeg);
    dirAngleVal.textContent = `${dirAngle}°`;
    syncAutoLoop();
  });

  dirAngleSlider.addEventListener("change", () => {
    const { minDeg, maxDeg } = getDirAngleBounds();
    const deg = clamp(Number(dirAngleSlider.value), minDeg, maxDeg);
    sendEspCommand(`/servo?id=2&angle=${deg}`);
  });

  btnAutoHand.addEventListener("click", () => {
    stopAngleGlide();
    if (!autoHandActive) {
      const range = applyHandAngleRange();
      if (!range) return;
      autoHandActive = true;
      syncAutoLoop();
      startHardwareOrSoftwareSweep(1, range, Number(speed1Slider.value) || 10);
    } else {
      autoHandActive = false;
      stopSoftwareSweep(1);
      syncAutoLoop();
      sendEspCommand("/sweep?id=1&state=off");
    }
  });

  btnAutoDir.addEventListener("click", () => {
    if (!autoDirActive) {
      const range = applyDirAngleRange();
      if (!range) return;
      autoDirActive = true;
      syncAutoLoop();
      startHardwareOrSoftwareSweep(2, range, Number(speed2Slider.value) || 10);
    } else {
      autoDirActive = false;
      stopSoftwareSweep(2);
      syncAutoLoop();
      sendEspCommand("/sweep?id=2&state=off");
    }
  });

  btnRoboReset.addEventListener("click", () => {
    stopAngleGlide();
    stopSoftwareSweep(1);
    stopSoftwareSweep(2);
    autoHandActive = false;
    autoDirActive = false;
    syncAutoLoop();
    handHeight = 0;
    dirAngle = 130;
    renderRoboState();
    sendEspCommand("/home?id=1");
    sendEspCommand("/home?id=2");
  });

  // Speed Sliders
  speed1Slider.addEventListener("input", () => {
    speed1Val.textContent = `${speed1Slider.value} ms/deg`;
  });
  speed1Slider.addEventListener("change", () => {
    sendEspCommand(`/speed?id=1&value=${speed1Slider.value}`);
  });

  speed2Slider.addEventListener("input", () => {
    speed2Val.textContent = `${speed2Slider.value} ms/deg`;
  });
  speed2Slider.addEventListener("change", () => {
    sendEspCommand(`/speed?id=2&value=${speed2Slider.value}`);
  });

  // Water Pump & Auto Water Mode
  btnPumpOn.addEventListener("click", () => {
    waterRunning = false;
    pumpOn = true;
    renderWaterState();
    sendEspCommand("/pump?state=on");
  });

  btnPumpOff.addEventListener("click", () => {
    waterRunning = false;
    pumpOn = false;
    renderWaterState();
    sendEspCommand("/pump?state=off");
  });

  function saveWaterTimings(onSec, offSec) {
    try {
      localStorage.setItem(ESP_WATER_ON_KEY, String(onSec));
      localStorage.setItem(ESP_WATER_OFF_KEY, String(offSec));
    } catch (_) {}
    syncNativeAlarmSettings();
  }

  pumpOnSec.addEventListener("change", () => {
    const v = parseFloat(pumpOnSec.value);
    if (Number.isFinite(v) && v >= 0.1 && v <= 3600) {
      saveWaterTimings(v, parseFloat(pumpOffSec.value) || 1);
    }
  });

  pumpOffSec.addEventListener("change", () => {
    const v = parseFloat(pumpOffSec.value);
    if (Number.isFinite(v) && v >= 0.1 && v <= 3600) {
      saveWaterTimings(parseFloat(pumpOnSec.value) || 1, v);
    }
  });

  btnWaterStart.addEventListener("click", () => {
    const onSec = parseFloat(pumpOnSec.value);
    const offSec = parseFloat(pumpOffSec.value);
    if (!Number.isFinite(onSec) || !Number.isFinite(offSec) || onSec < 0.1 || offSec < 0.1 || onSec > 3600 || offSec > 3600) {
      showToast("Enter ON and OFF times between 0.1 and 3600 sec");
      return;
    }
    saveWaterTimings(onSec, offSec);
    waterRunning = true;
    pumpOn = true;
    renderWaterState();
    sendEspCommand(`/water?state=on&on=${encodeURIComponent(onSec)}&off=${encodeURIComponent(offSec)}`);
  });

  btnWaterStop.addEventListener("click", () => {
    waterRunning = false;
    pumpOn = false;
    renderWaterState();
    sendEspCommand(`/water?state=off&on=${encodeURIComponent(pumpOnSec.value || 1)}&off=${encodeURIComponent(pumpOffSec.value || 1)}`);
  });

  espPingBtn.addEventListener("click", () => testEspConnection(false));
  espIpInput.addEventListener("change", () => {
    saveEspIp();
    espConnected = false;
    testEspConnection(false);
  });

  // Auto-connect & reconnect whenever 192.168.4.1 comes online
  window.addEventListener("online", () => { if (!document.hidden) testEspConnection(true); });
  window.addEventListener("focus", () => { if (!document.hidden) testEspConnection(true); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) testEspConnection(true);
  });

  // Init
  espIpInput.value = loadEspIp();
  try {
    const savedOn = localStorage.getItem(ESP_WATER_ON_KEY);
    const savedOff = localStorage.getItem(ESP_WATER_OFF_KEY);
    const savedMin = localStorage.getItem(ESP_HAND_MIN_KEY);
    const savedMax = localStorage.getItem(ESP_HAND_MAX_KEY);
    const savedDirMin = localStorage.getItem(ESP_DIR_MIN_KEY);
    const savedDirMax = localStorage.getItem(ESP_DIR_MAX_KEY);
    if (savedOn) pumpOnSec.value = savedOn;
    if (savedOff) pumpOffSec.value = savedOff;
    if (savedMin && handFromAngle) handFromAngle.value = savedMin;
    if (savedMax && handToAngle) handToAngle.value = savedMax;
    if (savedDirMin && dirFromAngle) dirFromAngle.value = savedDirMin;
    if (savedDirMax && dirToAngle) dirToAngle.value = savedDirMax;
  } catch (_) {}
  syncAllAngleBounds();
  renderWaterState();
  renderRoboState();
  testEspConnection(true);
  setInterval(() => {
    if (!document.hidden) {
      testEspConnection(true);
    }
  }, 4000);
})();
