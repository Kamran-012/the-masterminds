package app.goride.callupload;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.database.Cursor;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.CallLog;
import android.telecom.TelecomManager;
import android.telephony.TelephonyManager;

import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Runs while the switch is on. When a call rings it answers at once, turns on the speaker and plays the chosen
 * greeting out loud so the caller hears it through the microphone; when the call ends it waits for the
 * phone's own call recorder to save the file, then uploads the newest recording with the caller's number.
 */
public class CallService extends Service {
    private static final String CHANNEL = "goride_calls";
    private static final int NOTIFICATION_ID = 7;
    private static final long ANSWER_AFTER_MS = 300;
    private static final long GREETING_AFTER_MS = 700;
    private static final long WAIT_FOR_FILE_MS = 5_000;

    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private String lastState = TelephonyManager.EXTRA_STATE_IDLE;
    private String caller = null;
    private long answeredAt = 0;
    private MediaPlayer player = null;

    private final BroadcastReceiver phoneState = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            String state = intent.getStringExtra(TelephonyManager.EXTRA_STATE);
            @SuppressWarnings("deprecation")
            String number = intent.getStringExtra(TelephonyManager.EXTRA_INCOMING_NUMBER);
            if (state == null) return;
            if (TelephonyManager.EXTRA_STATE_RINGING.equals(state)) {
                if (number != null && !number.isEmpty()) caller = number;
                if (!state.equals(lastState)) {
                    Store.log(CallService.this, "Ringing" + (caller != null ? " from " + caller : "") + ". Answering…");
                    main.postDelayed(CallService.this::answer, ANSWER_AFTER_MS);
                }
            } else if (TelephonyManager.EXTRA_STATE_OFFHOOK.equals(state) && !state.equals(lastState)) {
                answeredAt = System.currentTimeMillis();
                Store.log(CallService.this, "Call answered.");
                // The phone's own speaker is cut out by echo cancellation, so the laptop plays the greeting instead.
                worker.execute(() -> Uploader.ring(CallService.this));
                main.postDelayed(CallService.this::playGreeting, GREETING_AFTER_MS);
            } else if (TelephonyManager.EXTRA_STATE_IDLE.equals(state) && !state.equals(lastState)) {
                stopGreeting();
                if (answeredAt > 0) callEnded(caller, answeredAt);
                else if (TelephonyManager.EXTRA_STATE_RINGING.equals(lastState)) Store.log(CallService.this, "Missed call, nothing to upload.");
                caller = null;
                answeredAt = 0;
            }
            lastState = state;
        }
    };

    @Override public void onCreate() {
        super.onCreate();
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "GoRide calls", NotificationManager.IMPORTANCE_LOW));
        Notification n = new Notification.Builder(this, CHANNEL)
            .setSmallIcon(android.R.drawable.sym_call_incoming)
            .setContentTitle("GoRide is answering calls")
            .setContentText("Calls are answered, recorded and sent to GoRide.")
            .setOngoing(true)
            .build();
        if (Build.VERSION.SDK_INT >= 34) startForeground(NOTIFICATION_ID, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        else startForeground(NOTIFICATION_ID, n);
        IntentFilter filter = new IntentFilter(TelephonyManager.ACTION_PHONE_STATE_CHANGED);
        if (Build.VERSION.SDK_INT >= 33) registerReceiver(phoneState, filter, Context.RECEIVER_EXPORTED);
        else registerReceiver(phoneState, filter);
        Store.setRunning(this, true);
        Store.log(this, "Started. Waiting for calls.");
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) { return START_STICKY; }

    @Override public void onDestroy() {
        try { unregisterReceiver(phoneState); } catch (Exception ignored) {}
        main.removeCallbacksAndMessages(null);
        stopGreeting();
        worker.shutdown();
        Store.setRunning(this, false);
        Store.log(this, "Stopped.");
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }

    @SuppressWarnings("deprecation")
    private void answer() {
        if (!TelephonyManager.EXTRA_STATE_RINGING.equals(lastState)) return;
        try {
            TelecomManager tm = getSystemService(TelecomManager.class);
            tm.acceptRingingCall();
        } catch (SecurityException e) {
            Store.log(this, "Couldn't answer: allow the Phone permission for GoRide Calls.");
        } catch (Exception e) {
            Store.log(this, "Couldn't answer (" + e.getClass().getSimpleName() + "). Answer by hand; the recording is still sent.");
        }
    }

    /** Speaker on, then the greeting at full volume, so the phone's microphone carries it to the caller. */
    @SuppressWarnings("deprecation")
    private void playGreeting() {
        String chosen = Store.greeting(this);
        if (chosen.isEmpty() || !TelephonyManager.EXTRA_STATE_OFFHOOK.equals(lastState)) return;
        AudioManager am = getSystemService(AudioManager.class);
        try {
            am.setSpeakerphoneOn(true);
            if (Build.VERSION.SDK_INT >= 31) {
                for (AudioDeviceInfo d : am.getAvailableCommunicationDevices()) {
                    if (d.getType() == AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) { am.setCommunicationDevice(d); break; }
                }
            }
            am.setStreamVolume(AudioManager.STREAM_MUSIC, am.getStreamMaxVolume(AudioManager.STREAM_MUSIC), 0);
        } catch (Exception e) {
            Store.log(this, "Couldn't turn on the speaker (" + e.getClass().getSimpleName() + ").");
        }
        try {
            stopGreeting();
            player = new MediaPlayer();
            player.setAudioAttributes(new AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build());
            player.setDataSource(this, Uri.parse(chosen));
            player.setOnCompletionListener(mp -> { Store.log(this, "Greeting played. The caller can speak now."); stopGreeting(); });
            player.prepare();
            player.start();
            Store.log(this, "Playing the greeting (" + Math.round(player.getDuration() / 1000.0) + " s)…");
        } catch (Exception e) {
            Store.log(this, "Couldn't play the greeting (" + e.getClass().getSimpleName() + "). Choose the file again.");
            stopGreeting();
        }
    }

    private void stopGreeting() {
        if (player == null) return;
        try { player.release(); } catch (Exception ignored) {}
        player = null;
    }

    private void callEnded(String number, long startedAt) {
        Store.log(this, "Call ended. Looking for the recording…");
        main.postDelayed(() -> worker.execute(() -> {
            String phone = number != null && !number.isEmpty() ? number : lastIncomingNumber();
            if (phone == null) { Store.log(this, "No caller number (allow Call logs). Not sent."); return; }
            File file = Uploader.newestRecording(startedAt - 10_000);
            if (file == null) {
                Store.log(this, "No recording found. Turn on auto record calls, and allow All files access.");
                return;
            }
            String id = phone.replaceAll("[^0-9]", "") + "-" + startedAt;
            Store.log(this, "Sending " + file.getName() + "…");
            Uploader.upload(this, file, phone, id);
        }), WAIT_FOR_FILE_MS);
    }

    /** The number of the latest incoming call, from the call log, when the ringing broadcast didn't carry it. */
    private String lastIncomingNumber() {
        try (Cursor c = getContentResolver().query(CallLog.Calls.CONTENT_URI,
                new String[] { CallLog.Calls.NUMBER }, CallLog.Calls.TYPE + " = " + CallLog.Calls.INCOMING_TYPE,
                null, CallLog.Calls.DATE + " DESC")) {
            if (c != null && c.moveToFirst()) return c.getString(0);
        } catch (SecurityException ignored) {
        }
        return null;
    }
}
