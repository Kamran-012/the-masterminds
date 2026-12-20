package app.goride.callupload;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.text.InputType;
import android.view.ViewGroup;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.ArrayList;
import java.util.List;

/** One screen: server, secret, Start/Stop, the permissions it needs, and what happened lately. */
public class MainActivity extends Activity {
    private EditText server, secret;
    private TextView status, log;

    @Override protected void onCreate(Bundle b) {
        super.onCreate(b);
        int pad = (int) (16 * getResources().getDisplayMetrics().density);
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("GoRide Calls");
        title.setTextSize(22);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        col.addView(title);

        TextView help = new TextView(this);
        help.setText("Answers calls to this phone, then sends each call recording to GoRide to book the ride. "
            + "Turn on auto record calls in the Phone app first.");
        col.addView(help);

        server = field("GoRide address", Store.server(this), false);
        col.addView(server);
        secret = field(Store.secret(this).isEmpty() ? "Upload secret (from Vercel)" : "Upload secret saved (type to change)", "", true);
        col.addView(secret);

        col.addView(button("1. Allow permissions", v -> askPermissions()));
        col.addView(button("2. Allow All files access", v -> askFilesAccess()));
        col.addView(button("3. Don't put this app to sleep", v -> askBattery()));
        col.addView(button("4. Choose greeting audio (optional)", v -> chooseGreeting()));
        col.addView(button("Save and start", v -> start()));
        col.addView(button("Stop", v -> {
            stopService(new Intent(this, CallService.class));
            refresh();
        }));

        status = new TextView(this);
        status.setTypeface(Typeface.DEFAULT_BOLD);
        status.setPadding(0, pad, 0, pad / 2);
        col.addView(status);

        log = new TextView(this);
        log.setTypeface(Typeface.MONOSPACE);
        log.setTextSize(12);
        col.addView(log);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(col);
        setContentView(scroll);
    }

    @Override protected void onResume() {
        super.onResume();
        refresh();
    }

    private EditText field(String hint, String value, boolean hidden) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setText(value);
        e.setSingleLine(true);
        e.setInputType(hidden ? InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD : InputType.TYPE_TEXT_VARIATION_URI);
        return e;
    }

    private Button button(String text, android.view.View.OnClickListener l) {
        Button btn = new Button(this);
        btn.setText(text);
        btn.setAllCaps(false);
        btn.setOnClickListener(l);
        btn.setLayoutParams(new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return btn;
    }

    private static final int PICK_GREETING = 42;

    private void chooseGreeting() {
        Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        pick.addCategory(Intent.CATEGORY_OPENABLE);
        pick.setType("audio/*");
        startActivityForResult(pick, PICK_GREETING);
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request != PICK_GREETING || result != RESULT_OK || data == null || data.getData() == null) return;
        Uri uri = data.getData();
        try {
            getContentResolver().takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        } catch (Exception ignored) {
        }
        Store.setGreeting(this, uri.toString());
        Store.log(this, "Greeting chosen. It plays to every caller right after the call is answered.");
        refresh();
    }

    private void askPermissions() {
        List<String> want = new ArrayList<>();
        want.add(Manifest.permission.READ_PHONE_STATE);
        want.add(Manifest.permission.READ_CALL_LOG);
        want.add(Manifest.permission.ANSWER_PHONE_CALLS);
        if (Build.VERSION.SDK_INT >= 33) {
            want.add(Manifest.permission.READ_MEDIA_AUDIO);
            want.add(Manifest.permission.POST_NOTIFICATIONS);
        } else {
            want.add(Manifest.permission.READ_EXTERNAL_STORAGE);
        }
        List<String> missing = new ArrayList<>();
        for (String p : want) if (checkSelfPermission(p) != PackageManager.PERMISSION_GRANTED) missing.add(p);
        if (missing.isEmpty()) { Store.log(this, "Permissions already allowed."); refresh(); return; }
        requestPermissions(missing.toArray(new String[0]), 1);
    }

    @Override public void onRequestPermissionsResult(int code, String[] perms, int[] results) {
        super.onRequestPermissionsResult(code, perms, results);
        refresh();
    }

    private void askFilesAccess() {
        if (Environment.isExternalStorageManager()) { Store.log(this, "All files access already allowed."); refresh(); return; }
        try {
            startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName())));
        } catch (Exception e) {
            startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
        }
    }

    private void askBattery() {
        PowerManager pm = getSystemService(PowerManager.class);
        if (pm.isIgnoringBatteryOptimizations(getPackageName())) { Store.log(this, "Already allowed to run in the background."); refresh(); return; }
        startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
    }

    private void start() {
        Store.save(this, server.getText().toString(), secret.getText().toString());
        secret.setText("");
        secret.setHint("Upload secret saved (type to change)");
        if (Store.secret(this).length() < 32) { Store.log(this, "The upload secret looks too short. Paste the whole value from Vercel."); refresh(); return; }
        Intent i = new Intent(this, CallService.class);
        startForegroundService(i);
        refresh();
    }

    private void refresh() {
        List<String> missing = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) missing.add("Phone");
        if (checkSelfPermission(Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) missing.add("Call logs");
        if (checkSelfPermission(Manifest.permission.ANSWER_PHONE_CALLS) != PackageManager.PERMISSION_GRANTED) missing.add("Answer calls");
        if (!Environment.isExternalStorageManager()) missing.add("All files access");
        PowerManager pm = getSystemService(PowerManager.class);
        if (!pm.isIgnoringBatteryOptimizations(getPackageName())) missing.add("Battery");
        String state = Store.running(this) ? "Running: calls are answered and sent." : "Stopped.";
        status.setText(state + (missing.isEmpty() ? "" : "\nStill needed: " + String.join(", ", missing)));
        log.setText(Store.logText(this));
    }
}
