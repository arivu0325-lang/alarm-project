(() => {
  const ALARM_STORAGE_KEY = "duff_alarm_ui_v2";
  const HOST_IP_STORAGE_KEY = "duff_wifi_host_ip_v1";
  const ESP_IP_KEY = "duff_esp32_ip_v1";
  const DEFAULT_LOCAL_SERVER = "http://127.0.0.1:3000";

  // Clock & Alarm Summary DOM
  const timeEl = document.getElementById("homeLiveTime");
  const dateEl = document.getElementById("homeLiveDate");
  const summaryEl = document.getElementById("homeAlarmSummary");
  const controllerSummaryEl = document.getElementById("homeControllerSummary");

  // Wi-Fi Panel DOM
  const wifiOpenBtn = document.getElementById("wifiOpenBtn");
  const wifiBtnLabel = document.getElementById("wifiBtnLabel");
  const wifiSheetBackdrop = document.getElementById("wifiSheetBackdrop");
  const wifiCloseBtn = document.getElementById("wifiCloseBtn");
  const wifiPowerToggle = document.getElementById("wifiPowerToggle");
  const wifiCurrentWrap = document.getElementById("wifiCurrentWrap");
  const wifiCurrentCard = document.getElementById("wifiCurrentCard");
  const wifiListWrap = document.getElementById("wifiListWrap");
  const wifiNetworkList = document.getElementById("wifiNetworkList");
  const wifiOffState = document.getElementById("wifiOffState");
  const wifiMoreBtn = document.getElementById("wifiMoreBtn");
  const wifiMoreDrawer = document.getElementById("wifiMoreDrawer");
  const wifiServerIpInput = document.getElementById("wifiServerIpInput");
  const wifiServerIpBtn = document.getElementById("wifiServerIpBtn");
  const wifiCustomSsidInput = document.getElementById("wifiCustomSsidInput");
  const wifiPasswordInput = document.getElementById("wifiPasswordInput");
  const wifiStaticIpInput = document.getElementById("wifiStaticIpInput");
  const wifiGatewayInput = document.getElementById("wifiGatewayInput");
  const wifiOtherCancel = document.getElementById("wifiOtherCancel");
  const wifiOtherSubmit = document.getElementById("wifiOtherSubmit");
  const wifiScanBtn = document.getElementById("wifiScanBtn");
  const wifiScanStatus = document.getElementById("wifiScanStatus");
  const toastEl = document.getElementById("toast");

  let wifiEnabled = true;
  let connectedSsid = null;
  let connectedSignal = 0;
  let connectedIp = null;
  let connectedGateway = null;
  let connectedSecured = true;
  let showConnectedInfo = false;
  let expandedSsid = null;
  let inlinePassword = "";
  let availableNetworks = [];
  let scanError = "";
  let isScanning = false;
  let isConnecting = false;
  let espReachable = false;
  let espProbeInFlight = false;
  let autoTriedRobotWifi = false;
  let toastTimeout = null;
  let customHostBaseUrl = loadSavedHostUrl();

  function loadSavedHostUrl() {
    try {
      return localStorage.getItem(HOST_IP_STORAGE_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function normalizeHostUrl(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
    try {
      const parsed = new URL(withProto);
      if (!parsed.port) parsed.port = "3000";
      return parsed.origin;
    } catch (_) {
      return "";
    }
  }

  function hasElectronBridge() {
    return Boolean(window.electronWifi && typeof window.electronWifi.scan === "function");
  }

  function getCapacitorWifiPlugin() {
    if (window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.WifiNative) {
      return window.Capacitor.Plugins.WifiNative;
    }
    return null;
  }

  function getApiBase() {
    if (customHostBaseUrl) return customHostBaseUrl;
    if (window.location.protocol === "file:") return DEFAULT_LOCAL_SERVER;
    return "";
  }

  function needsTransport() {
    return false;
  }

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => {
      toastEl.classList.remove("show");
    }, 2800);
  }

  // ---------------- Clock & Alarm Summary ----------------
  function updateClock() {
    const now = new Date();
    timeEl.textContent = now.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    dateEl.textContent = now.toLocaleDateString([], { weekday: "long", month: "short", day: "numeric" });
  }

  function updateSummary() {
    try {
      const raw = localStorage.getItem(ALARM_STORAGE_KEY);
      if (!raw) return;
      const alarms = JSON.parse(raw);
      if (!Array.isArray(alarms)) return;
      const active = alarms.filter((a) => a.enabled).length;
      summaryEl.textContent =
        active > 0
          ? `${active} active ${active === 1 ? "alarm" : "alarms"} · ${alarms.length} total`
          : `${alarms.length} ${alarms.length === 1 ? "alarm" : "alarms"} · All off`;
    } catch (_) {
      // ignore
    }
  }

  // ---------------- Native / Electron / HTTP Wi-Fi Transport ----------------
  async function requestLocalApi(endpoint, options = {}) {
    const base = getApiBase();
    const attempt = async (targetBase) => {
      const res = await fetch(`${targetBase}${endpoint}`, options);
      const text = await res.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch (_) {
        throw new Error("Wi-Fi backend did not return JSON");
      }
      if (!res.ok || !data.ok) {
        throw new Error(data.error || "Wi-Fi request failed");
      }
      return data;
    };

    try {
      return await attempt(base);
    } catch (err) {
      // If opened from a static preview server (e.g. Live Server), fall back to http://127.0.0.1:3000
      if (!customHostBaseUrl && base === "" && window.location.origin !== DEFAULT_LOCAL_SERVER) {
        try {
          return await attempt(DEFAULT_LOCAL_SERVER);
        } catch (_) {
          // Fall through to helpful error below
        }
      }
      if (err && /failed to fetch|networkerror|load failed/i.test(err.message || "")) {
        throw new Error("Wi-Fi server not reachable. Start \"node server.js\" or set Host IP in More Wi-Fi settings.");
      }
      throw err;
    }
  }

  async function apiScanWifi() {
    if (customHostBaseUrl) {
      return requestLocalApi("/api/wifi/scan", { cache: "no-store" });
    }
    if (hasElectronBridge()) {
      return window.electronWifi.scan();
    }
    const capPlugin = getCapacitorWifiPlugin();
    if (capPlugin) {
      return capPlugin.scan();
    }
    return requestLocalApi("/api/wifi/scan", { cache: "no-store" });
  }

  async function apiConnectWifi(payload) {
    const postOpts = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    };
    if (customHostBaseUrl) {
      return requestLocalApi("/api/wifi/connect", postOpts);
    }
    if (hasElectronBridge()) {
      return window.electronWifi.connect(payload);
    }
    const capPlugin = getCapacitorWifiPlugin();
    if (capPlugin) {
      return capPlugin.connect(payload);
    }
    return requestLocalApi("/api/wifi/connect", postOpts);
  }

  async function apiDisconnectWifi() {
    const postOpts = { method: "POST" };
    if (customHostBaseUrl) {
      return requestLocalApi("/api/wifi/disconnect", postOpts);
    }
    if (hasElectronBridge()) {
      return window.electronWifi.disconnect();
    }
    const capPlugin = getCapacitorWifiPlugin();
    if (capPlugin) {
      return capPlugin.disconnect();
    }
    return requestLocalApi("/api/wifi/disconnect", postOpts);
  }

  // ---------------- Wi-Fi Icons ----------------
  function wifiGlyphHtml(level, secured) {
    const c1 = level >= 1 ? "currentColor" : "#444";
    const c2 = level >= 2 ? "currentColor" : "#444";
    const c3 = level >= 3 ? "currentColor" : "#444";
    return `
      <span class="wifi-glyph-wrap">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <path d="M2.5 8.5C8.1 3.8 15.9 3.8 21.5 8.5" stroke="${c3}" stroke-width="2" stroke-linecap="round" />
          <path d="M5.8 12.2C9.5 9 14.5 9 18.2 12.2" stroke="${c2}" stroke-width="2" stroke-linecap="round" />
          <path d="M9.3 15.8C10.9 14.4 13.1 14.4 14.7 15.8" stroke="${c1}" stroke-width="2" stroke-linecap="round" />
          <circle cx="12" cy="19" r="1.5" fill="currentColor" />
        </svg>
        ${
          secured
            ? `<span class="wifi-mini-lock" aria-hidden="true">
                <svg width="9" height="9" viewBox="0 0 24 24" fill="none">
                  <rect x="4" y="10" width="16" height="11" rx="2.5" fill="currentColor" />
                  <path d="M8 10V7C8 4.8 9.8 3 12 3C14.2 3 16 4.8 16 7V10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />
                </svg>
              </span>`
            : ""
        }
      </span>
    `;
  }

  function infoCircleSvg() {
    return `
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
        <circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7" />
        <path d="M12 11V16M12 8H12.01" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" />
      </svg>
    `;
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function renderWifiHeaderButton() {
    const isConnected = wifiEnabled && Boolean(connectedSsid);
    wifiOpenBtn.classList.toggle("connected", isConnected);
    wifiOpenBtn.classList.toggle("off", !wifiEnabled);

    if (!wifiEnabled) {
      wifiBtnLabel.textContent = "Wi-Fi Off";
    } else if (connectedSsid) {
      wifiBtnLabel.textContent = connectedSsid;
    } else {
      wifiBtnLabel.textContent = "Wi-Fi";
    }
  }

  function renderWifiPanel() {
    renderWifiHeaderButton();
    wifiPowerToggle.checked = wifiEnabled;
    wifiScanBtn.classList.toggle("spinning", isScanning);
    wifiScanStatus.textContent = isScanning ? "Scanning..." : "";

    if (!wifiServerIpInput.value) {
      if (customHostBaseUrl) {
        wifiServerIpInput.value = customHostBaseUrl.replace(/^https?:\/\//i, "");
      } else if (connectedIp) {
        wifiServerIpInput.value = `${connectedIp}:3000`;
      }
    }

    if (!wifiEnabled) {
      wifiCurrentWrap.hidden = true;
      wifiListWrap.hidden = true;
      wifiMoreDrawer.hidden = true;
      wifiOffState.hidden = false;
      return;
    }

    wifiOffState.hidden = true;
    wifiListWrap.hidden = false;

    // Connected network card (matching Windows 11 layout in black theme)
    if (connectedSsid) {
      const matched = availableNetworks.find((n) => n.ssid === connectedSsid);
      const isSecured = matched ? matched.secured : connectedSecured;
      const bars = matched ? matched.signal : connectedSignal >= 70 ? 3 : connectedSignal >= 40 ? 2 : 2;
      const pct = matched && matched.signalPct ? matched.signalPct : connectedSignal;

      wifiCurrentWrap.hidden = false;
      wifiCurrentCard.innerHTML = `
        <div class="wifi-conn-top">
          <div class="wifi-conn-left">
            ${wifiGlyphHtml(bars, isSecured)}
            <div style="min-width:0;">
              <div class="wifi-conn-ssid">${escapeHtml(connectedSsid)}</div>
              <div class="wifi-conn-sub">Connected, ${isSecured ? "secured" : "open"}</div>
            </div>
          </div>
          <button type="button" class="wifi-info-btn" id="wifiInfoBtn" aria-label="Network properties">
            ${infoCircleSvg()}
          </button>
        </div>
        ${
          showConnectedInfo
            ? `<div class="wifi-info-details">
                <div>IPv4 address: <strong>${escapeHtml(connectedIp || "Unavailable")}</strong></div>
                ${connectedGateway ? `<div>Gateway: <strong>${escapeHtml(connectedGateway)}</strong></div>` : ""}
                ${pct ? `<div>Signal strength: <strong>${pct}%</strong></div>` : ""}
              </div>`
            : ""
        }
        <div class="wifi-conn-actions">
          <button type="button" class="wifi-disconnect-btn" id="wifiDisconnectBtn">Disconnect</button>
        </div>
      `;

      document.getElementById("wifiInfoBtn").addEventListener("click", () => {
        showConnectedInfo = !showConnectedInfo;
        renderWifiPanel();
      });
      document.getElementById("wifiDisconnectBtn").addEventListener("click", disconnectWifi);
    } else {
      wifiCurrentWrap.hidden = true;
    }

    // Available real networks list (zero dummy networks)
    wifiNetworkList.innerHTML = "";
    const others = availableNetworks.filter((n) => n.ssid !== connectedSsid);

    if (scanError) {
      wifiNetworkList.innerHTML = `<div class="wifi-empty-note">${escapeHtml(scanError)}</div>`;
      return;
    }

    if (others.length === 0) {
      wifiNetworkList.innerHTML = `<div class="wifi-empty-note">${
        isScanning ? "Scanning original Wi-Fi & hotspot networks..." : "No other original hotspots found nearby"
      }</div>`;
      return;
    }

    others.forEach((net) => {
      const isExpanded = expandedSsid === net.ssid;
      const row = document.createElement("div");
      row.className = `wifi-item-row${isExpanded ? " expanded" : ""}`;

      row.innerHTML = `
        <button type="button" class="wifi-item-trigger">
          <span class="wifi-item-left">
            ${wifiGlyphHtml(net.signal, net.secured)}
            <span class="wifi-item-ssid">${escapeHtml(net.ssid)}</span>
          </span>
          ${net.signalPct ? `<span class="wifi-item-pct">${net.signalPct}%</span>` : ""}
        </button>
        ${
          isExpanded
            ? `<div class="wifi-inline-connect">
                <div class="wifi-inline-meta">${net.secured ? `Secured (${escapeHtml(net.auth || "WPA2")})` : "Open network"}${
                  net.saved ? " · Saved" : ""
                }</div>
                ${
                  net.secured
                    ? `<input type="password" class="dark-input full-width-input wifi-inline-pass" placeholder="${
                        net.saved ? "Saved profile (leave blank or enter password)" : "Enter the network security key"
                      }" value="${escapeHtml(inlinePassword)}" maxlength="64" />`
                    : ""
                }
                <div class="wifi-inline-actions">
                  <button type="button" class="wifi-inline-btn connect" ${isConnecting ? "disabled" : ""}>
                    ${isConnecting ? "Connecting..." : "Connect"}
                  </button>
                </div>
              </div>`
            : ""
        }
      `;

      const triggerBtn = row.querySelector(".wifi-item-trigger");
      triggerBtn.addEventListener("click", () => {
        if (expandedSsid === net.ssid) {
          expandedSsid = null;
          inlinePassword = "";
        } else {
          expandedSsid = net.ssid;
          inlinePassword = "";
        }
        renderWifiPanel();
        if (expandedSsid === net.ssid) {
          const passEl = row.parentElement.querySelector(".wifi-inline-pass");
          if (passEl) passEl.focus();
        }
      });

      if (isExpanded) {
        const passInput = row.querySelector(".wifi-inline-pass");
        if (passInput) {
          passInput.addEventListener("input", (e) => {
            inlinePassword = e.target.value;
          });
          passInput.addEventListener("keydown", (e) => {
            if (e.key === "Enter") {
              connectWifi(net.ssid, inlinePassword, net.secured, Boolean(net.saved));
            }
          });
        }

        const connectBtn = row.querySelector(".wifi-inline-btn.connect");
        connectBtn.addEventListener("click", () => {
          connectWifi(net.ssid, inlinePassword, net.secured, Boolean(net.saved));
        });
      }

      wifiNetworkList.appendChild(row);
    });
  }

  async function scanRealNetworks() {
    if (!wifiEnabled) return;
    isScanning = true;
    scanError = "";
    renderWifiPanel();

    if (needsTransport()) {
      isScanning = false;
      availableNetworks = [];
      connectedSsid = null;
      connectedIp = null;
      scanError =
        "No dummy networks shown. Start \"node server.js\" and open http://127.0.0.1:3000, or tap More Wi-Fi settings to enter your Host IP.";
      renderWifiPanel();
      return;
    }

    try {
      const data = await apiScanWifi();
      if (!data.ok) throw new Error(data.error || "Unable to scan Wi-Fi networks");

      if (data.wifiEnabled === false) {
        wifiEnabled = false;
        availableNetworks = [];
        connectedSsid = null;
        connectedIp = null;
      } else {
        connectedSsid = data.connectedSsid || null;
        connectedSignal = data.connectedSignal || 0;
        connectedIp = data.ipAddress || null;
        connectedGateway = data.gateway || null;
        availableNetworks = Array.isArray(data.networks) ? data.networks : [];
        const activeMatch = availableNetworks.find((n) => n.ssid === connectedSsid);
        connectedSecured = activeMatch ? activeMatch.secured : true;
        scanError = data.warning || "";

        // If disconnected and ROBOT AlARM hotspot is visible, auto-connect
        if (!connectedSsid && !autoTriedRobotWifi) {
          const robotNet = availableNetworks.find((n) => n.ssid === "ROBOT AlARM");
          if (robotNet) {
            autoTriedRobotWifi = true;
            connectWifi(robotNet.ssid, "12345678", robotNet.secured, Boolean(robotNet.saved));
          }
        }
      }
    } catch (err) {
      availableNetworks = [];
      scanError = err.message || "Could not scan nearby Wi-Fi networks";
    } finally {
      isScanning = false;
      renderWifiPanel();
    }
  }

  async function connectWifi(ssid, password, secured = true, saved = false, ipAddress = "", gateway = "") {
    if (needsTransport()) {
      showToast("Enter Host IP in More Wi-Fi settings first");
      return;
    }

    if (secured && !saved && !password) {
      showToast("Enter the Wi-Fi password");
      return;
    }

    isConnecting = true;
    renderWifiPanel();

    try {
      const payload = { ssid, secured };
      if (password) payload.password = password;
      if (ipAddress) payload.ipAddress = ipAddress;
      if (gateway) payload.gateway = gateway;

      const data = await apiConnectWifi(payload);
      if (!data.ok) throw new Error(data.error || "Connection failed");

      if (data.connectedSsid) {
        connectedSsid = data.connectedSsid;
        connectedSignal = data.connectedSignal || 0;
        connectedIp = data.ipAddress || connectedIp;
        showToast(connectedIp ? `Connected to ${connectedSsid} (${connectedIp})` : `Connected to ${connectedSsid}`);
      } else {
        showToast(data.message || `Connecting to ${ssid}...`);
      }
      expandedSsid = null;
      inlinePassword = "";
      wifiMoreDrawer.hidden = true;
      await scanRealNetworks();
    } catch (err) {
      showToast(err.message || "Failed to connect");
    } finally {
      isConnecting = false;
      renderWifiPanel();
    }
  }

  async function disconnectWifi() {
    if (needsTransport()) return;
    try {
      const data = await apiDisconnectWifi();
      if (!data.ok) throw new Error(data.error || "Disconnect failed");
      connectedSsid = null;
      connectedIp = null;
      showConnectedInfo = false;
      showToast("Disconnected");
      await scanRealNetworks();
    } catch (err) {
      showToast(err.message || "Failed to disconnect");
      renderWifiPanel();
    }
  }

  // ---------------- Event Listeners ----------------
  wifiOpenBtn.addEventListener("click", () => {
    renderWifiPanel();
    wifiSheetBackdrop.hidden = false;
    if (wifiEnabled) scanRealNetworks();
  });

  wifiCloseBtn.addEventListener("click", () => {
    expandedSsid = null;
    inlinePassword = "";
    wifiMoreDrawer.hidden = true;
    wifiSheetBackdrop.hidden = true;
  });

  wifiSheetBackdrop.addEventListener("click", (e) => {
    if (e.target === wifiSheetBackdrop) {
      expandedSsid = null;
      inlinePassword = "";
      wifiMoreDrawer.hidden = true;
      wifiSheetBackdrop.hidden = true;
    }
  });

  wifiScanBtn.addEventListener("click", scanRealNetworks);

  wifiPowerToggle.addEventListener("change", () => {
    wifiEnabled = wifiPowerToggle.checked;
    if (!wifiEnabled) {
      disconnectWifi();
    } else {
      scanRealNetworks();
    }
    renderWifiPanel();
  });

  wifiMoreBtn.addEventListener("click", () => {
    wifiMoreDrawer.hidden = !wifiMoreDrawer.hidden;
  });

  wifiOtherCancel.addEventListener("click", () => {
    wifiMoreDrawer.hidden = true;
  });

  wifiServerIpBtn.addEventListener("click", () => {
    const raw = wifiServerIpInput.value.trim();
    if (!raw) {
      customHostBaseUrl = "";
      try {
        localStorage.removeItem(HOST_IP_STORAGE_KEY);
      } catch (_) {}
      scanRealNetworks();
      return;
    }

    const normalized = normalizeHostUrl(raw);
    if (!normalized) {
      showToast("Enter a valid IP (e.g. 192.168.0.36:3000)");
      wifiServerIpInput.focus();
      return;
    }

    customHostBaseUrl = normalized;
    try {
      localStorage.setItem(HOST_IP_STORAGE_KEY, customHostBaseUrl);
    } catch (_) {}
    showToast(`Scanning via ${customHostBaseUrl}`);
    scanRealNetworks();
  });

  wifiOtherSubmit.addEventListener("click", () => {
    const ssid = wifiCustomSsidInput.value.trim();
    const pass = wifiPasswordInput.value;
    const staticIp = wifiStaticIpInput.value.trim();
    const gateway = wifiGatewayInput.value.trim();
    if (!ssid) {
      showToast("Enter a network SSID");
      wifiCustomSsidInput.focus();
      return;
    }
    connectWifi(ssid, pass, pass.length > 0, false, staticIp, gateway);
  });

  function syncNativeAlarmsOnStart() {
    const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.AlarmNative;
    if (!plugin || typeof plugin.syncAlarms !== "function") return;
    try {
      const alarmsJson = localStorage.getItem(ALARM_STORAGE_KEY) || "[]";
      let hasEnabled = false;
      try {
        const parsed = JSON.parse(alarmsJson);
        hasEnabled = Array.isArray(parsed) && parsed.some((a) => a && a.enabled);
      } catch (_) {}
      const espIp = localStorage.getItem(ESP_IP_KEY) || "192.168.4.1";
      const robotSync = localStorage.getItem("duff_esp32_alarm_sync_v1") !== "0";
      const robotWater = localStorage.getItem("duff_esp32_alarm_water_v2") !== "0";
      const handMin = parseInt(localStorage.getItem("duff_esp32_hand_min_v1") || "0", 10);
      const handMax = parseInt(localStorage.getItem("duff_esp32_hand_max_v1") || "45", 10);
      const dirMin = parseInt(localStorage.getItem("duff_esp32_dir_min_v1") || "30", 10);
      const dirMax = parseInt(localStorage.getItem("duff_esp32_dir_max_v1") || "165", 10);
      const waterOn = parseFloat(localStorage.getItem("duff_esp32_water_on_v1") || "1");
      const waterOff = parseFloat(localStorage.getItem("duff_esp32_water_off_v1") || "1");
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
      if (hasEnabled && typeof plugin.requestAlarmPermissions === "function") {
        plugin.requestAlarmPermissions().catch(() => {});
      }
    } catch (_) {}
  }

  async function probeEspHotspot() {
    if (espProbeInFlight || document.hidden) return;
    espProbeInFlight = true;
    try {
      let espIp = "192.168.4.1";
      try {
        espIp = localStorage.getItem(ESP_IP_KEY) || "192.168.4.1";
      } catch (_) {}
      const base = (/^https?:\/\//i.test(espIp) ? espIp : `http://${espIp}`).replace(/\/+$/, "");

      let online = false;
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 1200);
        await fetch(`${base}/`, { mode: "no-cors", cache: "no-store", signal: ctrl.signal });
        clearTimeout(timer);
        online = true;
      } catch (_) {
        online = false;
      }

      const becameOnline = online && !espReachable;
      espReachable = online;

      if (controllerSummaryEl) {
        controllerSummaryEl.textContent = online
          ? `Connected to ${espIp} · Ready`
          : "Water pump, hand & direction controls";
      }

      if (online && !connectedSsid) {
        connectedSsid = "ROBOT AlARM";
        connectedIp = espIp;
        renderWifiHeaderButton();
      }

      if (becameOnline) {
        showToast(`Auto-connected to ${espIp}`);
      }
    } finally {
      espProbeInFlight = false;
    }
  }

  // Init
  updateClock();
  updateSummary();
  renderWifiHeaderButton();
  syncNativeAlarmsOnStart();
  if (!needsTransport()) {
    scanRealNetworks();
  }
  probeEspHotspot();
  window.addEventListener("online", () => { if (!document.hidden) probeEspHotspot(); });
  window.addEventListener("focus", () => { if (!document.hidden) probeEspHotspot(); });
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      updateClock();
      updateSummary();
      probeEspHotspot();
    }
  });
  setInterval(() => {
    if (!document.hidden) updateClock();
  }, 1000);
  setInterval(() => {
    if (!document.hidden) probeEspHotspot();
  }, 4000);
})();
