const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const WWW_DIR = path.join(ROOT, "www");

const WEB_FILES = [
  "index.html",
  "alarm.html",
  "controller.html",
  "styles.css",
  "main.js",
  "app.js",
  "controller.js",
  "logo.png"
];

fs.rmSync(WWW_DIR, { recursive: true, force: true });
fs.mkdirSync(WWW_DIR, { recursive: true });

for (const file of WEB_FILES) {
  const src = path.join(ROOT, file);
  const dst = path.join(WWW_DIR, file);
  if (fs.existsSync(src)) {
    fs.copyFileSync(src, dst);
  }
}

console.log(`Copied ${WEB_FILES.length} web files to www/`);
