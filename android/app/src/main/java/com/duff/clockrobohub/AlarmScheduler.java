package com.duff.clockrobohub;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Calendar;
import java.util.HashSet;
import java.util.Set;

public final class AlarmScheduler {
    public static final String PREFS_NAME = "rbm_alarm_native_prefs";
    public static final String KEY_ALARMS_JSON = "alarms_json";
    public static final String KEY_ESP_IP = "esp_ip";
    public static final String KEY_ROBOT_SYNC = "robot_sync";
    public static final String KEY_ROBOT_WATER = "robot_water";
    public static final String KEY_HAND_MIN = "hand_min";
    public static final String KEY_HAND_MAX = "hand_max";
    public static final String KEY_DIR_MIN = "dir_min";
    public static final String KEY_DIR_MAX = "dir_max";
    public static final String KEY_WATER_ON = "water_on";
    public static final String KEY_WATER_OFF = "water_off";
    public static final String KEY_ACTIVE_RING_JSON = "active_ring_json";
    public static final String KEY_LAST_DISMISSED_ID = "last_dismissed_id";
    private static final String KEY_REQ_CODES = "scheduled_req_codes";

    private static final int SNOOZE_REQ_CODE = 99001;

    private AlarmScheduler() {}

    public static SharedPreferences prefs(Context ctx) {
        return ctx.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
    }

    public static void saveConfigAndSchedule(
        Context ctx,
        String alarmsJson,
        String espIp,
        boolean robotSync,
        boolean robotWater,
        int handMin,
        int handMax,
        int dirMin,
        int dirMax,
        double waterOn,
        double waterOff
    ) {
        SharedPreferences sp = prefs(ctx);
        sp.edit()
            .putString(KEY_ALARMS_JSON, alarmsJson != null ? alarmsJson : "[]")
            .putString(KEY_ESP_IP, espIp != null && !espIp.trim().isEmpty() ? espIp.trim() : "192.168.4.1")
            .putBoolean(KEY_ROBOT_SYNC, robotSync)
            .putBoolean(KEY_ROBOT_WATER, robotWater)
            .putInt(KEY_HAND_MIN, handMin)
            .putInt(KEY_HAND_MAX, handMax)
            .putInt(KEY_DIR_MIN, dirMin)
            .putInt(KEY_DIR_MAX, dirMax)
            .putFloat(KEY_WATER_ON, (float) waterOn)
            .putFloat(KEY_WATER_OFF, (float) waterOff)
            .apply();

        rescheduleAll(ctx);
    }

