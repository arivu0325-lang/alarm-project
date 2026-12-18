const path = require("path");
const { app, BrowserWindow, ipcMain } = require("electron");
const { scanWifi, connectWifi, disconnectWifi } = require("./wifi-service");

function createWindow() {
  const win = new BrowserWindow({
    width: 450,
    height: 900,
    backgroundColor: "#000000",
    icon: path.join(__dirname, "logo.png"),
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "electron-preload.js"),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  win.loadFile(path.join(__dirname, "index.html"));
}

ipcMain.handle("wifi:scan", async () => {
  try {
    return await scanWifi();
  } catch (err) {
    return {
      ok: false,
      error: err.message || "Unable to scan Wi-Fi networks"
    };
  }
});

ipcMain.handle("wifi:connect", async (_event, payload) => {
  try {
    return await connectWifi(payload || {});
  } catch (err) {
    return {
      ok: false,
      error: err.message || "Failed to connect to Wi-Fi network"
    };
  }
});

ipcMain.handle("wifi:disconnect", async () => {
  try {
    return await disconnectWifi();
  } catch (err) {
    return {
      ok: false,
      error: err.message || "Failed to disconnect"
    };
  }
});

app.whenReady().then(() => {
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
