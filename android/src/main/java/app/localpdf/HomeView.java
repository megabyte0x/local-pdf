package app.localpdf;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.drawable.GradientDrawable;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.accessibility.AccessibilityNodeInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.function.Consumer;

final class HomeView extends ScrollView {
    private final Context context;
    private final Consumer<Tool> onTool;
    private final LinearLayout results;
    private final LinearLayout chips;
    private final LinearLayout start;
    private final LinearLayout quick;
    private final LinearLayout noResults;
    private String category = "All";
    private final EditText search;

    HomeView(Context context, Consumer<Tool> onTool, Runnable about) {
        super(context);
        this.context = context;
        assert onTool != null;
        this.onTool = onTool;
        setBackgroundColor(Ui.BG);
        setFillViewport(true);
        setClipToPadding(false);
        setVerticalScrollBarEnabled(false);
        LinearLayout wrapper = Ui.column(context);
        wrapper.setGravity(Gravity.CENTER_HORIZONTAL);
        wrapper.setFocusableInTouchMode(true);
        addView(wrapper, new LayoutParams(-1, -2));
        LinearLayout body = Ui.column(context);
        int screenWidthPx = getResources().getDisplayMetrics().widthPixels;
        wrapper.addView(body, new LinearLayout.LayoutParams(Math.min(screenWidthPx, dp(740)), -2));
        body.setPadding(dp(20), dp(18), dp(20), dp(32));

        body.addView(createHeader(about));
        search = createSearch();
        addSection(body, search, 19);
        start = Ui.column(context);
        start.addView(heading("Start here", 19));
        addSection(start, createHero(screenWidthPx), 9);
        addSection(start, tile(Tool.find("open-pdf"), false), 9);
        addSection(body, start, 21);
        quick = createQuickTools();
        addSection(body, quick, 21);
        addSection(body, heading("All tools", 19), 24);

        HorizontalScrollView scroll = new HorizontalScrollView(context);
        scroll.setHorizontalScrollBarEnabled(false);
        chips = new LinearLayout(context);
        scroll.addView(chips);
        addSection(body, scroll, 9);
        createCategoryChips();
        results = Ui.column(context);
        addSection(body, results, 2);
        noResults = createNoResults();
        addSection(body, noResults, 13);
        refresh();
        watchSearch();
        wrapper.requestFocus();
        assert results.getParent() == body && body.getParent() == wrapper;
    }

    private LinearLayout createHeader(Runnable about) {
        assert about != null;
        LinearLayout header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        Mark appMark = new Mark(context, "scan", false);
        appMark.setBackground(Ui.background(context, 0xff273b40, 0, 11));
        header.addView(appMark, new LinearLayout.LayoutParams(dp(38), dp(38)));
        TextView appName = Ui.text(context, "Local PDF", 18, Ui.TEXT, true);
        appName.setPadding(dp(11), 0, 0, 0);
        header.addView(appName, new LinearLayout.LayoutParams(0, -2, 1));
        TextView info = Ui.button(context, "ⓘ", false);
        info.setTextSize(20);
        info.setMinWidth(dp(48));
        info.setPadding(0, 0, 0, 0);
        info.setContentDescription("About Local PDF");
        setButtonRole(info);
        info.setOnClickListener(view -> about.run());
        header.addView(info);
        assert info.hasOnClickListeners();
        return header;
    }

    private FrameLayout createHero(int screenWidthPx) {
        assert screenWidthPx > 0;
        FrameLayout hero = new FrameLayout(context);
        GradientDrawable heroShade = new GradientDrawable(GradientDrawable.Orientation.TL_BR,
                new int[]{0xff25434a, 0xff203039});
        heroShade.setCornerRadius(dp(22));
        heroShade.setStroke(dp(1), 0xff426262);
        hero.setBackground(heroShade);
        hero.setClipChildren(true);
        Mark illustration = new Mark(context, "scan", true);
        FrameLayout.LayoutParams artPosition = new FrameLayout.LayoutParams(dp(126),
                dp(142), Gravity.RIGHT | Gravity.CENTER_VERTICAL);
        artPosition.rightMargin = dp(7);
        hero.addView(illustration, artPosition);
        if (screenWidthPx < dp(335)) illustration.setAlpha(0.3f);

        LinearLayout heroCopy = Ui.column(context);
        heroCopy.setPadding(dp(19), dp(19), dp(16), dp(19));
        TextView headline = Ui.text(context, "Scan a document", 23, Ui.TEXT, true);
        heroCopy.addView(headline);
        TextView subtitle = Ui.text(context, "Turn paper into a multi-page PDF.", 14,
                0xffcadbda, false);
        LinearLayout.LayoutParams subtitleSize = new LinearLayout.LayoutParams(-2, -2);
        subtitleSize.topMargin = dp(5);
        heroCopy.addView(subtitle, subtitleSize);
        TextView scan = Ui.button(context, "Open scanner", true);
        setButtonRole(scan);
        LinearLayout.LayoutParams scanSize = new LinearLayout.LayoutParams(-2, -2);
        scanSize.topMargin = dp(17);
        heroCopy.addView(scan, scanSize);
        scan.setOnClickListener(view -> open(Tool.find("scan")));
        hero.addView(heroCopy, new FrameLayout.LayoutParams(
                screenWidthPx < dp(380) ? dp(240) : dp(270), -2));
        assert heroCopy.getParent() == hero && illustration.getParent() == hero;
        return hero;
    }

