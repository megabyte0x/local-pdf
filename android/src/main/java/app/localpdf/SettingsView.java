package app.localpdf;

import android.content.Context;
import android.view.Gravity;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

/** The Settings tab: appearance, Pro trial, privacy and about. */
final class SettingsView extends ScrollView {
    static final String PRIVACY_URL = "https://megabyte0x.github.io/local-pdf/privacy.html";

    /** What Settings asks its activity to do. */
    interface Actions {
        void setAppearance(String appearance);
        void showPro();
        void openPrivacyPolicy();
        void showLicenses();
    }

    private static final int MAX_CONTENT_WIDTH_DP = 640;
    private static final int ROW_MIN_HEIGHT_DP = 52;
    private static final String[] APPEARANCE_LABELS = {"System", "Light", "Dark"};
    private final Context context;
    private final Theme theme;
    private final Actions actions;

    SettingsView(Context context, Theme theme, String appearance, int trialDaysLeft,
            String version, Actions actions) {
        super(context);
        assert Theme.isAppearance(appearance) && actions != null && trialDaysLeft >= 0;
        assert APPEARANCE_LABELS.length == Theme.APPEARANCES.length;
        this.context = context;
        this.theme = theme;
        this.actions = actions;
        // Transparent: the shell's backdrop shows through, and content scrolls under the bar.
        setFillViewport(true);
        FrameLayout wrapper = new FrameLayout(context);
        addView(wrapper, new LayoutParams(-1, -2));
        LinearLayout body = Ui.column(context);
        body.setPadding(dp(20), dp(28), dp(20), dp(28));
        int widthPx = Math.min(getResources().getDisplayMetrics().widthPixels,
                dp(MAX_CONTENT_WIDTH_DP));
        wrapper.addView(body, new FrameLayout.LayoutParams(widthPx, -2,
                Gravity.CENTER_HORIZONTAL));

        body.addView(Ui.title(context, theme, "Settings"));
        section(body, "Appearance");
        body.addView(appearance(appearance), Ui.spaced(context, -1, -2, 8));
        body.addView(Ui.text(context, "Tool pages follow the same choice.", 12, theme.muted,
                false), Ui.spaced(context, -1, -2, 6));

        section(body, "Local PDF Pro");
        LinearLayout pro = panel(body);
        add(pro, linkRow("Trial", trialDaysLeft > 0
                ? HomeView.daysLeftLabel(trialDaysLeft) + " ›" : "Ended ›", theme.pro,
                actions::showPro));

        section(body, "Privacy");
        LinearLayout privacy = panel(body);
        Analytics analytics = Analytics.get(context);
        if (analytics.available()) add(privacy, analyticsRow(analytics));
        add(privacy, linkRow("Privacy policy", "›", theme.muted, actions::openPrivacyPolicy));

        section(body, "About");
        LinearLayout about = panel(body);
        add(about, linkRow("Open-source licenses", "›", theme.muted, actions::showLicenses));
        add(about, valueRow("Version", version));
        assert body.getParent() == wrapper;
    }

    private void section(LinearLayout body, String label) {
        body.addView(Ui.heading(context, theme.muted, label, 13),
                Ui.spaced(context, -1, -2, 22));
    }

    private LinearLayout panel(LinearLayout body) {
        LinearLayout panel = Ui.column(context);
        panel.setBackground(Ui.glass(context, theme, Ui.CARD_RADIUS_DP));
        panel.setClipToOutline(true);
        body.addView(panel, Ui.spaced(context, -1, -2, 8));
        return panel;
    }

    /** Adds a row, with a hairline above every row after the first. */
    private void add(LinearLayout panel, View row) {
        if (panel.getChildCount() > 0) {
            View divider = new View(context);
            divider.setBackgroundColor(theme.divider);
            panel.addView(divider, new LinearLayout.LayoutParams(-1, dp(1)));
        }
        panel.addView(row, new LinearLayout.LayoutParams(-1, -2));
    }

