package app.goride.callupload;

import android.content.Context;
import android.os.Environment;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;

/** Finds the newest call recording and sends it to GoRide's /api/voice/recordings. */
final class Uploader {
    static final long MAX_BYTES = 1024 * 1024; // the server's limit
    private static final int TRIES = 5;
    private static final long RETRY_MS = 60_000;

    // Where Samsung (and some other phones) keep call recordings.
    private static final String[] FOLDERS = {
        "Recordings/Call", "Call", "Recordings", "Music/Recordings/Call", "MIUI/sound_recorder/call_rec", "Recordings/Call recordings"
    };

    private Uploader() {}

    /** The newest audio file in the call-recording folders changed at or after sinceMs, or null. */
    static File newestRecording(long sinceMs) {
        File root = Environment.getExternalStorageDirectory();
        File best = null;
        for (String folder : FOLDERS) {
            File dir = new File(root, folder);
            File[] files = dir.listFiles();
            if (files == null) continue;
            for (File f : files) {
                if (!f.isFile() || mimeFor(f.getName()) == null) continue;
                if (f.lastModified() < sinceMs) continue;
                if (best == null || f.lastModified() > best.lastModified()) best = f;
            }
        }
        return best;
    }

    static String mimeFor(String name) {
        String n = name.toLowerCase();
        if (n.endsWith(".m4a") || n.endsWith(".mp4")) return "audio/mp4";
        if (n.endsWith(".mp3")) return "audio/mpeg";
        if (n.endsWith(".aac")) return "audio/aac";
        if (n.endsWith(".ogg") || n.endsWith(".opus")) return "audio/ogg";
        if (n.endsWith(".wav")) return "audio/wav";
        if (n.endsWith(".amr")) return "audio/amr"; // the server refuses it; logged so the team can change the format
        return null;
    }

    /** Tell GoRide the phone just answered, so /greeting.html on the laptop plays the greeting. Background thread. */
    static void ring(Context c) {
        String secret = Store.secret(c);
        if (secret.isEmpty()) return;
        HttpURLConnection con = null;
        try {
            con = (HttpURLConnection) new URL(Store.server(c) + "/api/voice/ring").openConnection();
            con.setRequestMethod("POST");
            con.setConnectTimeout(5_000);
            con.setReadTimeout(5_000);
            con.setRequestProperty("Authorization", "Bearer " + secret);
            con.setDoOutput(true);
            try (OutputStream out = con.getOutputStream()) { out.write(new byte[0]); }
            int code = con.getResponseCode();
            Store.log(c, code == 200 ? "Told the laptop to play the greeting." : "Greeting signal refused (" + code + ").");
        } catch (Exception e) {
            Store.log(c, "Couldn't signal the laptop (" + e.getClass().getSimpleName() + ").");
        } finally {
            if (con != null) con.disconnect();
        }
    }

    /** Upload with retries. Deletes the file after GoRide answers 200. Runs on a background thread. */
    static void upload(Context c, File file, String phone, String id) {
        String secret = Store.secret(c);
        if (secret.isEmpty()) { Store.log(c, "No upload secret saved. Open the app and save it."); return; }
        if (file.length() > MAX_BYTES) { Store.log(c, file.getName() + " is over 1 MB, not sent. Keep calls short."); return; }
        for (int attempt = 1; attempt <= TRIES; attempt++) {
            try {
                Result r = send(c, file, phone, id, secret);
                if (r.status == 200) {
                    boolean gone = file.delete();
                    Store.log(c, "Sent " + phone + ": " + r.summary + (gone ? ". Recording deleted." : ". Couldn't delete the recording (allow All files access)."));
                    return;
                }
                if (r.status == 429 || r.status == 503 || r.status >= 500) {
                    Store.log(c, "GoRide busy (" + r.status + "), trying again in a minute. " + r.summary);
                } else {
                    Store.log(c, "GoRide refused the upload (" + r.status + "): " + r.summary + (r.status == 401 ? " Check the secret." : ""));
                    return;
                }
            } catch (Exception e) {
                Store.log(c, "No connection (" + e.getClass().getSimpleName() + "), trying again in a minute.");
            }
            try { Thread.sleep(RETRY_MS); } catch (InterruptedException ie) { return; }
        }
        Store.log(c, "Gave up on " + file.getName() + " after " + TRIES + " tries. It is still on the phone.");
    }

    private static final class Result {
        final int status; final String summary;
        Result(int status, String summary) { this.status = status; this.summary = summary; }
    }

    private static Result send(Context c, File file, String phone, String id, String secret) throws Exception {
        String url = Store.server(c) + "/api/voice/recordings?phone=" + URLEncoder.encode(phone, "UTF-8")
            + "&id=" + URLEncoder.encode(id, "UTF-8");
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setRequestMethod("POST");
        conn.setConnectTimeout(20_000);
        conn.setReadTimeout(60_000);
        conn.setDoOutput(true);
        conn.setRequestProperty("Authorization", "Bearer " + secret);
        conn.setRequestProperty("Content-Type", mimeFor(file.getName()));
        conn.setFixedLengthStreamingMode(file.length());
        try (InputStream in = new FileInputStream(file); OutputStream out = conn.getOutputStream()) {
            byte[] buf = new byte[16 * 1024];
            int n;
            while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        }
        int status = conn.getResponseCode();
        InputStream body = status < 400 ? conn.getInputStream() : conn.getErrorStream();
        String text = "";
        if (body != null) {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = body.read(buf)) > 0) bytes.write(buf, 0, n);
            body.close();
            text = bytes.toString(StandardCharsets.UTF_8.name());
        }
        conn.disconnect();
        return new Result(status, summarise(text));
    }

    /** "booked R123", "not clear, rider sent an SMS", or the server's error. */
    private static String summarise(String json) {
        try {
            JSONObject o = new JSONObject(json);
            String action = o.optString("action", "");
            if ("booked".equals(action)) return "ride booked " + o.optString("rideId", "");
            if ("unclear".equals(action)) return "not clear, rider asked by SMS to call again (heard: " + o.optString("transcript", "nothing") + ")";
            if ("handoff".equals(action)) return "needs a person (" + o.optString("reason", "") + ")";
            return o.optString("error", json);
        } catch (Exception e) {
            return json.length() > 120 ? json.substring(0, 120) : json;
        }
    }
}
