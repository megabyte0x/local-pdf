package app.localpdf;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** What Pro adds. Android has no in-app purchase yet, so this screen only explains. */
public class ProActivity extends Activity {
    static final String EXTRA_TOOL_TITLE = "app.localpdf.TOOL_TITLE";
    private static final int MAX_CONTENT_WIDTH_DP = 560;
    private static final String[][] FEATURES = {
        {"Searchable scans", "OCR in 8 languages"},
        {"Auto-redact", "Hide personal details in one go"},
        {"Summaries and slides", "Summarize a PDF, turn it into PowerPoint"},
        {"Audio and handwriting", "Transcribe recordings, type up notes"},
        {"Workflows", "Chain several PDF steps"},
    };
    private Theme theme;

    static Intent intent(Context context, String lockedToolTitle) {
        Intent intent = new Intent(context, ProActivity.class);
        if (lockedToolTitle != null) intent.putExtra(EXTRA_TOOL_TITLE, lockedToolTitle);
        return intent;
    }

    @Override protected void onCreate(Bundle state) {
        theme = Theme.applyTo(this);
        super.onCreate(state);
        theme.styleBars(getWindow(), true);
        int daysLeft = new PremiumAccess(this).trialDaysLeft();
        LinearLayout root = Ui.column(this);
        root.setBackground(Ui.backdrop(theme));
        Ui.fitSystemBars(root, true, true);
        root.addView(closeRow(), new LinearLayout.LayoutParams(-1, -2));
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        FrameLayout wrapper = new FrameLayout(this);
        scroll.addView(wrapper, new ScrollView.LayoutParams(-1, -2));
        int widthPx = Math.min(getResources().getDisplayMetrics().widthPixels,
                dp(MAX_CONTENT_WIDTH_DP));
        wrapper.addView(content(daysLeft), new FrameLayout.LayoutParams(widthPx, -2,
                Gravity.CENTER_HORIZONTAL));
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        root.addView(footer(), new LinearLayout.LayoutParams(-1, -2));
        setContentView(root);
    }

    @Override protected void onResume() {
        super.onResume();
        if (Theme.resolve(this).dark != theme.dark) recreate();
    }

    private LinearLayout closeRow() {
        LinearLayout row = new LinearLayout(this);
        row.setGravity(Gravity.END);
        row.setPadding(dp(24), dp(12), dp(24), 0);
        FrameLayout close = new FrameLayout(this);
        close.setBackground(Ui.glass(this, theme, Ui.PILL_RADIUS_DP));
        close.setContentDescription("Close");
        close.setFocusable(true);
        Ui.setButtonRole(close);
        Ui.pressable(close, theme);
        close.setOnClickListener(view -> finish());
        close.addView(new Icon(this, Icon.Glyph.CLOSE, theme.text),
                new FrameLayout.LayoutParams(dp(18), dp(18), Gravity.CENTER));
        row.addView(close, new LinearLayout.LayoutParams(dp(Ui.MIN_TOUCH_DP),
                dp(Ui.MIN_TOUCH_DP)));
        return row;
    }

    private LinearLayout content(int daysLeft) {
        assert daysLeft >= 0 && daysLeft <= Trial.DURATION_DAYS;
        LinearLayout body = Ui.column(this);
        body.setPadding(dp(24), dp(8), dp(24), dp(16));
        TextView badge = Ui.text(this, daysLeft > 0
                ? "Trial: " + HomeView.daysLeftLabel(daysLeft) : "Trial ended", 13,
                theme.pro, true);
        badge.setPadding(dp(10), dp(5), dp(10), dp(5));
        badge.setBackground(Ui.background(this, theme.proSoft, 0, 10));
        body.addView(badge, new LinearLayout.LayoutParams(-2, -2));
        TextView title = Ui.title(this, theme, "Unlock Local PDF Pro");
        title.setLineSpacing(0, 1.05f);
        body.addView(title, Ui.spaced(this, -1, -2, 14));
        String lockedTool = getIntent().getStringExtra(EXTRA_TOOL_TITLE);
        String lead = lockedTool != null && daysLeft == 0
                ? lockedTool + " is a Pro tool, and the 7-day trial has ended. "
                : "";
        TextView intro = Ui.text(this, lead + "Pro tools run offline too, with no account.",
                15, theme.muted, false);
        intro.setLineSpacing(0, 1.3f);
        body.addView(intro, Ui.spaced(this, -1, -2, 14));
        LinearLayout features = Ui.column(this);
        features.setPadding(dp(18), dp(4), dp(18), dp(18));
        features.setBackground(Ui.glass(this, theme, Ui.CARD_RADIUS_DP));
        for (int index = 0; index < FEATURES.length; index++) {
            features.addView(feature(FEATURES[index][0], FEATURES[index][1]),
                    Ui.spaced(this, -1, -2, 14));
        }
        body.addView(features, Ui.spaced(this, -1, -2, 22));
        assert features.getChildCount() == FEATURES.length;
        return body;
    }

    private LinearLayout feature(String name, String detail) {
        LinearLayout row = new LinearLayout(this);
        row.addView(new Icon(this, Icon.Glyph.CHECK, theme.pro),
                new LinearLayout.LayoutParams(dp(22), dp(22)));
        LinearLayout copy = Ui.column(this);
        copy.addView(Ui.text(this, name, 15, theme.text, true));
        copy.addView(Ui.text(this, detail, 13, theme.muted, false));
        LinearLayout.LayoutParams copySize = new LinearLayout.LayoutParams(0, -2, 1);
        copySize.leftMargin = dp(12);
        row.addView(copy, copySize);
        row.setFocusable(true);
        row.setContentDescription(name + ". " + detail);
        copy.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        return row;
    }

    private LinearLayout footer() {
        LinearLayout footer = Ui.column(this);
        footer.setPadding(dp(24), dp(12), dp(24), dp(20));
        TextView notice = Ui.text(this,
                "Buying Pro isn’t available on Android yet. Free tools stay free.", 14,
                theme.text, false);
        notice.setGravity(Gravity.CENTER);
        notice.setLineSpacing(0, 1.2f);
        footer.addView(notice, new LinearLayout.LayoutParams(-1, -2));
        TextView notNow = Ui.button(this, theme, "Not now", false);
        notNow.setMinHeight(dp(54));
        notNow.setOnClickListener(view -> finish());
        footer.addView(notNow, Ui.spaced(this, -1, -2, 12));
        return footer;
    }

    private int dp(float value) { return Ui.dp(this, value); }
}
