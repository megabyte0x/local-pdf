package app.localpdf;

import android.content.Context;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.TypefaceSpan;
import android.view.Gravity;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** The Home tab: open or scan, the Pro trial, popular tools and an analytics choice. */
final class HomeView extends ScrollView {
    /** What Home asks its activity to do. */
    interface Actions {
        void openTool(Tool tool);
        void searchTools();
        void allTools();
        void showPro();
        void decideAnalytics(boolean allow);
    }

    private static final int MAX_CONTENT_WIDTH_DP = 640;
    private static final int GAP_DP = 10;
    private static final String[][] POPULAR = {
        {"merge-pdf", "Merge"}, {"compress-pdf", "Compress"},
        {"sign-pdf", "Sign"}, {Tool.PDF_IMAGES, "PDF to images"}
    };
    private static final Icon.Glyph[] POPULAR_GLYPHS = {
        Icon.Glyph.MERGE, Icon.Glyph.COMPRESS, Icon.Glyph.SIGN, Icon.Glyph.IMAGES
    };
    private final Context context;
    private final Theme theme;
    private final Actions actions;

    HomeView(Context context, Theme theme, int trialDaysLeft, boolean askAnalytics,
            Actions actions) {
        super(context);
        assert actions != null && trialDaysLeft >= 0 && trialDaysLeft <= Trial.DURATION_DAYS;
        assert POPULAR.length == POPULAR_GLYPHS.length && POPULAR.length % 2 == 0;
        this.context = context;
        this.theme = theme;
        this.actions = actions;
        setBackgroundColor(theme.bg);
        setFillViewport(true);
        setVerticalScrollBarEnabled(false);
        FrameLayout wrapper = new FrameLayout(context);
        addView(wrapper, new LayoutParams(-1, -2));
        LinearLayout body = Ui.column(context);
        body.setPadding(dp(20), dp(28), dp(20), dp(28));
        int widthPx = Math.min(getResources().getDisplayMetrics().widthPixels,
                dp(MAX_CONTENT_WIDTH_DP));
        wrapper.addView(body, new FrameLayout.LayoutParams(widthPx, -2,
                Gravity.CENTER_HORIZONTAL));

        body.addView(header());
        TextView promise = Ui.text(context, "Everything stays on this phone.", 14, theme.muted,
                false);
        body.addView(promise, Ui.spaced(context, -1, -2, 4));
        body.addView(startTiles(), Ui.spaced(context, -1, -2, 18));
        body.addView(proRow(trialDaysLeft), Ui.spaced(context, -1, -2, 18));
        if (askAnalytics) body.addView(analyticsCard(), Ui.spaced(context, -1, -2, 18));
        body.addView(Ui.heading(context, theme.text, "Popular", 17),
                Ui.spaced(context, -1, -2, 22));
        body.addView(popular(), Ui.spaced(context, -1, -2, GAP_DP));
        body.addView(allTools(), Ui.spaced(context, -1, -2, 12));
        assert body.getParent() == wrapper;
    }

    private LinearLayout header() {
        LinearLayout header = Ui.row(context);
        header.addView(Ui.title(context, theme, "Local PDF"), new LinearLayout.LayoutParams(
                0, -2, 1));
        FrameLayout search = new FrameLayout(context);
        search.setBackground(Ui.background(context, theme.panel, theme.line,
                Ui.MIN_TOUCH_DP / 2));
        search.setContentDescription("Search tools");
        Ui.setButtonRole(search);
        Ui.pressable(search, theme);
        search.setFocusable(true);
        search.setOnClickListener(view -> actions.searchTools());
        search.addView(new Icon(context, Icon.Glyph.SEARCH, theme.text),
                new FrameLayout.LayoutParams(dp(20), dp(20), Gravity.CENTER));
        header.addView(search, new LinearLayout.LayoutParams(dp(Ui.MIN_TOUCH_DP),
                dp(Ui.MIN_TOUCH_DP)));
        assert search.hasOnClickListeners();
        return header;
    }

    private LinearLayout startTiles() {
        LinearLayout row = new LinearLayout(context);
        View open = startTile(Icon.Glyph.FILE, "Open PDF", "From Files", true);
        open.setOnClickListener(view -> actions.openTool(Tool.find("open-pdf")));
        View scan = startTile(Icon.Glyph.SCAN, "Scan", "Paper to PDF", false);
        scan.setOnClickListener(view -> actions.openTool(Tool.find("scan")));
        row.addView(open, new LinearLayout.LayoutParams(0, -1, 1));
        LinearLayout.LayoutParams second = new LinearLayout.LayoutParams(0, -1, 1);
        second.leftMargin = dp(GAP_DP);
        row.addView(scan, second);
        return row;
    }

    private View startTile(Icon.Glyph glyph, String title, String note, boolean primary) {
        LinearLayout tile = Ui.column(context);
        tile.setMinimumHeight(dp(120));
        tile.setPadding(dp(16), dp(18), dp(16), dp(18));
        tile.setBackground(Ui.background(context, primary ? theme.accent : theme.panel,
                primary ? 0 : theme.line, 20));
        tile.addView(new Icon(context, glyph, primary ? theme.onAccent : theme.accent),
                new LinearLayout.LayoutParams(dp(28), dp(28)));
        tile.addView(new View(context), new LinearLayout.LayoutParams(1, 0, 1));
        tile.addView(Ui.text(context, title, 17, primary ? theme.onAccent : theme.text, true),
                Ui.spaced(context, -2, -2, 22));
        tile.addView(Ui.text(context, note, 13, primary ? theme.onAccentMuted : theme.muted,
                false), Ui.spaced(context, -2, -2, 2));
        markButton(tile, title + ". " + note);
        Ui.pressable(tile, theme);
        return tile;
    }

