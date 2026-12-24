package com.duff.clockrobohub;

import android.Manifest;
import android.app.AlarmManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import org.json.JSONObject;

import java.lang.ref.WeakReference;

@CapacitorPlugin(
    name = "AlarmNative",
    permissions = {
        @Permission(
            alias = "notifications",
            strings = { Manifest.permission.POST_NOTIFICATIONS }
        )
    }
)
public class AlarmNativePlugin extends Plugin {
    private static WeakReference<AlarmNativePlugin> instanceRef = new WeakReference<>(null);

    @Override
    public void load() {
        super.load();
        instanceRef = new WeakReference<>(this);
    }

    public static void notifyAlarmEvent(String eventName, String id, String label, boolean isSnooze) {
        AlarmNativePlugin plugin = instanceRef.get();
        if (plugin == null) return;
        JSObject data = new JSObject();
        data.put("id", id != null ? id : "");
        data.put("label", label != null ? label : "Alarm");
        data.put("isSnooze", isSnooze);
        plugin.notifyListeners(eventName, data);
    }

    @PluginMethod
    public void requestAlarmPermissions(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
            && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "notificationsCallback");
            return;
        }
        resolvePermissionStatus(call);
    }

    @PermissionCallback
    private void notificationsCallback(PluginCall call) {
        resolvePermissionStatus(call);
    }

    private void resolvePermissionStatus(PluginCall call) {
        boolean notifGranted = Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU
            || getPermissionState("notifications") == PermissionState.GRANTED;
        boolean exactAllowed = true;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            AlarmManager am = (AlarmManager) getContext().getSystemService(Context.ALARM_SERVICE);
            exactAllowed = am == null || am.canScheduleExactAlarms();
        }
        JSObject res = new JSObject();
        res.put("ok", true);
        res.put("notificationsGranted", notifGranted);
        res.put("exactAlarmAllowed", exactAllowed);
        call.resolve(res);
    }

    @PluginMethod
    public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        }
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void syncAlarms(PluginCall call) {
        String alarmsJson = call.getString("alarmsJson", "[]");
        String espIp = call.getString("espIp", "192.168.4.1");
        boolean robotSync = Boolean.TRUE.equals(call.getBoolean("robotSync", true));
        boolean robotWater = Boolean.TRUE.equals(call.getBoolean("robotWater", true));
        int handMin = call.getInt("handMin", 0);
        int handMax = call.getInt("handMax", 45);
        int dirMin = call.getInt("dirMin", 30);
        int dirMax = call.getInt("dirMax", 165);
        Double waterOnObj = call.getDouble("waterOn", 1.0);
        Double waterOffObj = call.getDouble("waterOff", 1.0);
        double waterOn = waterOnObj != null ? waterOnObj : 1.0;
        double waterOff = waterOffObj != null ? waterOffObj : 1.0;

        AlarmScheduler.saveConfigAndSchedule(
            getContext(),
            alarmsJson,
            espIp,
            robotSync,
            robotWater,
            handMin,
            handMax,
            dirMin,
            dirMax,
            waterOn,
            waterOff
        );

        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void startNativeAlarm(PluginCall call) {
        String id = call.getString("id", "test");
        String label = call.getString("label", "Alarm");
        boolean snooze = Boolean.TRUE.equals(call.getBoolean("snooze", true));
        boolean isSnooze = Boolean.TRUE.equals(call.getBoolean("isSnooze", false));
        boolean audioEnabled = Boolean.TRUE.equals(call.getBoolean("audioEnabled", true));

        Intent svc = new Intent(getContext(), AlarmService.class);
        svc.setAction(AlarmService.ACTION_START);
        svc.putExtra(AlarmReceiver.EXTRA_ALARM_ID, id);
        svc.putExtra(AlarmReceiver.EXTRA_ALARM_LABEL, label);
        svc.putExtra(AlarmReceiver.EXTRA_SNOOZE_ALLOWED, snooze);
        svc.putExtra(AlarmReceiver.EXTRA_IS_SNOOZE, isSnooze);
        svc.putExtra(AlarmService.EXTRA_AUDIO_ENABLED, audioEnabled);
        ContextCompat.startForegroundService(getContext(), svc);

        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void dismissActiveAlarm(PluginCall call) {
        Intent svc = new Intent(getContext(), AlarmService.class);
        svc.setAction(AlarmService.ACTION_DISMISS);
        getContext().startService(svc);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void snoozeActiveAlarm(PluginCall call) {
        Intent svc = new Intent(getContext(), AlarmService.class);
        svc.setAction(AlarmService.ACTION_SNOOZE);
        getContext().startService(svc);
        call.resolve(new JSObject().put("ok", true));
    }

    @PluginMethod
    public void getActiveAlarmState(PluginCall call) {
        SharedPreferences sp = AlarmScheduler.prefs(getContext());
        String activeRaw = sp.getString(AlarmScheduler.KEY_ACTIVE_RING_JSON, null);
        String lastDismissed = sp.getString(AlarmScheduler.KEY_LAST_DISMISSED_ID, "");
        String alarmsJson = sp.getString(AlarmScheduler.KEY_ALARMS_JSON, "");

        JSObject res = new JSObject();
        res.put("active", false);
        res.put("lastDismissedId", lastDismissed);
        res.put("alarmsJson", alarmsJson);

        if (activeRaw != null) {
            try {
                JSONObject obj = new JSONObject(activeRaw);
                res.put("active", obj.optBoolean("active", false));
                res.put("id", obj.optString("id", ""));
                res.put("label", obj.optString("label", "Alarm"));
                res.put("snooze", obj.optBoolean("snooze", true));
                res.put("isSnooze", obj.optBoolean("isSnooze", false));
            } catch (Exception ignored) {}
        }

        if (!lastDismissed.isEmpty()) {
            sp.edit().remove(AlarmScheduler.KEY_LAST_DISMISSED_ID).apply();
        }
        call.resolve(res);
    }
}