    public static void rescheduleAll(Context ctx) {
        SharedPreferences sp = prefs(ctx);
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;

        // Cancel previously scheduled alarms
        Set<String> oldCodes = sp.getStringSet(KEY_REQ_CODES, new HashSet<>());
        for (String codeStr : oldCodes) {
            try {
                int code = Integer.parseInt(codeStr);
                PendingIntent oldPi = buildTriggerPendingIntent(ctx, code, null, null, false, false, true);
                am.cancel(oldPi);
                oldPi.cancel();
            } catch (Exception ignored) {}
        }

        Set<String> newCodes = new HashSet<>();
        String raw = sp.getString(KEY_ALARMS_JSON, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            long now = System.currentTimeMillis();

            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj == null || !obj.optBoolean("enabled", false)) continue;

                String id = obj.optString("id", "alarm_" + i);
                int hour24 = obj.optInt("hour24", 7);
                int minute = obj.optInt("minute", 0);
                String label = obj.optString("label", "Alarm");
                boolean snooze = obj.optBoolean("snooze", true);
                JSONArray days = obj.optJSONArray("days");
                boolean isRepeating = days != null && days.length() > 0;

                long triggerAt = computeNextTriggerMillis(hour24, minute, days, now);
                if (triggerAt <= now) continue;

                int reqCode = Math.abs(id.hashCode() % 80000) + 1000;
                PendingIntent pi = buildTriggerPendingIntent(ctx, reqCode, id, label, snooze, isRepeating, false);
                scheduleExact(ctx, am, triggerAt, pi);
                newCodes.add(String.valueOf(reqCode));
            }
        } catch (Exception ignored) {}

        sp.edit().putStringSet(KEY_REQ_CODES, newCodes).apply();
    }

    public static void scheduleSnooze(Context ctx, String id, String label) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        long triggerAt = System.currentTimeMillis() + 5L * 60L * 1000L;
        PendingIntent pi = buildTriggerPendingIntent(ctx, SNOOZE_REQ_CODE, id, label, true, true, false);
        scheduleExact(ctx, am, triggerAt, pi);
    }

    public static void cancelSnooze(Context ctx) {
        AlarmManager am = (AlarmManager) ctx.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return;
        PendingIntent pi = buildTriggerPendingIntent(ctx, SNOOZE_REQ_CODE, null, null, true, true, true);
        am.cancel(pi);
        pi.cancel();
    }

    public static void markOneShotDisabled(Context ctx, String alarmId) {
        if (alarmId == null || alarmId.isEmpty()) return;
        SharedPreferences sp = prefs(ctx);
        String raw = sp.getString(KEY_ALARMS_JSON, "[]");
        try {
            JSONArray arr = new JSONArray(raw);
            boolean changed = false;
            for (int i = 0; i < arr.length(); i++) {
                JSONObject obj = arr.optJSONObject(i);
                if (obj != null && alarmId.equals(obj.optString("id", ""))) {
                    JSONArray days = obj.optJSONArray("days");
                    if (days == null || days.length() == 0) {
                        obj.put("enabled", false);
                        changed = true;
                    }
                }
            }
            if (changed) {
                sp.edit().putString(KEY_ALARMS_JSON, arr.toString()).apply();
            }
        } catch (Exception ignored) {}
    }

    private static PendingIntent buildTriggerPendingIntent(
        Context ctx,
        int reqCode,
        String id,
        String label,
        boolean snooze,
        boolean isSnoozeOrRepeating,
        boolean cancelLookupOnly
    ) {
        Intent intent = new Intent(ctx, AlarmReceiver.class);
        intent.setAction(AlarmReceiver.ACTION_TRIGGER_ALARM);
        if (!cancelLookupOnly) {
            intent.putExtra(AlarmReceiver.EXTRA_ALARM_ID, id != null ? id : "");
            intent.putExtra(AlarmReceiver.EXTRA_ALARM_LABEL, label != null && !label.isEmpty() ? label : "Alarm");
            intent.putExtra(AlarmReceiver.EXTRA_SNOOZE_ALLOWED, snooze);
            intent.putExtra(AlarmReceiver.EXTRA_IS_SNOOZE, isSnoozeOrRepeating && reqCode == SNOOZE_REQ_CODE);
        }
        int flags = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        return PendingIntent.getBroadcast(ctx, reqCode, intent, flags);
    }

    private static void scheduleExact(Context ctx, AlarmManager am, long triggerAtMs, PendingIntent triggerPi) {
        Intent showIntent = new Intent(ctx, MainActivity.class);
        showIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent showPi = PendingIntent.getActivity(
            ctx,
            0,
            showIntent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
        );

        try {
            AlarmManager.AlarmClockInfo info = new AlarmManager.AlarmClockInfo(triggerAtMs, showPi);
            am.setAlarmClock(info, triggerPi);
        } catch (SecurityException se) {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, triggerAtMs, triggerPi);
            } else {
                am.set(AlarmManager.RTC_WAKEUP, triggerAtMs, triggerPi);
            }
        }
    }

    public static long computeNextTriggerMillis(int hour24, int minute, JSONArray days, long nowMs) {
        Calendar cal = Calendar.getInstance();
        cal.setTimeInMillis(nowMs);
        cal.set(Calendar.SECOND, 0);
        cal.set(Calendar.MILLISECOND, 0);
        cal.set(Calendar.HOUR_OF_DAY, hour24);
        cal.set(Calendar.MINUTE, minute);

        if (days == null || days.length() == 0) {
            if (cal.getTimeInMillis() <= nowMs) {
                cal.add(Calendar.DAY_OF_YEAR, 1);
            }
            return cal.getTimeInMillis();
        }

        Set<Integer> allowedDays = new HashSet<>();
        for (int i = 0; i < days.length(); i++) {
            int jsDay = days.optInt(i, -1); // 0=Sun..6=Sat
            if (jsDay >= 0 && jsDay <= 6) {
                allowedDays.add(jsDay + 1); // Calendar.SUNDAY=1..SATURDAY=7
            }
        }
        if (allowedDays.isEmpty()) {
            if (cal.getTimeInMillis() <= nowMs) {
                cal.add(Calendar.DAY_OF_YEAR, 1);
            }
            return cal.getTimeInMillis();
        }

        for (int offset = 0; offset < 8; offset++) {
            Calendar check = (Calendar) cal.clone();
            check.add(Calendar.DAY_OF_YEAR, offset);
            int dow = check.get(Calendar.DAY_OF_WEEK);
            if (allowedDays.contains(dow) && check.getTimeInMillis() > nowMs) {
                return check.getTimeInMillis();
            }
        }
        return cal.getTimeInMillis();
    }
}
