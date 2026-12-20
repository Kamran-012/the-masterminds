package app.goride.callupload;

import android.content.Context;
import android.content.SharedPreferences;

import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Settings and the short on-screen log, kept on the phone only. */
final class Store {
    static final String DEFAULT_SERVER = "https://the-masterminds.vercel.app";
    private static final int MAX_LOG_LINES = 30;

    private Store() {}

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences("goride_calls", Context.MODE_PRIVATE);
    }

    static String server(Context c) {
        String s = prefs(c).getString("server", DEFAULT_SERVER);
        return s == null || s.trim().isEmpty() ? DEFAULT_SERVER : s.trim().replaceAll("/+$", "");
    }

    static String secret(Context c) { return prefs(c).getString("secret", ""); }

    static boolean running(Context c) { return prefs(c).getBoolean("running", false); }

    static void save(Context c, String server, String secret) {
        SharedPreferences.Editor e = prefs(c).edit().putString("server", server.trim());
        if (secret != null && !secret.trim().isEmpty()) e.putString("secret", secret.trim());
        e.apply();
    }

    static void setRunning(Context c, boolean on) { prefs(c).edit().putBoolean("running", on).apply(); }

    /** The greeting audio the user picked (a content:// address), or "" for none. */
    static String greeting(Context c) { return prefs(c).getString("greeting", ""); }

    static void setGreeting(Context c, String uri) { prefs(c).edit().putString("greeting", uri == null ? "" : uri).apply(); }

    static synchronized void log(Context c, String line) {
        String time = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date());
        String old = prefs(c).getString("log", "");
        StringBuilder all = new StringBuilder(time).append("  ").append(line).append('\n').append(old);
        String[] lines = all.toString().split("\n");
        StringBuilder kept = new StringBuilder();
        for (int i = 0; i < Math.min(lines.length, MAX_LOG_LINES); i++) kept.append(lines[i]).append('\n');
        prefs(c).edit().putString("log", kept.toString()).apply();
    }

    static String logText(Context c) {
        String s = prefs(c).getString("log", "");
        return s == null || s.isEmpty() ? "Nothing yet." : s;
    }
}
