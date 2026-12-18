const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { scanWifi, connectWifi, disconnectWifi } = require("./wifi-service");

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = __dirname;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg"
};

function getLanUrls(port) {
  const urls = [];
  const ifaces = os.networkInterfaces();
  for (const entries of Object.values(ifaces)) {
    for (const entry of entries || []) {
      if (entry.family === "IPv4" && !entry.internal) {
        urls.push(`http://${entry.address}:${port}`);
      }
    }
  }
  return urls;
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", (chunk) => {
      body += chunk;
      if (body.length > 64 * 1024) {
        reject(new Error("Request too large"));
      }
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new Error("Invalid JSON"));
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type"
  });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  const urlPath = (req.url || "/").split("?")[0];

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type"
    });
    res.end();
    return;
  }

  if (req.method === "GET" && urlPath === "/api/wifi/scan") {
    try {
      const result = await scanWifi();
      result.serverUrls = getLanUrls(PORT);
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err.message || "Unable to scan Wi-Fi networks"
      });
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/wifi/connect") {
    try {
      const payload = await readJsonBody(req);
      const result = await connectWifi(payload);
      sendJson(res, 200, result);
    } catch (err) {
      const status = /missing|required|valid|invalid/i.test(err.message) ? 400 : 500;
      sendJson(res, status, {
        ok: false,
        error: err.message || "Failed to connect to Wi-Fi network"
      });
    }
    return;
  }

  if (req.method === "POST" && urlPath === "/api/wifi/disconnect") {
    try {
      const result = await disconnectWifi();
      sendJson(res, 200, result);
    } catch (err) {
      sendJson(res, 500, {
        ok: false,
        error: err.message || "Failed to disconnect"
      });
    }
    return;
  }

  // Serve static files from project root
  const safeRel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const filePath = path.resolve(ROOT_DIR, safeRel);
  if (!filePath.startsWith(ROOT_DIR)) {
    res.writeHead(403);
    res.end("Forbidden");
    return;
  }

  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(content);
  });
});

server.listen(PORT, "0.0.0.0", () => {
  const lanUrls = getLanUrls(PORT);
  console.log(`Server running at http://127.0.0.1:${PORT}`);
  lanUrls.forEach((u) => console.log(`LAN URL: ${u}`));
});
