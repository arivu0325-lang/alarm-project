package com.duff.clockrobohub;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

import androidx.core.content.ContextCompat;

public class AlarmReceiver extends BroadcastReceiver {
    public static final String ACTION_TRIGGER_ALARM = "com.duff.clockrobohub.TRIGGER_ALARM";
    public static final String ACTION_DISMISS = "com.duff.clockrobohub.DISMISS_ALARM";
    public static final String ACTION_SNOOZE = "com.duff.clockrobohub.SNOOZE_ALARM";

    public static final String EXTRA_ALARM_ID = "alarm_id";
    public static final String EXTRA_ALARM_LABEL = "alarm_label";
    public static final String EXTRA_SNOOZE_ALLOWED = "snooze_allowed";
    public static final String EXTRA_IS_SNOOZE = "is_snooze";

    @Override
    public void onReceive(Context context, Intent intent) {
        if (intent == null || intent.getAction() == null) return;
        String action = intent.getAction();

        if (ACTION_DISMISS.equals(action)) {
            Intent svc = new Intent(context, AlarmService.class);
            svc.setAction(AlarmService.ACTION_DISMISS);
            context.startService(svc);
            return;
        }

        if (ACTION_SNOOZE.equals(action)) {
            Intent svc = new Intent(context, AlarmService.class);
            svc.setAction(AlarmService.ACTION_SNOOZE);
            context.startService(svc);
            return;
        }

        if (ACTION_TRIGGER_ALARM.equals(action)) {
            String id = intent.getStringExtra(EXTRA_ALARM_ID);
            String label = intent.getStringExtra(EXTRA_ALARM_LABEL);
            boolean snoozeAllowed = intent.getBooleanExtra(EXTRA_SNOOZE_ALLOWED, true);
            boolean isSnooze = intent.getBooleanExtra(EXTRA_IS_SNOOZE, false);

            Intent svc = new Intent(context, AlarmService.class);
            svc.setAction(AlarmService.ACTION_START);
            svc.putExtra(EXTRA_ALARM_ID, id != null ? id : "");
            svc.putExtra(EXTRA_ALARM_LABEL, label != null ? label : "Alarm");
            svc.putExtra(EXTRA_SNOOZE_ALLOWED, snoozeAllowed);
            svc.putExtra(EXTRA_IS_SNOOZE, isSnooze);
            svc.putExtra(AlarmService.EXTRA_AUDIO_ENABLED, true);
            ContextCompat.startForegroundService(context, svc);

            // Mark one-shot disabled or schedule next repeat occurrence
            if (!isSnooze && id != null && !id.isEmpty()) {
                AlarmScheduler.markOneShotDisabled(context, id);
                AlarmScheduler.rescheduleAll(context);
            }
        }
    }
}
