package app.localpdf;

import android.content.Context;
import android.content.SharedPreferences;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class PremiumAccess {
    private final SharedPreferences preferences;
    private final Set<String> premium = new HashSet<>();

    PremiumAccess(Context context) {
        preferences = context.getSharedPreferences("premium-access", Context.MODE_PRIVATE);
        try (InputStream stream = context.getAssets().open("tools/purchase-config.json")) {
            ByteArrayOutputStream data = new ByteArrayOutputStream();
            byte[] buffer = new byte[1024];
            for (int count; (count = stream.read(buffer)) != -1; ) data.write(buffer, 0, count);
            JSONArray paths = new JSONObject(data.toString(StandardCharsets.UTF_8.name()))
                    .getJSONArray("premiumTools");
            for (int index = 0; index < paths.length(); index++) premium.add(paths.getString(index));
        } catch (IOException | JSONException failure) {
            throw new IllegalStateException("The bundled premium tool catalog is invalid.", failure);
        }
        trialActive(preferences);
    }

    boolean locked(String tool) {
        return premium.contains(tool) && !trialActive(preferences);
    }

    boolean premium(String tool) {
        return premium.contains(tool);
    }

    /** Whole days left in the free trial, rounded up; 0 once it has ended. */
    int trialDaysLeft() {
        long now = System.currentTimeMillis();
        long latest = preferences.getLong("latest-seen", 0);
        long first = recordTrial(preferences, now, latest);
        return Trial.daysLeft(first, latest, now);
    }

    private static boolean trialActive(SharedPreferences preferences) {
        long now = System.currentTimeMillis();
        long latest = preferences.getLong("latest-seen", 0);
        long first = recordTrial(preferences, now, latest);
        return Trial.active(first, latest, now);
    }

    /** Starts the trial on first use and remembers the latest time seen; returns the start. */
    private static long recordTrial(SharedPreferences preferences, long now, long latest) {
        long first = preferences.getLong("trial-start", 0);
        if (first == 0) {
            first = now;
            preferences.edit().putLong("trial-start", first).apply();
        }
        if (now > latest) preferences.edit().putLong("latest-seen", now).apply();
        assert first > 0;
        return first;
    }
}
