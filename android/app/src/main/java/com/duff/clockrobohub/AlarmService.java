package com.duff.clockrobohub;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.MediaPlayer;
import android.media.RingtoneManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.os.VibratorManager;

import androidx.core.app.NotificationCompat;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;

public class AlarmService extends Service {
    public static final String CHANNEL_ID = "rbm_alarm_channel_v1";
    public static final int NOTIFICATION_ID = 42001;

    public static final String ACTION_START = "com.duff.clockrobohub.ACTION_START_ALARM";
    public static final String ACTION_DISMISS = "com.duff.clockrobohub.ACTION_DISMISS_ALARM";
    public static final String ACTION_SNOOZE = "com.duff.clockrobohub.ACTION_SNOOZE_ALARM";

    public static final String EXTRA_AUDIO_ENABLED = "audio_enabled";

    private PowerManager.WakeLock wakeLock;
    private MediaPlayer mediaPlayer;
    private Vibrator vibrator;
    private final ExecutorService netExecutor = Executors.newSingleThreadExecutor();
    private final ScheduledExecutorService sweepScheduler = Executors.newSingleThreadScheduledExecutor();
    private ScheduledFuture<?> sweepTask1;
    private ScheduledFuture<?> sweepTask2;

    private String currentAlarmId = "";
    private String currentAlarmLabel = "Alarm";

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf();
            return START_NOT_STICKY;
        }

        String action = intent.getAction();
        if (ACTION_DISMISS.equals(action)) {
            handleStop(false);
            return START_NOT_STICKY;
        }
        if (ACTION_SNOOZE.equals(action)) {
            handleStop(true);
            return START_NOT_STICKY;
        }

        // ACTION_START
        currentAlarmId = intent.getStringExtra(AlarmReceiver.EXTRA_ALARM_ID);
        if (currentAlarmId == null) currentAlarmId = "";
        currentAlarmLabel = intent.getStringExtra(AlarmReceiver.EXTRA_ALARM_LABEL);
        if (currentAlarmLabel == null || currentAlarmLabel.isEmpty()) currentAlarmLabel = "Alarm";
        boolean snoozeAllowed = intent.getBooleanExtra(AlarmReceiver.EXTRA_SNOOZE_ALLOWED, true);
        boolean isSnooze = intent.getBooleanExtra(AlarmReceiver.EXTRA_IS_SNOOZE, false);
        boolean audioEnabled = intent.getBooleanExtra(EXTRA_AUDIO_ENABLED, true);

        acquireWakeLock();
        ensureChannel();
        Notification notification = buildAlarmNotification(currentAlarmLabel, snoozeAllowed, isSnooze);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }

        saveActiveRingState(currentAlarmId, currentAlarmLabel, snoozeAllowed, isSnooze);

        if (audioEnabled) {
            startAlarmAudio();
            startVibration();
        }
        triggerEsp32OnStart();

        // Notify active WebView if open
        AlarmNativePlugin.notifyAlarmEvent("alarmRing", currentAlarmId, currentAlarmLabel, isSnooze);
        return START_STICKY;
    }

    private void handleStop(boolean isSnooze) {
        stopAlarmAudio();
        stopVibration();
        stopSoftwareSweeps();

        if (isSnooze) {
            AlarmScheduler.scheduleSnooze(this, currentAlarmId, currentAlarmLabel);
            AlarmNativePlugin.notifyAlarmEvent("alarmSnoozed", currentAlarmId, currentAlarmLabel, true);
        } else {
            AlarmScheduler.cancelSnooze(this);
            if (!currentAlarmId.isEmpty()) {
                AlarmScheduler.markOneShotDisabled(this, currentAlarmId);
                AlarmScheduler.prefs(this).edit()
                    .putString(AlarmScheduler.KEY_LAST_DISMISSED_ID, currentAlarmId)
                    .apply();
            }
            AlarmScheduler.rescheduleAll(this);
            AlarmNativePlugin.notifyAlarmEvent("alarmDismissed", currentAlarmId, currentAlarmLabel, false);
        }

        clearActiveRingState();
        triggerEsp32OnStop();
        releaseWakeLock();

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.N) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            stopForeground(true);
        }
        stopSelf();
    }

    private void saveActiveRingState(String id, String label, boolean snoozeAllowed, boolean isSnooze) {
        try {
            JSONObject obj = new JSONObject();
            obj.put("id", id);
            obj.put("label", label);
            obj.put("snooze", snoozeAllowed);
            obj.put("isSnooze", isSnooze);
            obj.put("active", true);
            AlarmScheduler.prefs(this).edit()
                .putString(AlarmScheduler.KEY_ACTIVE_RING_JSON, obj.toString())
                .apply();
        } catch (Exception ignored) {}
    }

    private void clearActiveRingState() {
        AlarmScheduler.prefs(this).edit().remove(AlarmScheduler.KEY_ACTIVE_RING_JSON).apply();
    }

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "rbmclock:alarm_wakelock");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire(10 * 60 * 1000L);
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel existing = nm.getNotificationChannel(CHANNEL_ID);
            if (existing == null) {
                NotificationChannel ch = new NotificationChannel(
                    CHANNEL_ID,
                    "rbm clock Alarms",
                    NotificationManager.IMPORTANCE_HIGH
                );
                ch.setDescription("Alarm ringtone & lock-screen alerts");
                ch.setBypassDnd(true);
                ch.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
                ch.setSound(null, null); // Audio played directly on USAGE_ALARM MediaPlayer
                nm.createNotificationChannel(ch);
            }
        }
    }

    private Notification buildAlarmNotification(String label, boolean snoozeAllowed, boolean isSnooze) {
        Intent openIntent = new Intent(this, MainActivity.class);
        openIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        openIntent.putExtra("alarm_open_page", "alarm.html");
        PendingIntent fullScreenPi = PendingIntent.getActivity(
            this,
            42010,
            openIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        Intent dismissIntent = new Intent(this, AlarmReceiver.class);
        dismissIntent.setAction(AlarmReceiver.ACTION_DISMISS);
        PendingIntent dismissPi = PendingIntent.getBroadcast(
            this,
            42011,
            dismissIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle(isSnooze ? "Snoozed Alarm" : "rbm clock Alarm")
            .setContentText(label)
            .setPriority(NotificationCompat.PRIORITY_MAX)
            .setCategory(NotificationCompat.CATEGORY_ALARM)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setOngoing(true)
            .setAutoCancel(false)
            .setContentIntent(fullScreenPi)
            .setFullScreenIntent(fullScreenPi, true)
            .addAction(0, "Dismiss", dismissPi);

        if (snoozeAllowed) {
            Intent snoozeIntent = new Intent(this, AlarmReceiver.class);
            snoozeIntent.setAction(AlarmReceiver.ACTION_SNOOZE);
            PendingIntent snoozePi = PendingIntent.getBroadcast(
                this,
                42012,
                snoozeIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
            );
            builder.addAction(0, "Snooze 5 min", snoozePi);
        }

        return builder.build();
    }

    private void startAlarmAudio() {
        stopAlarmAudio();
        try {
            Uri alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_ALARM);
            if (alarmUri == null) {
                alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
            }
            if (alarmUri == null) {
                alarmUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE);
            }
            if (alarmUri == null) return;

            mediaPlayer = new MediaPlayer();
            mediaPlayer.setDataSource(this, alarmUri);
            mediaPlayer.setAudioAttributes(
                new AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_ALARM)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            );
            mediaPlayer.setLooping(true);
            mediaPlayer.prepare();
            mediaPlayer.start();
        } catch (Exception ignored) {}
    }

    private void stopAlarmAudio() {
        if (mediaPlayer != null) {
            try {
                if (mediaPlayer.isPlaying()) mediaPlayer.stop();
            } catch (Exception ignored) {}
            try {
                mediaPlayer.release();
            } catch (Exception ignored) {}
            mediaPlayer = null;
        }
    }

    private void startVibration() {
        stopVibration();
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
                VibratorManager vm = (VibratorManager) getSystemService(Context.VIBRATOR_MANAGER_SERVICE);
                if (vm != null) vibrator = vm.getDefaultVibrator();
            } else {
                vibrator = (Vibrator) getSystemService(Context.VIBRATOR_SERVICE);
            }
            if (vibrator != null && vibrator.hasVibrator()) {
                long[] pattern = { 0, 500, 400 };
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    vibrator.vibrate(VibrationEffect.createWaveform(pattern, 0));
                } else {
                    vibrator.vibrate(pattern, 0);
                }
            }
        } catch (Exception ignored) {}
    }

    private void stopVibration() {
        if (vibrator != null) {
            try {
                vibrator.cancel();
            } catch (Exception ignored) {}
        }
    }

    // ---------------- Native ESP32 Wi-Fi HTTP Triggers ----------------
    private Network findWifiNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            for (Network net : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                    return net;
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private String httpGetViaWifi(String baseUrl, String pathAndQuery, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(baseUrl + pathAndQuery);
            Network wifiNet = findWifiNetwork();
            if (wifiNet != null) {
                conn = (HttpURLConnection) wifiNet.openConnection(url);
            } else {
                conn = (HttpURLConnection) url.openConnection();
            }
            conn.setRequestMethod("GET");
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            int code = conn.getResponseCode();
            if (code >= 200 && code < 300) {
                BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
                StringBuilder sb = new StringBuilder();
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
                br.close();
                return sb.toString();
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) conn.disconnect();
        }
        return null;
    }

    private String getEspBaseUrl() {
        String ip = AlarmScheduler.prefs(this).getString(AlarmScheduler.KEY_ESP_IP, "192.168.4.1").trim();
        if (ip.isEmpty()) ip = "192.168.4.1";
        if (!ip.startsWith("http://") && !ip.startsWith("https://")) {
            ip = "http://" + ip;
        }
        while (ip.endsWith("/")) ip = ip.substring(0, ip.length() - 1);
        return ip;
    }

    private void triggerEsp32OnStart() {
        final SharedPreferences sp = AlarmScheduler.prefs(this);
        final boolean robotSync = sp.getBoolean(AlarmScheduler.KEY_ROBOT_SYNC, true);
        final boolean robotWater = sp.getBoolean(AlarmScheduler.KEY_ROBOT_WATER, true);
        final int handMin = sp.getInt(AlarmScheduler.KEY_HAND_MIN, 0);
        final int handMax = sp.getInt(AlarmScheduler.KEY_HAND_MAX, 45);
        final int dirMin = sp.getInt(AlarmScheduler.KEY_DIR_MIN, 30);
        final int dirMax = sp.getInt(AlarmScheduler.KEY_DIR_MAX, 165);
        final float waterOn = sp.getFloat(AlarmScheduler.KEY_WATER_ON, 1.0f);
        final float waterOff = sp.getFloat(AlarmScheduler.KEY_WATER_OFF, 1.0f);
        final String base = getEspBaseUrl();

        netExecutor.execute(() -> {
            if (robotWater) {
                httpGetViaWifi(base, "/water?state=on&on=" + waterOn + "&off=" + waterOff, 1800);
            }
            if (!robotSync) return;

            boolean supportsBounds = false;
            String statusJson = httpGetViaWifi(base, "/status", 1000);
            if (statusJson != null && statusJson.contains("servo1Min") && statusJson.contains("servo2Min")) {
                supportsBounds = true;
            }

            if (supportsBounds) {
                httpGetViaWifi(base, "/sweep?id=1&state=on&min=" + Math.min(handMin, handMax) + "&max=" + Math.max(handMin, handMax), 1500);
                httpGetViaWifi(base, "/sweep?id=2&state=on&min=" + Math.min(dirMin, dirMax) + "&max=" + Math.max(dirMin, dirMax), 1500);
            } else {
                startSoftwareSweep(base, 1, Math.min(handMin, handMax), Math.max(handMin, handMax));
                startSoftwareSweep(base, 2, Math.min(dirMin, dirMax), Math.max(dirMin, dirMax));
            }
        });
    }

    private void startSoftwareSweep(String base, int id, int minDeg, int maxDeg) {
        long span = Math.max(10, maxDeg - minDeg);
        long periodMs = Math.max(500, span * 10L + 200L);
        final boolean[] goMax = new boolean[] { true };

        ScheduledFuture<?> future = sweepScheduler.scheduleAtFixedRate(() -> {
            int target = goMax[0] ? maxDeg : minDeg;
            goMax[0] = !goMax[0];
            httpGetViaWifi(base, "/servo?id=" + id + "&angle=" + target, 1200);
        }, 0, periodMs, TimeUnit.MILLISECONDS);

        if (id == 1) sweepTask1 = future;
        else sweepTask2 = future;
    }

    private void stopSoftwareSweeps() {
        if (sweepTask1 != null) {
            sweepTask1.cancel(true);
            sweepTask1 = null;
        }
        if (sweepTask2 != null) {
            sweepTask2.cancel(true);
            sweepTask2 = null;
        }
    }

    private void triggerEsp32OnStop() {
        final SharedPreferences sp = AlarmScheduler.prefs(this);
        final boolean robotSync = sp.getBoolean(AlarmScheduler.KEY_ROBOT_SYNC, true);
        final boolean robotWater = sp.getBoolean(AlarmScheduler.KEY_ROBOT_WATER, true);
        final String base = getEspBaseUrl();

        netExecutor.execute(() -> {
            if (robotSync) {
                httpGetViaWifi(base, "/sweep?id=1&state=off", 1200);
                httpGetViaWifi(base, "/sweep?id=2&state=off", 1200);
                httpGetViaWifi(base, "/home?id=1", 1200);
                httpGetViaWifi(base, "/home?id=2", 1200);
            }
            if (robotWater) {
                httpGetViaWifi(base, "/water?state=off", 1200);
                httpGetViaWifi(base, "/pump?state=off", 1200);
            }
        });
    }

    @Override
    public void onDestroy() {
        stopAlarmAudio();
        stopVibration();
        stopSoftwareSweeps();
        releaseWakeLock();
        netExecutor.shutdownNow();
        sweepScheduler.shutdownNow();
        super.onDestroy();
    }
}
