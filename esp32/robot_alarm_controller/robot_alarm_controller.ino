#include <WiFi.h>
#include <WebServer.h>
#include <ESP32Servo.h>

// ---------------- PIN CONFIGURATION ----------------
#define RELAY_PIN  15
#define SERVO1_PIN 4
#define SERVO2_PIN 5

// ---------------- WIFI AP ----------------
const char* AP_SSID = "ROBOT AlARM";
const char* AP_PASSWORD = "12345678";

WebServer server(80);

// ---------------- SERVO OBJECTS ----------------
Servo servo1;
Servo servo2;

// Home positions
const int SERVO1_HOME = 10;
const int SERVO2_HOME = 130;

// Sweep limits (updated dynamically via /sweep?id=1&min=...&max=...)
int servo1Min = 0;
int servo1Max = 45;

int servo2Min = 30;
int servo2Max = 165;

// Current and target positions
int pos1 = SERVO1_HOME;
int pos2 = SERVO2_HOME;

int target1 = SERVO1_HOME;
int target2 = SERVO2_HOME;

// Sweep control
bool sweep1 = false;
bool sweep2 = false;

int direction1 = 1;
int direction2 = 1;

// Independent servo speed
int speed1 = 10;
int speed2 = 10;

unsigned long lastUpdate1 = 0;
unsigned long lastUpdate2 = 0;

// ---------------- RELAY CONTROL ----------------
bool pumpState = false;
bool waterMode = false;

// Adjustable automatic pump timings (default: 1 second ON / 1 second OFF)
unsigned long pumpOnDuration = 1000;
unsigned long pumpOffDuration = 1000;
unsigned long lastWaterUpdate = 0;

