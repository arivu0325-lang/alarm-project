const fs = require("fs");
const path = require("path");
const os = require("os");
const { execFile } = require("child_process");

function runNetsh(args) {
  return new Promise((resolve, reject) => {
    if (process.platform !== "win32") {
      reject(new Error("Windows netsh Wi-Fi scanning is only supported on Windows."));
      return;
    }

    execFile("netsh", args, { windowsHide: true, timeout: 12000 }, (err, stdout, stderr) => {
      if (err) {
        const raw = (stderr || stdout || err.message || "").trim();
        reject(new Error(normalizeNetshError(raw)));
        return;
      }
      resolve(stdout || "");
    });
  });
}

function normalizeNetshError(raw) {
  const lower = raw.toLowerCase();
  if (lower.includes("wlansvc") || lower.includes("autoconfig service")) {
    return "Windows WLAN AutoConfig service is not running.";
  }
  if (lower.includes("no wireless interface")) {
    return "No Wi-Fi adapter detected on this device.";
  }
  if (lower.includes("powered down") || lower.includes("radio is turned off")) {
    return "Device Wi-Fi adapter is turned off.";
  }
  if (lower.includes("access is denied") || lower.includes("requires elevation")) {
    return "Permission denied by Windows. Try running the app with sufficient privileges.";
  }
  return raw || "Wi-Fi operation failed.";
}

function parseInterfaces(output) {
  let interfaceName = "Wi-Fi";
  let state = "";
  let ssid = "";
  let signal = 0;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();

    if (key === "name" && val) interfaceName = val;
    else if (key === "state") state = val.toLowerCase();
    else if (key === "ssid") ssid = val;
    else if (key === "signal") {
      const m = val.match(/(\d+)/);
      if (m) signal = Number(m[1]);
    }
  }

  return {
    interfaceName,
    connected: state === "connected" && Boolean(ssid),
    ssid: state === "connected" ? ssid : null,
    signal
  };
}

function isValidIpv4(ip) {
  if (typeof ip !== "string") return false;
  const parts = ip.trim().split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) >= 0 && Number(p) <= 255);
}

async function getInterfaceIpConfig(interfaceName) {
  let ipAddress = null;
  let subnetMask = null;
  let gateway = null;
  let dhcp = true;

  try {
    const out = await runNetsh(["interface", "ipv4", "show", "addresses", interfaceName]);
    for (const rawLine of out.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (/dhcp enabled:/i.test(line)) {
        dhcp = /yes/i.test(line);
      } else if (/ip address:/i.test(line)) {
        const m = line.match(/(\d+\.\d+\.\d+\.\d+)/);
        if (m) ipAddress = m[1];
      } else if (/subnet prefix:/i.test(line)) {
        const m = line.match(/mask\s+(\d+\.\d+\.\d+\.\d+)/i);
        if (m) subnetMask = m[1];
      } else if (/default gateway:/i.test(line)) {
        const m = line.match(/(\d+\.\d+\.\d+\.\d+)/);
        if (m) gateway = m[1];
      }
    }
  } catch (_) {
    // Fallback to os.networkInterfaces()
  }

  if (!ipAddress) {
    const ifaces = os.networkInterfaces();
    const entries = ifaces[interfaceName] || [];
    const v4 = entries.find((e) => e.family === "IPv4" && !e.internal);
    if (v4) {
      ipAddress = v4.address;
      subnetMask = v4.netmask || subnetMask;
    }
  }

  return { ipAddress, subnetMask, gateway, dhcp };
}

function parseProfiles(output) {
  const saved = new Set();
  for (const rawLine of output.split(/\r?\n/)) {
    const match = rawLine.match(/All User Profile\s*:\s*(.+)$/i);
    if (match && match[1]) {
      saved.add(match[1].trim());
    }
  }
  return saved;
}

function mergeNetwork(map, net) {
  const secured = !/^open$/i.test(net.auth);
  const signalBars = net.signalPct >= 70 ? 3 : net.signalPct >= 40 ? 2 : 1;
  const existing = map.get(net.ssid);
  if (!existing || net.signalPct > existing.signalPct) {
    map.set(net.ssid, {
      ssid: net.ssid,
      auth: net.auth || (secured ? "WPA2" : "Open"),
      secured,
      signalPct: net.signalPct,
      signal: signalBars
    });
  }
}

function parseNetworks(output) {
  const bySsid = new Map();
  let current = null;

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;

    const ssidMatch = line.match(/^SSID\s+\d+\s*:\s*(.*)$/i);
    if (ssidMatch) {
      if (current && current.ssid) {
        mergeNetwork(bySsid, current);
      }
      current = {
        ssid: ssidMatch[1].trim(),
        auth: "",
        encryption: "",
        signalPct: 0
      };
      continue;
    }

    if (!current) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx === -1) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();

    if (key === "authentication") current.auth = val;
    else if (key === "encryption") current.encryption = val;
    else if (key === "signal") {
      const m = val.match(/(\d+)/);
      if (m) {
        const pct = Number(m[1]);
        if (pct > current.signalPct) current.signalPct = pct;
      }
    }
  }

  if (current && current.ssid) {
    mergeNetwork(bySsid, current);
  }

  return Array.from(bySsid.values()).sort((a, b) => b.signalPct - a.signalPct);
}

