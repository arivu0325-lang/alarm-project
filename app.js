(() => {
  const STORAGE_KEY = "duff_alarm_ui_v2";
  const ESP_IP_KEY = "duff_esp32_ip_v1";
  const ESP_ALARM_SYNC_KEY = "duff_esp32_alarm_sync_v1";
  const ESP_ALARM_WATER_KEY = "duff_esp32_alarm_water_v2";
  const ESP_WATER_ON_KEY = "duff_esp32_water_on_v1";
  const ESP_WATER_OFF_KEY = "duff_esp32_water_off_v1";
  const ESP_HAND_MIN_KEY = "duff_esp32_hand_min_v1";
  const ESP_HAND_MAX_KEY = "duff_esp32_hand_max_v1";
  const ESP_DIR_MIN_KEY = "duff_esp32_dir_min_v1";
  const ESP_DIR_MAX_KEY = "duff_esp32_dir_max_v1";
  const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const WEEKDAY_DAYS = [1, 2, 3, 4, 5];

  const DEFAULT_ALARMS = [
    { id: "a2", hour24: 7, minute: 30, days: [], label: "", tone: "classic", snooze: true, enabled: false },
    { id: "a4", hour24: 9, minute: 0, days: [], label: "", tone: "digital", snooze: true, enabled: false }
  ];

  // State
  let alarms = loadAlarms();
  let editingId = null;
  let pickerHour12 = 7;
  let pickerMinute = 30;
  let pickerPeriod = "AM";
  let pickerDays = [];
  let pickerMode = "customize";
  let activeRingingAlarm = null;
  let snoozeQueue = []; // { alarmId, triggerAt }
  let lastFiredKey = "";
  let toastTimeout = null;
  let robotAlarmSync = loadBoolPref(ESP_ALARM_SYNC_KEY, true);
  let robotAlarmWater = loadBoolPref(ESP_ALARM_WATER_KEY, true);

  function loadBoolPref(key, fallback) {
    try {
      const val = localStorage.getItem(key);
      if (val === "true") return true;
      if (val === "false") return false;
    } catch (_) {}
    return fallback;
  }

  function saveBoolPref(key, val) {
    try {
      localStorage.setItem(key, String(val));
    } catch (_) {}
  }

  function loadNumberPref(key, fallback, min, max) {
    try {
      const n = parseFloat(localStorage.getItem(key));
      if (Number.isFinite(n) && n >= min && n <= max) return n;
    } catch (_) {}
    return fallback;
  }

  let alarmSweepTimers = { 1: null, 2: null };

  function getEspAlarmBase() {
    let rawIp = "192.168.4.1";
    try {
      rawIp = localStorage.getItem(ESP_IP_KEY) || "192.168.4.1";
    } catch (_) {}
    return (/^https?:\/\//i.test(rawIp) ? rawIp : `http://${rawIp}`).replace(/\/+$/, "");
  }

  function getNativeAlarmPlugin() {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AlarmNative) {
      return window.Capacitor.Plugins.AlarmNative;
    }
    return null;
  }

  function getEspConfig() {
    let espIp = "192.168.4.1";
    try {
      espIp = localStorage.getItem(ESP_IP_KEY) || "192.168.4.1";
    } catch (_) {}
    const handMin = Math.round(loadNumberPref(ESP_HAND_MIN_KEY, 0, 0, 180));
    const handMax = Math.round(loadNumberPref(ESP_HAND_MAX_KEY, 45, 0, 180));
    const dirMin = Math.round(loadNumberPref(ESP_DIR_MIN_KEY, 30, 0, 180));
    const dirMax = Math.round(loadNumberPref(ESP_DIR_MAX_KEY, 165, 0, 180));
    const waterOn = loadNumberPref(ESP_WATER_ON_KEY, 1, 0.1, 3600);
    const waterOff = loadNumberPref(ESP_WATER_OFF_KEY, 1, 0.1, 3600);
    return {
      espIp,
      robotSync: robotAlarmSync,
      robotWater: robotAlarmWater,
      handMin: Math.min(handMin, handMax),
      handMax: Math.max(handMin, handMax),
      dirMin: Math.min(dirMin, dirMax),
      dirMax: Math.max(dirMin, dirMax),
      waterOn,
      waterOff
    };
  }

  function syncNativeAlarms() {
    const plugin = getNativeAlarmPlugin();
    if (!plugin) return;
    const cfg = getEspConfig();
    plugin.syncAlarms({
      alarmsJson: JSON.stringify(alarms),
      ...cfg
    }).catch(() => {});
  }

  function sendEspAlarmCommand(pathAndQuery) {
    fetch(`${getEspAlarmBase()}${pathAndQuery}`, { mode: "no-cors", cache: "no-store" }).catch(() => {});
  }

  function stopAlarmSoftwareSweeps() {
    [1, 2].forEach((id) => {
      if (alarmSweepTimers[id]) {
        clearTimeout(alarmSweepTimers[id]);
        alarmSweepTimers[id] = null;
      }
    });
  }

  async function startAlarmRobotSweep(handMin, handMax, dirMin, dirMax) {
    stopAlarmSoftwareSweeps();
    let supportsBounds = false;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 900);
      const res = await fetch(`${getEspAlarmBase()}/status`, { cache: "no-store", signal: ctrl.signal });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        supportsBounds = Boolean(data && typeof data.servo1Min === "number" && typeof data.servo2Min === "number");
      }
    } catch (_) {}

    if (supportsBounds) {
      sendEspAlarmCommand(`/sweep?id=1&state=on&min=${handMin}&max=${handMax}`);
      sendEspAlarmCommand(`/sweep?id=2&state=on&min=${dirMin}&max=${dirMax}`);
      return;
    }

    const runServoCycle = (id, minDeg, maxDeg) => {
      let goMax = true;
      const tick = () => {
        if (!activeRingingAlarm) return;
        const target = goMax ? maxDeg : minDeg;
        goMax = !goMax;
        sendEspAlarmCommand(`/servo?id=${id}&angle=${target}`);
        const waitMs = Math.max(450, Math.max(10, maxDeg - minDeg) * 10 + 180);
        alarmSweepTimers[id] = setTimeout(tick, waitMs);
      };
      tick();
    };
    runServoCycle(1, handMin, handMax);
    runServoCycle(2, dirMin, dirMax);
  }

  // DOM References
  const headerTitle = document.getElementById("headerTitle");
  const menuBtn = document.getElementById("menuBtn");
  const dropdownMenu = document.getElementById("dropdownMenu");
  const alarmStatusText = document.getElementById("alarmStatusText");
  const alarmList = document.getElementById("alarmList");
  const emptyAlarms = document.getElementById("emptyAlarms");
  const addAlarmBtn = document.getElementById("addAlarmBtn");

  // Sheet DOM
  const sheetBackdrop = document.getElementById("alarmSheetBackdrop");
  const sheetTitle = document.getElementById("sheetTitle");
  const sheetCancelBtn = document.getElementById("sheetCancelBtn");
  const sheetSaveBtn = document.getElementById("sheetSaveBtn");
  const pickerHourEl = document.getElementById("pickerHour");
  const pickerMinuteEl = document.getElementById("pickerMinute");
  const btnAM = document.getElementById("btnAM");
  const btnPM = document.getElementById("btnPM");
  const quickPlusOneMin = document.getElementById("quickPlusOneMin");
  const quickRingPreview = document.getElementById("quickRingPreview");
  const modeRepeatBtn = document.getElementById("modeRepeatBtn");
  const modeCustomizeBtn = document.getElementById("modeCustomizeBtn");
  const repeatDaysRow = document.getElementById("repeatDaysRow");
  const repeatSummary = document.getElementById("repeatSummary");
  const alarmLabelInput = document.getElementById("alarmLabelInput");
  const alarmToneSelect = document.getElementById("alarmToneSelect");
  const alarmSnoozeInput = document.getElementById("alarmSnoozeInput");
  const sheetDeleteWrap = document.getElementById("sheetDeleteWrap");
  const sheetDeleteBtn = document.getElementById("sheetDeleteBtn");

  // Ring Overlay DOM
  const ringOverlay = document.getElementById("ringOverlay");
  const ringTag = document.getElementById("ringTag");
  const ringTime = document.getElementById("ringTime");
  const ringLabel = document.getElementById("ringLabel");
  const ringSnoozeBtn = document.getElementById("ringSnoozeBtn");
  const ringDismissBtn = document.getElementById("ringDismissBtn");
  const toastEl = document.getElementById("toast");

  // ---------------- Web Audio Ringtone Synthesizer ----------------
  class RingtoneEngine {
    constructor() {
      this.ctx = null;
      this.loopTimer = null;
      this.isPlaying = false;
    }

    ensureContext() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          this.ctx = new AudioCtx();
        }
      }
      if (this.ctx && this.ctx.state === "suspended") {
        this.ctx.resume().catch(() => {});
      }
      return this.ctx;
    }

    playToneBurst(tone = "classic") {
      const ctx = this.ensureContext();
      if (!ctx) return;

      const now = ctx.currentTime;

      if (tone === "classic") {
        [0, 0.22, 0.44].forEach((offset) => {
          this.beep(ctx, now + offset, 880, 0.14, "sine", 0.22);
          this.beep(ctx, now + offset, 1320, 0.14, "triangle", 0.09);
        });
      } else if (tone === "chime") {
        const notes = [523.25, 659.25, 783.99, 1046.5];
        notes.forEach((freq, idx) => {
          this.beep(ctx, now + idx * 0.18, freq, 0.42, "sine", 0.18);
        });
      } else if (tone === "digital") {
        [0, 0.14, 0.28, 0.52, 0.66].forEach((offset) => {
          this.beep(ctx, now + offset, 1560, 0.08, "square", 0.08);
        });
      } else if (tone === "sonar") {
        this.beep(ctx, now, 440, 0.55, "sine", 0.24);
        this.beep(ctx, now + 0.62, 554.37, 0.6, "sine", 0.18);
      }
    }

    beep(ctx, startTime, freq, duration, type, peakGain) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, startTime);

      gain.gain.setValueAtTime(0.0001, startTime);
      gain.gain.exponentialRampToValueAtTime(peakGain, startTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start(startTime);
      osc.stop(startTime + duration + 0.03);
    }

    startLoop(tone = "classic") {
      this.stop();
      this.isPlaying = true;
      this.playToneBurst(tone);
      this.loopTimer = setInterval(() => {
        if (this.isPlaying) {
          this.playToneBurst(tone);
        }
      }, 1600);
    }

    stop() {
      this.isPlaying = false;
      if (this.loopTimer) {
        clearInterval(this.loopTimer);
        this.loopTimer = null;
      }
    }
  }

  const ringtone = new RingtoneEngine();

  // ---------------- Persistence ----------------
  function loadAlarms() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return parsed;
      }
    } catch (_) {
      // ignore storage errors
    }
    return DEFAULT_ALARMS.map((a) => ({ ...a }));
  }

  function saveAlarms() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(alarms));
    } catch (_) {
      // ignore storage errors
    }
    syncNativeAlarms();
  }

  // ---------------- Time Helpers ----------------
  function to12Hour(hour24) {
    const period = hour24 >= 12 ? "PM" : "AM";
    let h12 = hour24 % 12;
    if (h12 === 0) h12 = 12;
    return { h12, period };
  }

  function to24Hour(hour12, period) {
    if (period === "AM") {
      return hour12 === 12 ? 0 : hour12;
    }
    return hour12 === 12 ? 12 : hour12 + 12;
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function isWeekdaysOnly(days) {
    if (!days || days.length !== 5) return false;
    return [...days].sort((a, b) => a - b).join(",") === "1,2,3,4,5";
  }

  function formatRepeatText(days) {
    if (!days || days.length === 0) return "Once";
    if (days.length === 7) return "Every day";
    const sorted = [...days].sort((a, b) => a - b);
    if (sorted.join(",") === "1,2,3,4,5") return "Weekdays (Mon–Fri)";
    if (sorted.join(",") === "0,6") return "Weekends";
    return sorted.map((d) => DAY_NAMES[d]).join(", ");
  }

  function getNextTriggerDate(alarm, now = new Date()) {
    const candidate = new Date(now);
    candidate.setSeconds(0, 0);
    candidate.setHours(alarm.hour24, alarm.minute, 0, 0);

    if (!alarm.days || alarm.days.length === 0) {
      if (candidate <= now) {
        candidate.setDate(candidate.getDate() + 1);
      }
      return candidate;
    }

    for (let offset = 0; offset < 8; offset++) {
      const check = new Date(candidate);
      check.setDate(candidate.getDate() + offset);
      if (alarm.days.includes(check.getDay()) && check > now) {
        return check;
      }
    }
    return candidate;
  }

  function formatDurationDiff(ms) {
    const totalMinutes = Math.ceil(ms / 60000);
    if (totalMinutes <= 1) return "less than 1 min";
    const days = Math.floor(totalMinutes / (60 * 24));
    const hours = Math.floor((totalMinutes % (60 * 24)) / 60);
    const mins = totalMinutes % 60;

    const parts = [];
    if (days > 0) parts.push(`${days} ${days === 1 ? "day" : "days"}`);
    if (hours > 0) parts.push(`${hours} ${hours === 1 ? "hr" : "hrs"}`);
    if (mins > 0 && days === 0) parts.push(`${mins} ${mins === 1 ? "min" : "mins"}`);
    return parts.join(" ");
  }

  function updateStatusBanner() {
    const now = new Date();
    const enabledAlarms = alarms.filter((a) => a.enabled);

    if (enabledAlarms.length === 0 && snoozeQueue.length === 0) {
      alarmStatusText.textContent = "All alarms off";
      alarmStatusText.classList.remove("has-active");
      return;
    }

    let soonestMs = Infinity;
    enabledAlarms.forEach((alarm) => {
      const next = getNextTriggerDate(alarm, now);
      const diff = next.getTime() - now.getTime();
      if (diff < soonestMs) soonestMs = diff;
    });

    snoozeQueue.forEach((item) => {
      const diff = item.triggerAt - now.getTime();
      if (diff > 0 && diff < soonestMs) soonestMs = diff;
    });

    if (soonestMs === Infinity) {
      alarmStatusText.textContent = "All alarms off";
      alarmStatusText.classList.remove("has-active");
    } else {
      alarmStatusText.textContent = `Alarm in ${formatDurationDiff(soonestMs)}`;
      alarmStatusText.classList.add("has-active");
    }
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      toastEl.classList.remove("show");
    }, 2600);
  }

  // ---------------- Alarm List Rendering ----------------
  function renderAlarms() {
    alarms.sort((a, b) => a.hour24 * 60 + a.minute - (b.hour24 * 60 + b.minute));
    alarmList.innerHTML = "";

    if (alarms.length === 0) {
      emptyAlarms.hidden = false;
    } else {
      emptyAlarms.hidden = true;
    }

    alarms.forEach((alarm) => {
      const { h12, period } = to12Hour(alarm.hour24);
      const repeatText = formatRepeatText(alarm.days);
      const metaText = alarm.label ? `${alarm.label} · ${repeatText}` : repeatText;

      const card = document.createElement("div");
      card.className = `alarm-card${alarm.enabled ? " enabled" : ""}`;
      card.setAttribute("role", "listitem");
      card.dataset.id = alarm.id;

      card.innerHTML = `
        <div class="alarm-info">
          <div class="alarm-time-row">
            <span class="alarm-time-digits">${h12}:${pad2(alarm.minute)}</span>
            <span class="alarm-ampm">${period}</span>
          </div>
          <div class="alarm-meta">${escapeHtml(metaText)}</div>
        </div>
        <label class="toggle-switch" aria-label="Toggle ${h12}:${pad2(alarm.minute)} ${period} alarm">
          <input type="checkbox" ${alarm.enabled ? "checked" : ""} />
          <span class="toggle-track"><span class="toggle-thumb"></span></span>
        </label>
      `;

      const checkbox = card.querySelector('input[type="checkbox"]');
      const toggleLabel = card.querySelector(".toggle-switch");

      toggleLabel.addEventListener("click", (e) => {
        e.stopPropagation();
      });

      checkbox.addEventListener("change", () => {
        ringtone.ensureContext();
        alarm.enabled = checkbox.checked;
        if (!alarm.enabled) {
          snoozeQueue = snoozeQueue.filter((s) => s.alarmId !== alarm.id);
        } else {
          const next = getNextTriggerDate(alarm);
          showToast(`Alarm set for ${formatDurationDiff(next.getTime() - Date.now())} from now`);
        }
        saveAlarms();
        renderAlarms();
      });

      card.addEventListener("click", () => {
        openSheet(alarm);
      });

      alarmList.appendChild(card);
    });

    updateStatusBanner();
  }

  function escapeHtml(str) {
    return str
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---------------- Set / Edit Sheet ----------------
  function openSheet(alarm = null) {
    ringtone.ensureContext();
    if (alarm) {
      editingId = alarm.id;
      const { h12, period } = to12Hour(alarm.hour24);
      pickerHour12 = h12;
      pickerMinute = alarm.minute;
      pickerPeriod = period;
      pickerDays = [...(alarm.days || [])];
      pickerMode = isWeekdaysOnly(pickerDays) ? "repeat" : "customize";
      alarmLabelInput.value = alarm.label || "";
      alarmToneSelect.value = alarm.tone || "classic";
      alarmSnoozeInput.checked = alarm.snooze !== false;
      sheetTitle.textContent = "Edit alarm";
      sheetDeleteWrap.hidden = false;
    } else {
      editingId = null;
      const now = new Date();
      const { h12, period } = to12Hour(now.getHours());
      pickerHour12 = h12;
      pickerMinute = now.getMinutes();
      pickerPeriod = period;
      pickerDays = [];
      pickerMode = "customize";
      alarmLabelInput.value = "";
      alarmToneSelect.value = "classic";
      alarmSnoozeInput.checked = true;
      sheetTitle.textContent = "Set alarm";
      sheetDeleteWrap.hidden = true;
    }

    syncPickerUI();
    sheetBackdrop.hidden = false;
  }

  function closeSheet() {
    sheetBackdrop.hidden = true;
  }

  function syncPickerUI() {
    pickerHourEl.textContent = pad2(pickerHour12);
    pickerMinuteEl.textContent = pad2(pickerMinute);
    btnAM.classList.toggle("active", pickerPeriod === "AM");
    btnPM.classList.toggle("active", pickerPeriod === "PM");

    const isRepeatMode = pickerMode === "repeat";
    modeRepeatBtn.classList.toggle("active", isRepeatMode);
    modeRepeatBtn.setAttribute("aria-checked", String(isRepeatMode));
    modeCustomizeBtn.classList.toggle("active", !isRepeatMode);
    modeCustomizeBtn.setAttribute("aria-checked", String(!isRepeatMode));
    repeatDaysRow.classList.toggle("locked", isRepeatMode);

    repeatDaysRow.querySelectorAll(".day-pill").forEach((btn) => {
      const day = Number(btn.dataset.day);
      btn.classList.toggle("selected", pickerDays.includes(day));
    });

    if (isRepeatMode) {
      repeatSummary.textContent = "Weekdays · Mon–Fri (excludes Sun & Sat)";
    } else if (pickerDays.length === 0) {
      repeatSummary.textContent = "Once · Tap days above to customize";
    } else {
      repeatSummary.textContent = formatRepeatText(pickerDays);
    }
  }

  document.querySelectorAll(".step-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.target;
      const dir = Number(btn.dataset.dir);
      if (target === "hour") {
        pickerHour12 = ((pickerHour12 - 1 + dir + 12) % 12) + 1;
      } else {
        pickerMinute = (pickerMinute + dir + 60) % 60;
      }
      syncPickerUI();
    });
  });

  [btnAM, btnPM].forEach((btn) => {
    btn.addEventListener("click", () => {
      pickerPeriod = btn.dataset.period;
      syncPickerUI();
    });
  });

  modeRepeatBtn.addEventListener("click", () => {
    pickerMode = "repeat";
    pickerDays = [...WEEKDAY_DAYS];
    syncPickerUI();
  });

  modeCustomizeBtn.addEventListener("click", () => {
    pickerMode = "customize";
    syncPickerUI();
  });

  repeatDaysRow.querySelectorAll(".day-pill").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (pickerMode === "repeat") {
        showToast("Tap Customize to edit individual days");
        return;
      }
      const day = Number(btn.dataset.day);
      if (pickerDays.includes(day)) {
        pickerDays = pickerDays.filter((d) => d !== day);
      } else {
        pickerDays.push(day);
      }
      syncPickerUI();
    });
  });

  quickPlusOneMin.addEventListener("click", () => {
    const plusOne = new Date(Date.now() + 60000);
    const { h12, period } = to12Hour(plusOne.getHours());
    pickerHour12 = h12;
    pickerMinute = plusOne.getMinutes();
    pickerPeriod = period;
    syncPickerUI();
    showToast("Time set to 1 minute from now");
  });

  quickRingPreview.addEventListener("click", () => {
    ringtone.playToneBurst(alarmToneSelect.value);
  });

  sheetCancelBtn.addEventListener("click", closeSheet);
  sheetBackdrop.addEventListener("click", (e) => {
    if (e.target === sheetBackdrop) closeSheet();
  });

  sheetSaveBtn.addEventListener("click", () => {
    const hour24 = to24Hour(pickerHour12, pickerPeriod);
    const label = alarmLabelInput.value.trim();
    const tone = alarmToneSelect.value;
    const snooze = alarmSnoozeInput.checked;

    let savedAlarm;
    if (editingId) {
      savedAlarm = alarms.find((a) => a.id === editingId);
      if (savedAlarm) {
        savedAlarm.hour24 = hour24;
        savedAlarm.minute = pickerMinute;
        savedAlarm.days = [...pickerDays];
        savedAlarm.label = label;
        savedAlarm.tone = tone;
        savedAlarm.snooze = snooze;
        savedAlarm.enabled = true;
      }
    } else {
      savedAlarm = {
        id: "a_" + Date.now(),
        hour24,
        minute: pickerMinute,
        days: [...pickerDays],
        label,
        tone,
        snooze,
        enabled: true
      };
      alarms.push(savedAlarm);
    }

    saveAlarms();
    renderAlarms();
    closeSheet();

    if (savedAlarm) {
      const next = getNextTriggerDate(savedAlarm);
      showToast(`Alarm set for ${formatDurationDiff(next.getTime() - Date.now())} from now`);
    }
  });

  sheetDeleteBtn.addEventListener("click", () => {
    if (!editingId) return;
    alarms = alarms.filter((a) => a.id !== editingId);
    snoozeQueue = snoozeQueue.filter((s) => s.alarmId !== editingId);
    saveAlarms();
    renderAlarms();
    closeSheet();
    showToast("Alarm deleted");
  });

  // ---------------- Ringing Overlay ----------------
  function triggerAlarmRing(alarm, isSnooze = false, options = {}) {
    if (activeRingingAlarm) return;
    activeRingingAlarm = alarm;

    const { h12, period } = to12Hour(alarm.hour24);
    ringTag.textContent = isSnooze ? "SNOOZED ALARM" : "ALARM";
    ringTime.innerHTML = `${h12}:${pad2(alarm.minute)} <span class="ring-ampm">${period}</span>`;
    ringLabel.textContent = alarm.label || "Alarm";
    ringSnoozeBtn.hidden = alarm.snooze === false;

    ringOverlay.hidden = false;

    const nativePlugin = getNativeAlarmPlugin();
    if (nativePlugin) {
      if (!options.fromNative) {
        nativePlugin.startNativeAlarm({
          id: alarm.id || "alarm",
          label: alarm.label || "Alarm",
          snooze: alarm.snooze !== false,
          isSnooze,
          audioEnabled: true
        }).catch(() => {});
      }
      return;
    }

    ringtone.startLoop(alarm.tone || "classic");

    if (robotAlarmSync) {
      const cfg = getEspConfig();
      startAlarmRobotSweep(cfg.handMin, cfg.handMax, cfg.dirMin, cfg.dirMax);
    }
    if (robotAlarmWater) {
      const cfg = getEspConfig();
      sendEspAlarmCommand(`/water?state=on&on=${encodeURIComponent(cfg.waterOn)}&off=${encodeURIComponent(cfg.waterOff)}`);
    }
  }

  function stopRinging(mode = "dismiss", fromNative = false) {
    ringtone.stop();
    ringOverlay.hidden = true;
    activeRingingAlarm = null;
    stopAlarmSoftwareSweeps();

    const nativePlugin = getNativeAlarmPlugin();
    if (nativePlugin) {
      if (!fromNative) {
        if (mode === "snooze") {
          nativePlugin.snoozeActiveAlarm().catch(() => {});
        } else {
          nativePlugin.dismissActiveAlarm().catch(() => {});
        }
      }
      return;
    }

    if (robotAlarmSync) {
      sendEspAlarmCommand("/sweep?id=1&state=off");
      sendEspAlarmCommand("/sweep?id=2&state=off");
      sendEspAlarmCommand("/home?id=1");
      sendEspAlarmCommand("/home?id=2");
    }
    if (robotAlarmWater) {
      sendEspAlarmCommand("/water?state=off");
      sendEspAlarmCommand("/pump?state=off");
    }
  }

  ringDismissBtn.addEventListener("click", () => {
    if (activeRingingAlarm && (!activeRingingAlarm.days || activeRingingAlarm.days.length === 0)) {
      const found = alarms.find((a) => a.id === activeRingingAlarm.id);
      if (found) found.enabled = false;
      saveAlarms();
      renderAlarms();
    }
    stopRinging("dismiss", false);
  });

  ringSnoozeBtn.addEventListener("click", () => {
    if (!activeRingingAlarm) return;
    const snoozed = activeRingingAlarm;
    if (!getNativeAlarmPlugin()) {
      snoozeQueue.push({
        alarmId: snoozed.id,
        alarmSnapshot: { ...snoozed },
        triggerAt: Date.now() + 5 * 60 * 1000
      });
    }
    stopRinging("snooze", false);
    updateStatusBanner();
    showToast("Snoozed for 5 minutes");
  });

  // ---------------- Scheduler Loop ----------------
  setInterval(() => {
    const now = new Date();
    const minuteKey = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}:${now.getMinutes()}`;

    // Check snooze queue first
    const dueSnoozeIdx = snoozeQueue.findIndex((s) => now.getTime() >= s.triggerAt);
    if (dueSnoozeIdx !== -1 && !activeRingingAlarm) {
      const [due] = snoozeQueue.splice(dueSnoozeIdx, 1);
      triggerAlarmRing(due.alarmSnapshot, true);
    }

    // Check scheduled alarms at the top of the minute
    if (minuteKey !== lastFiredKey && !activeRingingAlarm) {
      const h = now.getHours();
      const m = now.getMinutes();
      const d = now.getDay();

      const match = alarms.find((alarm) => {
        if (!alarm.enabled) return false;
        if (alarm.hour24 !== h || alarm.minute !== m) return false;
        if (!alarm.days || alarm.days.length === 0) return true;
        return alarm.days.includes(d);
      });

      if (match) {
        lastFiredKey = minuteKey;
        triggerAlarmRing(match, false);
      }
    }

    updateStatusBanner();
  }, 1000);

  // ---------------- Header Menu & FAB ----------------
  addAlarmBtn.addEventListener("click", () => openSheet(null));

  menuBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = !dropdownMenu.hidden;
    dropdownMenu.hidden = open;
    menuBtn.setAttribute("aria-expanded", String(!open));
  });

  document.addEventListener("click", () => {
    if (!dropdownMenu.hidden) {
      dropdownMenu.hidden = true;
      menuBtn.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("menuTestRing").addEventListener("click", () => {
    ringtone.ensureContext();
    const sample = alarms.find((a) => a.enabled) || alarms[1] || {
      id: "test",
      hour24: new Date().getHours(),
      minute: new Date().getMinutes(),
      days: [],
      label: "Test Alarm",
      tone: "classic",
      snooze: true
    };
    triggerAlarmRing(sample, false);
  });

  const menuToggleRobotSync = document.getElementById("menuToggleRobotSync");
  const menuToggleRobotWater = document.getElementById("menuToggleRobotWater");

  function syncRobotMenuLabels() {
    if (menuToggleRobotSync) {
      menuToggleRobotSync.textContent = `Robot sweep on alarm: ${robotAlarmSync ? "ON" : "OFF"}`;
    }
    if (menuToggleRobotWater) {
      menuToggleRobotWater.textContent = `Auto water on alarm: ${robotAlarmWater ? "ON" : "OFF"}`;
    }
  }

  syncRobotMenuLabels();

  if (menuToggleRobotSync) {
    menuToggleRobotSync.addEventListener("click", () => {
      robotAlarmSync = !robotAlarmSync;
      saveBoolPref(ESP_ALARM_SYNC_KEY, robotAlarmSync);
      syncRobotMenuLabels();
      syncNativeAlarms();
      showToast(`Robot sweep on alarm ${robotAlarmSync ? "enabled" : "disabled"}`);
    });
  }

  if (menuToggleRobotWater) {
    menuToggleRobotWater.addEventListener("click", () => {
      robotAlarmWater = !robotAlarmWater;
      saveBoolPref(ESP_ALARM_WATER_KEY, robotAlarmWater);
      syncRobotMenuLabels();
      syncNativeAlarms();
      showToast(`Water spray on alarm ${robotAlarmWater ? "enabled" : "disabled"}`);
    });
  }

  document.getElementById("menuTurnAllOff").addEventListener("click", () => {
    alarms.forEach((a) => (a.enabled = false));
    snoozeQueue = [];
    saveAlarms();
    renderAlarms();
    showToast("All alarms turned off");
  });

  document.getElementById("menuResetDefaults").addEventListener("click", () => {
    alarms = DEFAULT_ALARMS.map((a) => ({ ...a }));
    snoozeQueue = [];
    saveAlarms();
    renderAlarms();
    showToast("Sample alarms restored");
  });

  // ---------------- Bottom Nav Tabs ----------------
  const navItems = document.querySelectorAll(".nav-item");
  const tabPanels = document.querySelectorAll(".tab-panel");
  const tabTitles = {
    alarm: "Alarm",
    world: "World Clock",
    stopwatch: "Stopwatch",
    timer: "Timer"
  };

  navItems.forEach((item) => {
    item.addEventListener("click", () => {
      const tab = item.dataset.tab;
      navItems.forEach((n) => {
        n.classList.toggle("active", n === item);
        if (n === item) n.setAttribute("aria-current", "page");
        else n.removeAttribute("aria-current");
      });

      tabPanels.forEach((panel) => {
        const match = panel.id === `tab-${tab}`;
        panel.classList.toggle("active", match);
        panel.hidden = !match;
      });

      headerTitle.textContent = tabTitles[tab];
      addAlarmBtn.classList.toggle("hidden-fab", tab !== "alarm");
    });
  });

  // ---------------- World Clock Tab ----------------
  const WORLD_CITIES = [
    { city: "London", zone: "Europe/London" },
    { city: "New York", zone: "America/New_York" },
    { city: "Tokyo", zone: "Asia/Tokyo" },
    { city: "Dubai", zone: "Asia/Dubai" }
  ];

  function updateWorldClock() {
    const now = new Date();
    const localEl = document.getElementById("worldLocalTime");
    const dateEl = document.getElementById("worldLocalDate");
    const listEl = document.getElementById("worldClockList");

    localEl.textContent = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    dateEl.textContent = now.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });

    listEl.innerHTML = WORLD_CITIES.map((c) => {
      const timeStr = now.toLocaleTimeString([], { timeZone: c.zone, hour: "numeric", minute: "2-digit" });
      const [digits, ampm] = timeStr.split(" ");
      return `
        <div class="alarm-card enabled">
          <div class="alarm-info">
            <div class="alarm-meta" style="font-size:16px;color:#efefef;">${c.city}</div>
            <div class="alarm-meta">${c.zone.replace("_", " ")}</div>
          </div>
          <div class="alarm-time-row">
            <span class="alarm-time-digits" style="font-size:26px;">${digits}</span>
            ${ampm ? `<span class="alarm-ampm">${ampm}</span>` : ""}
          </div>
        </div>
      `;
    }).join("");
  }
  setInterval(updateWorldClock, 1000);
  updateWorldClock();

  // ---------------- Stopwatch Tab ----------------
  let swRunning = false;
  let swElapsed = 0;
  let swStartTs = 0;
  let swRaf = null;
  let swLaps = [];

  const swDisplay = document.getElementById("stopwatchDisplay");
  const swStartBtn = document.getElementById("swStartBtn");
  const swLapBtn = document.getElementById("swLapBtn");
  const swLapList = document.getElementById("swLapList");

  function renderStopwatch(ms) {
    const totalCs = Math.floor(ms / 10);
    const cs = totalCs % 100;
    const totalSec = Math.floor(totalCs / 100);
    const s = totalSec % 60;
    const m = Math.floor(totalSec / 60);
    swDisplay.innerHTML = `${pad2(m)}:${pad2(s)}<span class="ms">.${pad2(cs)}</span>`;
  }

  function swTick() {
    if (!swRunning) return;
    renderStopwatch(swElapsed + (performance.now() - swStartTs));
    swRaf = requestAnimationFrame(swTick);
  }

  swStartBtn.addEventListener("click", () => {
    if (!swRunning) {
      swRunning = true;
      swStartTs = performance.now();
      swStartBtn.textContent = "Pause";
      swLapBtn.textContent = "Lap";
      swLapBtn.disabled = false;
      swTick();
    } else {
      swRunning = false;
      swElapsed += performance.now() - swStartTs;
      cancelAnimationFrame(swRaf);
      swStartBtn.textContent = "Resume";
      swLapBtn.textContent = "Reset";
    }
  });

  swLapBtn.addEventListener("click", () => {
    if (swRunning) {
      const current = swElapsed + (performance.now() - swStartTs);
      swLaps.unshift(current);
      swLapList.innerHTML = swLaps
        .map((val, i) => {
          const totalCs = Math.floor(val / 10);
          const cs = pad2(totalCs % 100);
          const s = pad2(Math.floor(totalCs / 100) % 60);
          const m = pad2(Math.floor(totalCs / 6000));
          return `<div class="lap-item"><span>Lap ${swLaps.length - i}</span><span>${m}:${s}.${cs}</span></div>`;
        })
        .join("");
    } else {
      swElapsed = 0;
      swLaps = [];
      swLapList.innerHTML = "";
      swStartBtn.textContent = "Start";
      swLapBtn.textContent = "Lap";
      swLapBtn.disabled = true;
      renderStopwatch(0);
    }
  });

  // ---------------- Timer Tab ----------------
  let timerTotalSec = 5 * 60;
  let timerRemaining = timerTotalSec;
  let timerInterval = null;

  const timerDisplay = document.getElementById("timerDisplay");
  const timerStartBtn = document.getElementById("timerStartBtn");
  const timerResetBtn = document.getElementById("timerResetBtn");
  const timerPresetBtns = document.querySelectorAll(".timer-presets .chip-btn");

  function renderTimer() {
    const m = Math.floor(timerRemaining / 60);
    const s = timerRemaining % 60;
    timerDisplay.textContent = `${pad2(m)}:${pad2(s)}`;
  }

  timerPresetBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
      if (timerInterval) return;
      timerPresetBtns.forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      timerTotalSec = Number(btn.dataset.minutes) * 60;
      timerRemaining = timerTotalSec;
      renderTimer();
    });
  });

  timerStartBtn.addEventListener("click", () => {
    ringtone.ensureContext();
    if (timerInterval) {
      clearInterval(timerInterval);
      timerInterval = null;
      timerStartBtn.textContent = "Resume";
      return;
    }

    if (timerRemaining <= 0) timerRemaining = timerTotalSec;
    timerStartBtn.textContent = "Pause";
    timerInterval = setInterval(() => {
      timerRemaining -= 1;
      renderTimer();
      if (timerRemaining <= 0) {
        clearInterval(timerInterval);
        timerInterval = null;
        timerStartBtn.textContent = "Start";
        triggerAlarmRing(
          {
            id: "timer_done",
            hour24: new Date().getHours(),
            minute: new Date().getMinutes(),
            days: [],
            label: "Timer Finished",
            tone: "chime",
            snooze: false
          },
          false
        );
      }
    }, 1000);
  });

  timerResetBtn.addEventListener("click", () => {
    clearInterval(timerInterval);
    timerInterval = null;
    timerRemaining = timerTotalSec;
    timerStartBtn.textContent = "Start";
    renderTimer();
  });

  async function syncFromNativeState() {
    const nativePlugin = getNativeAlarmPlugin();
    if (!nativePlugin) return;
    try {
      const state = await nativePlugin.getActiveAlarmState();
      if (state && state.lastDismissedId) {
        const found = alarms.find((a) => a.id === state.lastDismissedId);
        if (found && (!found.days || found.days.length === 0)) {
          found.enabled = false;
          localStorage.setItem(STORAGE_KEY, JSON.stringify(alarms));
          renderAlarms();
        }
      }
      if (state && state.active && !activeRingingAlarm) {
        const match = alarms.find((a) => a.id === state.id) || {
          id: state.id || "native_alarm",
          hour24: new Date().getHours(),
          minute: new Date().getMinutes(),
          days: [],
          label: state.label || "Alarm",
          tone: "classic",
          snooze: state.snooze !== false
        };
        triggerAlarmRing(match, Boolean(state.isSnooze), { fromNative: true });
      }
    } catch (_) {}
  }

  function initNativeAlarms() {
    const nativePlugin = getNativeAlarmPlugin();
    if (!nativePlugin) return;

    nativePlugin.requestAlarmPermissions().catch(() => {});
    syncNativeAlarms();
    syncFromNativeState();

    nativePlugin.addListener("alarmRing", (data) => {
      const match = alarms.find((a) => a.id === data.id) || {
        id: data.id || "native_alarm",
        hour24: new Date().getHours(),
        minute: new Date().getMinutes(),
        days: [],
        label: data.label || "Alarm",
        tone: "classic",
        snooze: true
      };
      triggerAlarmRing(match, Boolean(data.isSnooze), { fromNative: true });
    });

    nativePlugin.addListener("alarmDismissed", (data) => {
      if (data && data.id) {
        const found = alarms.find((a) => a.id === data.id);
        if (found && (!found.days || found.days.length === 0)) {
          found.enabled = false;
          localStorage.setItem(STORAGE_KEY, JSON.stringify(alarms));
          renderAlarms();
        }
      }
      stopRinging("dismiss", true);
    });

    nativePlugin.addListener("alarmSnoozed", () => {
      stopRinging("snooze", true);
      showToast("Snoozed for 5 minutes");
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) syncFromNativeState();
    });
    window.addEventListener("focus", syncFromNativeState);
  }

  // Initial render
  renderAlarms();
  initNativeAlarms();
})();