    private View proRow(int trialDaysLeft) {
        LinearLayout row = Ui.row(context);
        row.setMinimumHeight(dp(Ui.MIN_TOUCH_DP));
        row.setPadding(dp(14), dp(10), dp(14), dp(10));
        row.setBackground(Ui.background(context, theme.proSoft, 0, 14));
        String lead = trialDaysLeft > 0 ? "Pro trial" : "Pro tools are locked";
        String status = trialDaysLeft > 0 ? lead + " · " + daysLeftLabel(trialDaysLeft) : lead;
        SpannableString styled = new SpannableString(status);
        styled.setSpan(new TypefaceSpan(Ui.MEDIUM), 0, lead.length(),
                Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        TextView label = Ui.text(context, "", 14, theme.pro, false);
        label.setText(styled);
        row.addView(label, new LinearLayout.LayoutParams(0, -2, 1));
        row.addView(Ui.text(context, "See Pro ›", 14, theme.pro, true));
        markButton(row, status + ". See Pro");
        Ui.pressable(row, theme);
        row.setOnClickListener(view -> actions.showPro());
        return row;
    }

    static String daysLeftLabel(int days) {
        assert days > 0 && days <= Trial.DURATION_DAYS;
        return days == 1 ? "1 day left" : days + " days left";
    }

    private View analyticsCard() {
        LinearLayout card = Ui.column(context);
        card.setPadding(dp(16), dp(14), dp(16), dp(14));
        card.setBackground(Ui.background(context, theme.panel, theme.line, 16));
        card.addView(Ui.heading(context, theme.text, "Share anonymous usage counts?", 15));
        TextView body = Ui.text(context, Analytics.DISCLOSURE, 13, theme.muted, false);
        body.setLineSpacing(0, 1.15f);
        card.addView(body, Ui.spaced(context, -1, -2, 6));
        LinearLayout buttons = new LinearLayout(context);
        buttons.setGravity(Gravity.END);
        TextView decline = Ui.button(context, theme, "No thanks", false);
        decline.setOnClickListener(view -> actions.decideAnalytics(false));
        TextView allow = Ui.button(context, theme, "Allow", true);
        allow.setOnClickListener(view -> actions.decideAnalytics(true));
        buttons.addView(decline);
        LinearLayout.LayoutParams allowSize = new LinearLayout.LayoutParams(-2, -2);
        allowSize.leftMargin = dp(8);
        buttons.addView(allow, allowSize);
        card.addView(buttons, Ui.spaced(context, -1, -2, 12));
        return card;
    }

    private LinearLayout popular() {
        LinearLayout grid = Ui.column(context);
        for (int rowStart = 0; rowStart < POPULAR.length; rowStart += 2) {
            LinearLayout row = new LinearLayout(context);
            for (int index = rowStart; index < rowStart + 2; index++) {
                LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, -1, 1);
                if (index > rowStart) size.leftMargin = dp(GAP_DP);
                row.addView(popularTile(index), size);
            }
            grid.addView(row, Ui.spaced(context, -1, -2, rowStart == 0 ? 0 : GAP_DP));
        }
        return grid;
    }

    private View popularTile(int index) {
        Tool tool = Tool.find(POPULAR[index][0]);
        assert tool != null : POPULAR[index][0];
        LinearLayout tile = Ui.column(context);
        tile.setPadding(dp(14), dp(14), dp(14), dp(14));
        tile.setBackground(Ui.background(context, theme.panel, theme.line, 16));
        tile.addView(new Icon(context, POPULAR_GLYPHS[index], theme.accent),
                new LinearLayout.LayoutParams(dp(22), dp(22)));
        tile.addView(Ui.text(context, POPULAR[index][1], 15, theme.text, true),
                Ui.spaced(context, -2, -2, 10));
        markButton(tile, tool.title);
        Ui.pressable(tile, theme);
        tile.setOnClickListener(view -> actions.openTool(tool));
        return tile;
    }

    private View allTools() {
        TextView link = Ui.text(context, "See all tools ›", 15, theme.accent, true);
        link.setGravity(Gravity.CENTER_VERTICAL);
        link.setMinHeight(dp(Ui.MIN_TOUCH_DP));
        link.setContentDescription("See all tools");
        Ui.setButtonRole(link);
        link.setFocusable(true);
        Ui.pressable(link, theme);
        link.setOnClickListener(view -> actions.allTools());
        return link;
    }

    /** Groups a tile into one labeled button for accessibility services. */
    private static void markButton(LinearLayout tile, String label) {
        tile.setContentDescription(label);
        Ui.setButtonRole(tile);
        tile.setFocusable(true);
        tile.setClickable(true);
        for (int index = 0; index < tile.getChildCount(); index++) {
            tile.getChildAt(index).setImportantForAccessibility(
                    IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }
    }

    private int dp(float value) { return Ui.dp(context, value); }
}