    private EditText createSearch() {
        EditText search = new EditText(context);
        search.setSingleLine(true);
        search.setTextSize(16);
        search.setTextColor(Ui.TEXT);
        search.setHintTextColor(Ui.MUTED);
        search.setHint("Search PDF tools");
        search.setPadding(dp(16), dp(10), dp(14), dp(10));
        search.setMinHeight(dp(51));
        search.setBackground(Ui.background(context, Ui.PANEL, Ui.LINE, 14));
        search.setInputType(android.text.InputType.TYPE_CLASS_TEXT);
        search.setImeOptions(android.view.inputmethod.EditorInfo.IME_ACTION_SEARCH);
        search.setOnEditorActionListener((v, action, event) -> { hideKeyboard(); return true; });
        return search;
    }

    private LinearLayout createQuickTools() {
        LinearLayout quick = Ui.column(context);
        quick.addView(heading("Quick tools", 19));
        for (String[] pair : new String[][]{
                {"merge-pdf", "compress-pdf"}, {"sign-pdf", "image-to-pdf"}
        }) {
            LinearLayout row = new LinearLayout(context);
            for (int i = 0; i < pair.length; i++) {
                LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, -1, 1);
                if (i > 0) size.leftMargin = dp(8);
                row.addView(tile(Tool.find(pair[i]), true), size);
            }
            addSection(quick, row, 9);
        }
        addSection(quick, tile(Tool.find(Tool.PDF_IMAGES), true), 9);
        return quick;
    }

    private void watchSearch() {
        search.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                if (s.length() > 0) category = "All";
                refresh();
            }
            @Override public void afterTextChanged(Editable value) {}
        });
    }

    private void refresh() {
        String query = search.getText().toString();
        boolean browsing = query.trim().isEmpty() && category.equals("All");
        if (!browsing && start.getVisibility() == VISIBLE) scrollTo(0, 0);
        start.setVisibility(browsing ? VISIBLE : GONE);
        quick.setVisibility(browsing ? VISIBLE : GONE);
        for (int i = 0; i < chips.getChildCount(); i++) {
            TextView chip = (TextView) chips.getChildAt(i);
            boolean selected = category.contentEquals(chip.getText());
            chip.setSelected(selected);
            chip.setTextColor(selected ? Ui.INK : Ui.TEXT);
            chip.setBackground(Ui.background(context, selected ? Ui.ACCENT : Ui.PANEL,
                    selected ? 0 : Ui.LINE, 12));
        }
        results.removeAllViews();
        for (Tool tool : Tool.ALL) {
            if (tool.matches(category, query)) addSection(results, tile(tool, false), 7);
        }
        noResults.setVisibility(results.getChildCount() == 0 ? VISIBLE : GONE);
    }

    private void createCategoryChips() {
        for (String group : Tool.GROUPS) {
            TextView chip = Ui.button(context, group, false);
            chip.setTextSize(13);
            setButtonRole(chip);
            LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(-2, -2);
            size.rightMargin = dp(7);
            chips.addView(chip, size);
            chip.setOnClickListener(v -> { category = group; hideKeyboard(); refresh(); });
        }
    }

    private LinearLayout createNoResults() {
        LinearLayout empty = Ui.column(context);
        empty.setPadding(dp(16), dp(16), dp(16), dp(16));
        empty.setBackground(Ui.background(context, Ui.PANEL, Ui.LINE, 13));
        TextView title = heading("No matching tools", 16);
        title.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        empty.addView(title);
        addSection(empty, Ui.text(context, "Try another search or clear the current filters.",
                14, Ui.MUTED, false), 6);
        TextView clear = Ui.button(context, "Clear search and filters", false);
        setButtonRole(clear);
        clear.setOnClickListener(v -> {
            category = "All";
            search.requestFocus();
            search.setText("");
            smoothScrollTo(0, 0);
        });
        addSection(empty, clear, 12);
        return empty;
    }

    private View tile(Tool tool, boolean compact) {
        LinearLayout row = new LinearLayout(context);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setMinimumHeight(dp(compact ? 57 : 62));
        row.setPadding(dp(10), dp(8), dp(10), dp(8));
        row.setBackground(Ui.background(context, Ui.PANEL, Ui.LINE, 13));
        Mark mark = new Mark(context, compact ? tool.path : tool.group, false);
        mark.setBackground(Ui.background(context, 0xff25383e, 0, 9));
        int markSizePx = dp(compact ? 30 : 37);
        row.addView(mark, new LinearLayout.LayoutParams(markSizePx, markSizePx));
        LinearLayout copy = Ui.column(context);
        copy.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        copy.setPadding(dp(compact ? 7 : 10), 0, dp(4), 0);
        copy.addView(Ui.text(context, tool.title, compact ? 13 : 15, Ui.TEXT, true));
        if (!compact) copy.addView(Ui.text(context, tool.description, 12, Ui.MUTED, false));
        row.addView(copy, new LinearLayout.LayoutParams(0, -2, 1));
        if (!compact) {
            TextView chevron = Ui.text(context, "›", 21, Ui.MUTED, false);
            chevron.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            row.addView(chevron);
        }
        row.setContentDescription(compact ? tool.title : tool.title + ". " + tool.description);
        setButtonRole(row);
        row.setFocusable(true);
        row.setOnClickListener(view -> open(tool));
        return row;
    }

    private void open(Tool tool) {
        hideKeyboard();
        onTool.accept(tool);
    }

    private void hideKeyboard() {
        context.getSystemService(InputMethodManager.class)
                .hideSoftInputFromWindow(getWindowToken(), 0);
        search.clearFocus();
    }

    private void addSection(LinearLayout parent, View child, int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(top);
        parent.addView(child, params);
    }

    private TextView heading(String label, int size) {
        TextView heading = Ui.text(context, label, size, Ui.TEXT, true);
        heading.setAccessibilityHeading(true);
        return heading;
    }

    private static void setButtonRole(View view) {
        view.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(
                    View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(Button.class.getName());
            }
        });
    }

    private int dp(float value) { return Ui.dp(context, value); }

    static final class Mark extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final String type;
        private final boolean large;

        Mark(Context context, String type, boolean large) {
            super(context);
            this.type = type;
            this.large = large;
            setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        }

        @Override protected void onDraw(Canvas canvas) {
            super.onDraw(canvas);
            float size = Math.min(getWidth(), getHeight()) * (large ? 0.86f : 0.65f);
            canvas.save();
            canvas.translate((getWidth() - size) / 2, (getHeight() - size) / 2);
            canvas.scale(size / 24f, size / 24f);
            paint.setColor(Ui.ACCENT);
            paint.setStrokeWidth(large ? 0.4f : 1.35f);
            paint.setStrokeCap(Paint.Cap.ROUND);
            paint.setStrokeJoin(Paint.Join.ROUND);
            paint.setStyle(Paint.Style.STROKE);
            if (large || type.equals("scan") || type.equals("Create")) {
                if (large) {
                    paint.setColor(0xff527a79);
                    canvas.drawRoundRect(2, 2, 22, 22, 2, 2, paint);
                    canvas.drawRoundRect(4, 4, 20, 20, 1, 1, paint);
                    paint.setColor(Ui.ACCENT);
                }
                lines(canvas, 2, 8, 2, 3, 7, 3);
                lines(canvas, 17, 3, 22, 3, 22, 8);
                lines(canvas, 2, 16, 2, 21, 7, 21);
                lines(canvas, 17, 21, 22, 21, 22, 16);
                lines(canvas, 7, 6, 13, 6, 17, 10, 17, 18, 7, 18, 7, 6);
                lines(canvas, 13, 6, 13, 10, 17, 10);
                canvas.drawLine(9, 13, 15, 13, paint);
                canvas.drawLine(9, 15, 13, 15, paint);
            } else if (type.equals("merge-pdf") || type.equals("Organize")) {
                canvas.drawRoundRect(8, 7, 19, 21, 1, 1, paint);
                lines(canvas, 5, 17, 5, 4, 16, 4);
            } else if (type.equals("compress-pdf")) {
                lines(canvas, 4, 4, 9, 9, 9, 5);
                lines(canvas, 5, 9, 9, 9);
                lines(canvas, 20, 20, 15, 15, 15, 19);
                lines(canvas, 19, 15, 15, 15);
                canvas.drawRoundRect(4, 4, 20, 20, 1, 1, paint);
            } else if (type.equals("sign-pdf") || type.equals("Edit")) {
                lines(canvas, 4, 17, 6, 13, 16, 3, 20, 7, 10, 17, 4, 17);
                canvas.drawLine(4, 21, 20, 21, paint);
            } else if (type.equals("Protect")) {
                canvas.drawRoundRect(5, 10, 19, 21, 2, 2, paint);
                canvas.drawArc(8, 3, 16, 13, 180, 180, false, paint);
                canvas.drawLine(12, 14, 12, 17, paint);
            } else if (type.equals("Analyze")) {
                canvas.drawCircle(10, 10, 6, paint);
                canvas.drawLine(14, 14, 20, 20, paint);
            } else {
                canvas.drawRoundRect(4, 5, 20, 19, 2, 2, paint);
                canvas.drawCircle(9, 9, 1, paint);
                lines(canvas, 5, 17, 10, 13, 13, 15, 17, 11, 19, 13);
            }
            canvas.restore();
        }

        private void lines(Canvas canvas, float... points) {
            Path path = new Path();
            path.moveTo(points[0], points[1]);
            for (int i = 2; i < points.length; i += 2) path.lineTo(points[i], points[i + 1]);
            canvas.drawPath(path, paint);
        }
    }
}