// ---------------- WEB GUI ----------------
const char webpage[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html>
<head>
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ESP32 Robot Controller</title>

<style>
body {
  font-family: Arial;
  background: #101827;
  color: white;
  text-align: center;
  margin: 0;
  padding: 15px;
}

h2 { color: #38bdf8; }

.card {
  background: #1e293b;
  padding: 20px;
  margin: 15px auto;
  border-radius: 15px;
  max-width: 420px;
}

button {
  padding: 13px 22px;
  margin: 6px;
  border: none;
  border-radius: 8px;
  font-size: 15px;
  cursor: pointer;
  color: white;
}

.on { background: #16a34a; }
.off { background: #dc2626; }
.sweep { background: #2563eb; }
.home { background: #9333ea; }
.water { background: #0891b2; }

input[type=range] {
  width: 90%;
  margin: 15px 0;
}

.value {
  font-size: 25px;
  color: #38bdf8;
  font-weight: bold;
}

.status {
  color: #4ade80;
  font-weight: bold;
}

.small {
  color: #94a3b8;
  font-size: 13px;
}

.speedValue {
  color: #facc15;
  font-size: 18px;
  font-weight: bold;
}
</style>
</head>

<body>

<h2>ESP32 Robot Controller</h2>
<p>Wi-Fi Access Point Control</p>

<!-- WATER PUMP -->
<div class="card">

<h3>Water Pump Control</h3>

<p id="pumpStatus" class="status">OFF</p>

<button class="on" onclick="pump('on')">PUMP ON</button>
<button class="off" onclick="pump('off')">PUMP OFF</button>

<hr>

<h3>Automatic Water Mode</h3>

<p class="small">Set the pump ON and OFF durations independently.</p>

<div style="margin:15px 0;">
  <label for="pumpOnTime">Pump ON time (seconds)</label><br>
  <input type="number" id="pumpOnTime" min="0.1" max="3600" step="0.1" value="1"
         style="width:110px;padding:10px;margin:8px;border-radius:6px;font-size:16px;">
</div>

<div style="margin:15px 0;">
  <label for="pumpOffTime">Pump OFF time (seconds)</label><br>
  <input type="number" id="pumpOffTime" min="0.1" max="3600" step="0.1" value="1"
         style="width:110px;padding:10px;margin:8px;border-radius:6px;font-size:16px;">
</div>

<p class="small">Allowed range: 0.1 to 3600 seconds</p>
<p id="waterTiming" class="small">Cycle: 1 s ON / 1 s OFF</p>
<p id="waterStatus" class="status">STOPPED</p>

<button class="water" onclick="waterControl('on')">
WATER MODE START
</button>

<button class="off" onclick="waterControl('off')">
WATER MODE STOP
</button>

</div>

<!-- SERVO 1 -->
<div class="card">

<h3>Servo 1 - Hand Movement</h3>

<p class="small">Movement range: 0° - 180°</p>
<p class="small">Sweep range: 10° - 55°</p>

<div class="value" id="v1">10°</div>

<input type="range"
min="0" max="180"
value="10" id="s1"
oninput="showAngle(1,this.value)"
onchange="setAngle(1,this.value)">

<h4>Servo 1 Speed Control</h4>

<div class="speedValue" id="speedValue1">
10 ms / degree
</div>

<input type="range"
min="5" max="50" step="1"
value="10" id="speed1"
oninput="showSpeed(1,this.value)"
onchange="setSpeed(1,this.value)">

<p class="small">Left = Faster | Right = Slower</p>

<button class="sweep" onclick="sweep(1,'on')">
SWEEP ON
</button>

<button class="off" onclick="sweep(1,'off')">
SWEEP OFF
</button>

<button class="home" onclick="goHome(1)">
HOME
</button>

</div>

<!-- SERVO 2 -->
<div class="card">

<h3>Servo 2 - Base Rotation</h3>

<p class="small">Movement range: 0° - 180°</p>
<p class="small">Sweep range: 30° - 165°</p>

<div class="value" id="v2">130°</div>

<input type="range"
min="0" max="180"
value="130" id="s2"
oninput="showAngle(2,this.value)"
onchange="setAngle(2,this.value)">

<h4>Servo 2 Speed Control</h4>

<div class="speedValue" id="speedValue2">
10 ms / degree
</div>

<input type="range"
min="5" max="50" step="1"
value="10" id="speed2"
oninput="showSpeed(2,this.value)"
onchange="setSpeed(2,this.value)">

<p class="small">Left = Faster | Right = Slower</p>

<button class="sweep" onclick="sweep(2,'on')">
SWEEP ON
</button>

<button class="off" onclick="sweep(2,'off')">
SWEEP OFF
</button>

<button class="home" onclick="goHome(2)">
HOME
</button>

</div>

<script>
function pump(state) {
  fetch('/pump?state=' + state)
  .then(() => {
    document.getElementById('pumpStatus').innerText = state.toUpperCase();
    document.getElementById('waterStatus').innerText = 'STOPPED';
  });
}

function waterControl(state) {
  const onTime = parseFloat(document.getElementById('pumpOnTime').value);
  const offTime = parseFloat(document.getElementById('pumpOffTime').value);

  if (state === 'on') {
    if (!Number.isFinite(onTime) || !Number.isFinite(offTime) ||
        onTime < 0.1 || offTime < 0.1 || onTime > 3600 || offTime > 3600) {
      alert('Enter ON and OFF times between 0.1 and 3600 seconds.');
      return;
    }
  }

  const url = '/water?state=' + state +
              '&on=' + encodeURIComponent(onTime) +
              '&off=' + encodeURIComponent(offTime);

  fetch(url).then(response => {
    if (!response.ok) throw new Error('Request failed');
    document.getElementById('waterStatus').innerText = state === 'on' ? 'RUNNING' : 'STOPPED';
    document.getElementById('waterTiming').innerText = 'Cycle: ' + onTime + ' s ON / ' + offTime + ' s OFF';
    document.getElementById('pumpStatus').innerText = state === 'on' ? 'ON' : 'OFF';
  }).catch(() => alert('Could not communicate with ESP32.'));
}

function showAngle(id, value) {
  document.getElementById('v'+id).innerText = value + '°';
}

function setAngle(id, angle) {
  fetch('/servo?id=' + id + '&angle=' + angle);
}

function showSpeed(id, value) {
  document.getElementById('speedValue'+id).innerText = value + ' ms / degree';
}

function setSpeed(id, value) {
  fetch('/speed?id=' + id + '&value=' + value);
}

function sweep(id, state) {
  fetch('/sweep?id=' + id + '&state=' + state);
}

function goHome(id) {
  fetch('/home?id=' + id);
  let homeAngle = (id === 1) ? 10 : 130;
  document.getElementById('s'+id).value = homeAngle;
  showAngle(id, homeAngle);
}
</script>

</body>
</html>
)rawliteral";

// ---------------- SERVO UPDATE ----------------
void updateServos() {
  unsigned long now = millis();

  // SERVO 1
  if (now - lastUpdate1 >= (unsigned long)speed1) {
    lastUpdate1 = now;

    if (sweep1) {
      if (servo1Min >= servo1Max) {
        pos1 = servo1Min;
      } else if (pos1 < servo1Min) {
        pos1++;
        direction1 = 1;
      } else if (pos1 > servo1Max) {
        pos1--;
        direction1 = -1;
      } else {
        pos1 += direction1;
        if (pos1 >= servo1Max) {
          pos1 = servo1Max;
          direction1 = -1;
        } else if (pos1 <= servo1Min) {
          pos1 = servo1Min;
          direction1 = 1;
        }
      }
    } else {
      if (pos1 < target1) pos1++;
      else if (pos1 > target1) pos1--;
    }

    servo1.write(pos1);
  }

  // SERVO 2
  if (now - lastUpdate2 >= (unsigned long)speed2) {
    lastUpdate2 = now;

    if (sweep2) {
      if (servo2Min >= servo2Max) {
        pos2 = servo2Min;
      } else if (pos2 < servo2Min) {
        pos2++;
        direction2 = 1;
      } else if (pos2 > servo2Max) {
        pos2--;
        direction2 = -1;
      } else {
        pos2 += direction2;
        if (pos2 >= servo2Max) {
          pos2 = servo2Max;
          direction2 = -1;
        } else if (pos2 <= servo2Min) {
          pos2 = servo2Min;
          direction2 = 1;
        }
      }
    } else {
      if (pos2 < target2) pos2++;
      else if (pos2 > target2) pos2--;
    }

    servo2.write(pos2);
  }
}

// ---------------- WATER MODE UPDATE ----------------
void updateWaterMode() {
  if (!waterMode) return;

  unsigned long now = millis();
  unsigned long phaseDuration = pumpState ? pumpOnDuration : pumpOffDuration;

  if (now - lastWaterUpdate >= phaseDuration) {
    pumpState = !pumpState;
    digitalWrite(RELAY_PIN, pumpState ? HIGH : LOW);
    lastWaterUpdate = now;
  }
}

// ---------------- SERIAL COMMAND BRIDGE ----------------
void handleSerialCommands() {
  if (!Serial.available()) return;
  String line = Serial.readStringUntil('\n');
  line.trim();
  if (line.length() == 0) return;

  if (line.startsWith("S1:")) {
    sweep1 = false;
    target1 = constrain(line.substring(3).toInt(), 0, 180);
  } else if (line.startsWith("S2:")) {
    sweep2 = false;
    target2 = constrain(line.substring(3).toInt(), 0, 180);
  } else if (line == "SWEEP1_ON") {
    sweep1 = true;
    direction1 = (pos1 >= servo1Max) ? -1 : 1;
  } else if (line == "SWEEP1_OFF") {
    sweep1 = false;
    target1 = SERVO1_HOME;
  } else if (line == "SWEEP2_ON") {
    sweep2 = true;
    direction2 = (pos2 >= servo2Max) ? -1 : 1;
  } else if (line == "SWEEP2_OFF") {
    sweep2 = false;
    target2 = SERVO2_HOME;
  } else if (line == "HOME") {
    sweep1 = false;
    sweep2 = false;
    target1 = SERVO1_HOME;
    target2 = SERVO2_HOME;
  } else if (line == "PUMP_ON") {
    waterMode = false;
    pumpState = true;
    digitalWrite(RELAY_PIN, HIGH);
  } else if (line == "PUMP_OFF") {
    waterMode = false;
    pumpState = false;
    digitalWrite(RELAY_PIN, LOW);
  }
  Serial.println("ACK:" + line);
}

// ---------------- SETUP ----------------
void setup() {
  Serial.begin(115200);

  // Relay setup
  pinMode(RELAY_PIN, OUTPUT);
  digitalWrite(RELAY_PIN, LOW);

  // Servo 1 setup
  servo1.setPeriodHertz(50);
  servo1.attach(SERVO1_PIN, 500, 2400);
  servo1.write(pos1);

  // Servo 2 setup
  servo2.setPeriodHertz(50);
  servo2.attach(SERVO2_PIN, 500, 2400);
  servo2.write(pos2);

  // WiFi AP
  WiFi.mode(WIFI_AP);
  WiFi.softAP(AP_SSID, AP_PASSWORD);

  Serial.println();
  Serial.println("ESP32 Robot Controller Started");
  Serial.print("WiFi: ");
  Serial.println(AP_SSID);
  Serial.print("IP Address: ");
  Serial.println(WiFi.softAPIP());

  // Enable CORS so rbm clock web & Capacitor app can read JSON responses
  server.enableCORS(true);

  // Main webpage
  server.on("/", []() {
    server.send_P(200, "text/html", webpage);
  });

  // JSON Status endpoint for rbm clock app sync
  server.on("/status", []() {
    String json = "{";
    json += "\"ok\":true,";
    json += "\"ssid\":\"" + String(AP_SSID) + "\",";
    json += "\"pos1\":" + String(pos1) + ",";
    json += "\"pos2\":" + String(pos2) + ",";
    json += "\"target1\":" + String(target1) + ",";
    json += "\"target2\":" + String(target2) + ",";
    json += "\"sweep1\":" + String(sweep1 ? "true" : "false") + ",";
    json += "\"sweep2\":" + String(sweep2 ? "true" : "false") + ",";
    json += "\"servo1Min\":" + String(servo1Min) + ",";
    json += "\"servo1Max\":" + String(servo1Max) + ",";
    json += "\"servo2Min\":" + String(servo2Min) + ",";
    json += "\"servo2Max\":" + String(servo2Max) + ",";
    json += "\"speed1\":" + String(speed1) + ",";
    json += "\"speed2\":" + String(speed2) + ",";
    json += "\"pumpState\":" + String(pumpState ? "true" : "false") + ",";
    json += "\"waterMode\":" + String(waterMode ? "true" : "false");
    json += "}";
    server.send(200, "application/json", json);
  });

  // MANUAL PUMP CONTROL
  server.on("/pump", []() {
    String state = server.arg("state");
    waterMode = false;

    if (state == "on") pumpState = true;
    else if (state == "off") pumpState = false;

    digitalWrite(RELAY_PIN, pumpState ? HIGH : LOW);
    server.send(200, "text/plain", "OK");
  });

  // AUTOMATIC WATER MODE
  server.on("/water", []() {
    String state = server.arg("state");

    if (state == "on") {
      float onSeconds = server.arg("on").toFloat();
      float offSeconds = server.arg("off").toFloat();
      onSeconds = constrain(onSeconds, 0.1f, 3600.0f);
      offSeconds = constrain(offSeconds, 0.1f, 3600.0f);

      pumpOnDuration = (unsigned long)(onSeconds * 1000.0f);
      pumpOffDuration = (unsigned long)(offSeconds * 1000.0f);

      waterMode = true;
      pumpState = true;
      digitalWrite(RELAY_PIN, HIGH);
      lastWaterUpdate = millis();
    } else if (state == "off") {
      waterMode = false;
      pumpState = false;
      digitalWrite(RELAY_PIN, LOW);
    }

    server.send(200, "text/plain", "OK");
  });

  // MANUAL SERVO CONTROL
  server.on("/servo", []() {
    int id = server.arg("id").toInt();
    int angle = constrain(server.arg("angle").toInt(), 0, 180);

    if (id == 1) {
      sweep1 = false;
      target1 = angle;
    } else if (id == 2) {
      sweep2 = false;
      target2 = angle;
    }

    server.send(200, "text/plain", "OK");
  });

  // SPEED CONTROL
  server.on("/speed", []() {
    int id = server.arg("id").toInt();
    int value = constrain(server.arg("value").toInt(), 5, 50);

    if (id == 1) speed1 = value;
    else if (id == 2) speed2 = value;

    server.send(200, "text/plain", "OK");
  });

  // SWEEP CONTROL
  server.on("/sweep", []() {
    int id = server.arg("id").toInt();
    String state = server.arg("state");

    if (id == 1) {
      if (server.hasArg("min") && server.hasArg("max")) {
        int a = constrain(server.arg("min").toInt(), 0, 180);
        int b = constrain(server.arg("max").toInt(), 0, 180);
        servo1Min = min(a, b);
        servo1Max = max(a, b);
      }
      sweep1 = (state == "on");
      if (sweep1) direction1 = (pos1 >= servo1Max) ? -1 : 1;
      else target1 = SERVO1_HOME;
    } else if (id == 2) {
      if (server.hasArg("min") && server.hasArg("max")) {
        int a = constrain(server.arg("min").toInt(), 0, 180);
        int b = constrain(server.arg("max").toInt(), 0, 180);
        servo2Min = min(a, b);
        servo2Max = max(a, b);
      }
      sweep2 = (state == "on");
      if (sweep2) direction2 = (pos2 >= servo2Max) ? -1 : 1;
      else target2 = SERVO2_HOME;
    }

    server.send(200, "text/plain", "OK");
  });

  // HOME CONTROL
  server.on("/home", []() {
    int id = server.arg("id").toInt();

    if (id == 1) {
      sweep1 = false;
      target1 = SERVO1_HOME;
    } else if (id == 2) {
      sweep2 = false;
      target2 = SERVO2_HOME;
    }

    server.send(200, "text/plain", "OK");
  });

  server.begin();
  Serial.println("Web Server Started!");
  Serial.println("Open http://192.168.4.1");
}

// ---------------- MAIN LOOP ----------------
void loop() {
  server.handleClient();
  handleSerialCommands();
  updateServos();
  updateWaterMode();
}
