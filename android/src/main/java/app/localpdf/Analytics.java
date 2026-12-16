package app.localpdf;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Proxy;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class Analytics {
    static final String DISCLOSURE = "Help improve Local PDF by sharing which screens and tools "
            + "you use and whether a tool succeeds. No document contents, filenames, or "
            + "identifiers are sent. You can turn this off in Settings.";
    private static final int QUEUE_LIMIT = 100;
    private static final int BATCH_LIMIT = 20;
    private static final int TIMEOUT_MS = 10_000;
    private static final String CONSENT = "consent";
    private static Analytics instance;
    enum Event { screen_view, tool_start, tool_complete, tool_fail }

    private final SharedPreferences preferences;
    private final URL endpoint;
    private final String projectKey;
    private final ScheduledExecutorService executor = Executors.newSingleThreadScheduledExecutor();
    private final ArrayDeque<JSONObject> queue = new ArrayDeque<>();
    private boolean scheduled;
    private HttpsURLConnection active;
    private int generation;

    static synchronized Analytics get(Context context) {
        if (instance == null) instance = new Analytics(context.getApplicationContext());
        return instance;
    }

    private Analytics(Context context) {
        preferences = context.getSharedPreferences("anonymous_analytics", Context.MODE_PRIVATE);
        URL configured = null;
        String key = null;
        try (BufferedReader file = new BufferedReader(new InputStreamReader(
                context.getAssets().open("posthog-config.json"), StandardCharsets.UTF_8))) {
            JSONObject config = new JSONObject(file.readLine());
            URL candidate = new URL(config.getString("endpoint"));
            String token = config.getString("key");
            if ("https".equals(candidate.getProtocol()) && !candidate.getHost().isEmpty()
                    && token.startsWith("phc_")) {
                configured = candidate;
                key = token;
            }
        } catch (IOException | JSONException | RuntimeException ignored) {}
        endpoint = configured;
        projectKey = key;
    }

    boolean available() { return endpoint != null; }
    boolean decided() { return preferences.contains(CONSENT); }
    boolean enabled() { return available() && preferences.getBoolean(CONSENT, false); }

    synchronized void setEnabled(boolean enabled) {
        if (!available()) return;
        preferences.edit().putBoolean(CONSENT, enabled).apply();
        if (!enabled) {
            generation++;
            queue.clear();
            if (active != null) active.disconnect();
        }
    }

    synchronized void record(Event event, String surface) {
        if (!enabled() || surface == null || !(Tool.find(surface) != null
                || surface.equals("home") || surface.equals("reader"))) return;
        try {
            JSONObject properties = new JSONObject().put("surface", surface)
                    .put("$process_person_profile", false).put("$geoip_disable", true);
            JSONObject entry = new JSONObject().put("event", event.name())
                    .put("distinct_id", "anonymous").put("properties", properties);
            if (queue.size() == QUEUE_LIMIT) queue.removeFirst();
            queue.addLast(entry);
            schedule(5);
        } catch (JSONException ignored) {}
    }

    private void schedule(int delaySeconds) {
        if (scheduled || queue.isEmpty()) return;
        scheduled = true;
        executor.schedule(this::flush, delaySeconds, TimeUnit.SECONDS);
    }

    private void flush() {
        final List<JSONObject> batch = new ArrayList<>();
        final int consentGeneration;
        HttpsURLConnection connection = null;
        synchronized (this) {
            if (!enabled() || queue.isEmpty()) {
                scheduled = false;
                return;
            }
            consentGeneration = generation;
            for (JSONObject entry : queue) {
                batch.add(entry);
                if (batch.size() == BATCH_LIMIT) break;
            }
            try {
                connection = (HttpsURLConnection) endpoint.openConnection(Proxy.NO_PROXY);
                connection.setInstanceFollowRedirects(false);
                connection.setConnectTimeout(TIMEOUT_MS);
                connection.setReadTimeout(TIMEOUT_MS);
                connection.setUseCaches(false);
                connection.setRequestMethod("POST");
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("User-Agent", "Local PDF");
                connection.setDoOutput(true);
                active = connection;
            } catch (IOException | RuntimeException ignored) {}
        }
        boolean sent = false;
        if (connection != null) {
            try {
                byte[] data = new JSONObject().put("api_key", projectKey)
                        .put("batch", new JSONArray(batch)).toString().getBytes(StandardCharsets.UTF_8);
                connection.setFixedLengthStreamingMode(data.length);
                synchronized (this) {
                    if (consentGeneration != generation) return;
                }
                try (OutputStream output = connection.getOutputStream()) {
                    synchronized (this) {
                        if (consentGeneration != generation) return;
                    }
                    output.write(data);
                }
                int status = connection.getResponseCode();
                sent = status >= 200 && status < 300;
            } catch (IOException | JSONException | RuntimeException ignored) {
            } finally {
                connection.disconnect();
                finish(consentGeneration, batch, sent);
            }
        } else {
            finish(consentGeneration, batch, false);
        }
    }

    private synchronized void finish(int consentGeneration, List<JSONObject> batch, boolean sent) {
        scheduled = false;
        active = null;
        if (sent && consentGeneration == generation) {
            for (JSONObject entry : batch) queue.remove(entry);
        }
        if (enabled()) schedule(sent ? 5 : 60);
    }
}