    private LinearLayout appearance(String selected) {
        LinearLayout track = new LinearLayout(context);
        track.setPadding(dp(4), dp(4), dp(4), dp(4));
        track.setBackground(Ui.glass(context, theme, 16));
        track.setContentDescription("Appearance");
        for (int index = 0; index < Theme.APPEARANCES.length; index++) {
            String value = Theme.APPEARANCES[index];
            boolean active = value.equals(selected);
            TextView segment = Ui.text(context, APPEARANCE_LABELS[index], 14, theme.text, active);
            segment.setGravity(Gravity.CENTER);
            segment.setMinHeight(dp(44));
            segment.setFocusable(true);
            segment.setClickable(true);
            if (active) {
                segment.setBackground(Ui.background(context, theme.glass.navSelected, 0, 12));
            }
            Ui.pressable(segment, theme);
            markRadio(segment, active);
            segment.setOnClickListener(view -> {
                if (!active) actions.setAppearance(value);
            });
            LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, -2, 1);
            if (index > 0) size.leftMargin = dp(4);
            track.addView(segment, size);
        }
        return track;
    }

    private static void markRadio(View view, boolean checked) {
        view.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(
                    View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(RadioButton.class.getName());
                info.setCheckable(true);
                info.setChecked(checked);
            }
        });
    }

    private LinearLayout baseRow() {
        LinearLayout row = Ui.row(context);
        row.setMinimumHeight(dp(ROW_MIN_HEIGHT_DP));
        row.setPadding(dp(14), dp(8), dp(14), dp(8));
        return row;
    }

    private View linkRow(String label, String value, int valueColor, Runnable action) {
        assert action != null;
        LinearLayout row = baseRow();
        row.addView(Ui.text(context, label, 15, theme.text, false),
                new LinearLayout.LayoutParams(0, -2, 1));
        row.addView(Ui.text(context, value, 14, valueColor, valueColor == theme.pro));
        row.setContentDescription(label + ". " + value.replace("›", "").trim());
        Ui.setButtonRole(row);
        row.setFocusable(true);
        row.setClickable(true);
        Ui.pressable(row, theme);
        row.setOnClickListener(view -> action.run());
        for (int index = 0; index < row.getChildCount(); index++) {
            row.getChildAt(index).setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }
        return row;
    }

    private View valueRow(String label, String value) {
        LinearLayout row = baseRow();
        row.addView(Ui.text(context, label, 15, theme.text, false),
                new LinearLayout.LayoutParams(0, -2, 1));
        row.addView(Ui.text(context, value, 14, theme.muted, false));
        row.setFocusable(true);
        row.setContentDescription(label + " " + value);
        return row;
    }

    private View analyticsRow(Analytics analytics) {
        assert analytics.available();
        LinearLayout row = baseRow();
        row.setMinimumHeight(dp(64));
        LinearLayout copy = Ui.column(context);
        copy.addView(Ui.text(context, "Share anonymous usage counts", 15, theme.text, false));
        copy.addView(Ui.text(context, "Tool names only. Never files or filenames.", 12,
                theme.muted, false), Ui.spaced(context, -2, -2, 2));
        row.addView(copy, new LinearLayout.LayoutParams(0, -2, 1));
        Switch toggle = new Switch(context);
        toggle.setChecked(analytics.enabled());
        toggle.setContentDescription("Share anonymous usage counts. "
                + "Tool names only. Never files or filenames.");
        toggle.setOnCheckedChangeListener((view, checked) -> analytics.setEnabled(checked));
        LinearLayout.LayoutParams toggleSize = new LinearLayout.LayoutParams(-2, -2);
        toggleSize.leftMargin = dp(12);
        row.addView(toggle, toggleSize);
        copy.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        row.setOnClickListener(view -> toggle.toggle());
        // The switch carries the label for accessibility; the row only widens the touch area.
        row.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        Ui.pressable(row, theme);
        return row;
    }

    private int dp(float value) { return Ui.dp(context, value); }
}