function escapeXml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildWlanProfileXml(ssid, password) {
  const safeSsid = escapeXml(ssid);
  const hexSsid = Buffer.from(ssid, "utf8").toString("hex").toUpperCase();

  if (!password) {
    return `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${safeSsid}</name>
  <SSIDConfig>
    <SSID>
      <hex>${hexSsid}</hex>
      <name>${safeSsid}</name>
    </SSID>
  </SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>auto</connectionMode>
  <MSM>
    <security>
      <authEncryption>
        <authentication>open</authentication>
        <encryption>none</encryption>
        <useOneX>false</useOneX>
      </authEncryption>
    </security>
  </MSM>
</WLANProfile>`;
  }

  const safePassword = escapeXml(password);
  return `<?xml version="1.0"?>
<WLANProfile xmlns="http://www.microsoft.com/networking/WLAN/profile/v1">
  <name>${safeSsid}</name>
  <SSIDConfig>
    <SSID>
      <hex>${hexSsid}</hex>
      <name>${safeSsid}</name>
    </SSID>
  </SSIDConfig>
  <connectionType>ESS</connectionType>
  <connectionMode>auto</connectionMode>
  <MSM>
    <security>
      <authEncryption>
        <authentication>WPA2PSK</authentication>
        <encryption>AES</encryption>
        <useOneX>false</useOneX>
      </authEncryption>
      <sharedKey>
        <keyType>passPhrase</keyType>
        <protected>false</protected>
        <keyMaterial>${safePassword}</keyMaterial>
      </sharedKey>
    </security>
  </MSM>
</WLANProfile>`;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function scanWifi() {
  const [ifaceOut, netOut, profOut] = await Promise.all([
    runNetsh(["wlan", "show", "interfaces"]),
    runNetsh(["wlan", "show", "networks", "mode=bssid"]),
    runNetsh(["wlan", "show", "profiles"]).catch(() => "")
  ]);

  const iface = parseInterfaces(ifaceOut);
  const ipCfg = iface.connected
    ? await getInterfaceIpConfig(iface.interfaceName)
    : { ipAddress: null, subnetMask: null, gateway: null, dhcp: true };
  const savedSet = parseProfiles(profOut);
  const networks = parseNetworks(netOut).map((n) => ({
    ...n,
    saved: savedSet.has(n.ssid)
  }));

  return {
    ok: true,
    interfaceName: iface.interfaceName,
    connectedSsid: iface.ssid,
    connectedSignal: iface.signal,
    ipAddress: ipCfg.ipAddress,
    subnetMask: ipCfg.subnetMask,
    gateway: ipCfg.gateway,
    dhcp: ipCfg.dhcp,
    networks
  };
}

async function connectWifi({ ssid, password, secured, ipAddress, subnetMask, gateway }) {
  if (!ssid || typeof ssid !== "string" || !ssid.trim()) {
    throw new Error("Please select or enter a valid network SSID.");
  }

  const cleanSsid = ssid.trim();
  const cleanIp = typeof ipAddress === "string" ? ipAddress.trim() : "";
  const cleanMask = typeof subnetMask === "string" && subnetMask.trim() ? subnetMask.trim() : "255.255.255.0";
  const cleanGateway = typeof gateway === "string" ? gateway.trim() : "";

  if (cleanIp && !isValidIpv4(cleanIp)) {
    throw new Error("Invalid IPv4 address format (example: 192.168.0.50).");
  }
  if (cleanIp && !isValidIpv4(cleanMask)) {
    throw new Error("Invalid Subnet Mask format (example: 255.255.255.0).");
  }
  if (cleanGateway && !isValidIpv4(cleanGateway)) {
    throw new Error("Invalid Gateway IPv4 address format.");
  }

  const hasPassword = typeof password === "string" && password.length > 0;
  const profOut = await runNetsh(["wlan", "show", "profiles"]).catch(() => "");
  const savedSet = parseProfiles(profOut);
  const isSaved = savedSet.has(cleanSsid);

  if (secured !== false && !hasPassword && !isSaved) {
    throw new Error("Password is required for this secured network.");
  }

  if (hasPassword || (secured === false && !isSaved)) {
    const xml = buildWlanProfileXml(cleanSsid, hasPassword ? password : "");
    const tmpFile = path.join(os.tmpdir(), `wlan_${Date.now()}.xml`);
    fs.writeFileSync(tmpFile, xml, { encoding: "utf8", mode: 0o600 });
    try {
      await runNetsh(["wlan", "add", "profile", `filename=${tmpFile}`, "user=current"]);
    } finally {
      fs.unlink(tmpFile, () => {});
    }
  }

  await runNetsh(["wlan", "connect", `name=${cleanSsid}`]);

  // Poll briefly to verify whether Windows successfully connected
  for (let attempt = 0; attempt < 4; attempt++) {
    await sleep(700);
    const ifaceOut = await runNetsh(["wlan", "show", "interfaces"]).catch(() => "");
    const iface = parseInterfaces(ifaceOut);
    if (iface.connected && iface.ssid === cleanSsid) {
      if (cleanIp) {
        const ipArgs = ["interface", "ipv4", "set", "address", `name=${iface.interfaceName}`, "static", cleanIp, cleanMask];
        if (cleanGateway) ipArgs.push(cleanGateway);
        await runNetsh(ipArgs);
      }
      const ipCfg = await getInterfaceIpConfig(iface.interfaceName);
      return {
        ok: true,
        connectedSsid: cleanSsid,
        connectedSignal: iface.signal,
        ipAddress: ipCfg.ipAddress,
        subnetMask: ipCfg.subnetMask,
        gateway: ipCfg.gateway
      };
    }
  }

  return {
    ok: true,
    pending: true,
    connectedSsid: null,
    message: `Connection request sent to ${cleanSsid}. Check status or refresh in a moment.`
  };
}

async function disconnectWifi() {
  await runNetsh(["wlan", "disconnect"]);
  return { ok: true };
}

module.exports = {
  scanWifi,
  connectWifi,
  disconnectWifi
};
