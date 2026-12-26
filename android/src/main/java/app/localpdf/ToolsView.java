package app.localpdf;

import android.content.Context;
import android.graphics.drawable.InsetDrawable;
import android.text.Editable;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.List;
import java.util.function.Consumer;

/** The Tools tab: search, category chips and the grouped list of tools. */
final class ToolsView extends LinearLayout {
    private static final String ALL = "All";
    private static final int CHIP_VISUAL_HEIGHT_DP = 36;
    private static final int ROW_MIN_HEIGHT_DP = 52;
    private final Context context;
    private final Theme theme;
    private final PremiumAccess premium;
    private final Consumer<Tool> onTool;
    private final EditText search;
    private final LinearLayout chips;
    private final ScrollView scroll;
    private final LinearLayout results;
    private final LinearLayout noResults;
    private String category = ALL;

    /** Pass a null title to leave the large title out, for example under a top bar. */
    ToolsView(Context context, Theme theme, PremiumAccess premium, String title,
            Consumer<Tool> onTool) {
        super(context);
        assert premium != null && onTool != null;
        this.context = context;
        this.theme = theme;
        this.premium = premium;
        this.onTool = onTool;
        setOrientation(VERTICAL);
        // Transparent: the screen's backdrop shows through the glass search field and panels.
        LinearLayout top = Ui.column(context);
        top.setPadding(dp(20), dp(title == null ? 8 : 28), dp(20), 0);
        if (title != null) top.addView(Ui.title(context, theme, title));
        search = createSearch();
        top.addView(searchField(), Ui.spaced(context, -1, -2, title == null ? 0 : 14));
        addView(top, new LayoutParams(-1, -2));
        HorizontalScrollView chipScroll = new HorizontalScrollView(context);
        chipScroll.setHorizontalScrollBarEnabled(false);
        chipScroll.setClipToPadding(false);
        chipScroll.setPadding(dp(20), 0, dp(20), 0);
        chips = new LinearLayout(context);
        chipScroll.addView(chips);
        addView(chipScroll, Ui.spaced(context, -1, -2, 6));
        createChips();
        scroll = new ScrollView(context);
        scroll.setClipToPadding(false);
        LinearLayout list = Ui.column(context);
        list.setPadding(dp(20), dp(4), dp(20), dp(24));
        results = Ui.column(context);
        list.addView(results, new LayoutParams(-1, -2));
        noResults = createNoResults();
        list.addView(noResults, Ui.spaced(context, -1, -2, 12));
        scroll.addView(list, new ScrollView.LayoutParams(-1, -2));
        addView(scroll, new LayoutParams(-1, 0, 1));
        refresh();
        watchSearch();
        assert results.getParent() == list && list.getParent() == scroll;
    }

    /** Lets the list scroll under a floating bar while its last row still clears it. */
    void clearBottom(int px) {
        assert px >= 0;
        scroll.setPadding(scroll.getPaddingLeft(), scroll.getPaddingTop(),
                scroll.getPaddingRight(), px);
    }

    /** Moves focus to the search field and shows the keyboard. */
    void focusSearch() {
        search.requestFocus();
        search.post(() -> {
            InputMethodManager keyboard = context.getSystemService(InputMethodManager.class);
            if (keyboard != null) keyboard.showSoftInput(search, InputMethodManager.SHOW_IMPLICIT);
        });
    }

    void hideKeyboard() {
        InputMethodManager keyboard = context.getSystemService(InputMethodManager.class);
        if (keyboard != null) keyboard.hideSoftInputFromWindow(getWindowToken(), 0);
        search.clearFocus();
    }

    private static int visibleToolCount() {
        int count = 0;
        for (Tool tool : Tool.ALL) if (!tool.hidden) count++;
        assert count > 0;
        return count;
    }

    private EditText createSearch() {
        EditText field = new EditText(context);
        field.setSingleLine(true);
        field.setTextSize(15);
        field.setTextColor(theme.text);
        field.setHintTextColor(theme.muted);
        field.setHint("Search " + visibleToolCount() + " tools");
        field.setContentDescription("Search tools");
        field.setBackground(null);
        field.setPadding(dp(10), dp(8), 0, dp(8));
        field.setInputType(InputType.TYPE_CLASS_TEXT);
        field.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        field.setOnEditorActionListener((view, action, event) -> {
            hideKeyboard();
            return true;
        });
        return field;
    }

    private LinearLayout searchField() {
        LinearLayout field = Ui.row(context);
        field.setMinimumHeight(dp(Ui.MIN_TOUCH_DP));
        field.setPadding(dp(14), 0, dp(8), 0);
        field.setBackground(Ui.glass(context, theme, Ui.PILL_RADIUS_DP));
        field.addView(new Icon(context, Icon.Glyph.SEARCH, theme.muted),
                new LayoutParams(dp(18), dp(18)));
        field.addView(search, new LayoutParams(0, -2, 1));
        field.setOnClickListener(view -> focusSearch());
        return field;
    }

    private void watchSearch() {
        search.addTextChangedListener(new TextWatcher() {
            @Override
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int count) {
                if (s.length() > 0) category = ALL;
                refresh();
            }
            @Override public void afterTextChanged(Editable value) {}
        });
    }

    /** All, then each group that has a tool shown when browsing. */
    private static List<String> categories() {
        List<String> names = new ArrayList<>();
        names.add(ALL);
        for (String group : Tool.GROUPS) {
            if (group.equals(ALL)) continue;
            for (Tool tool : Tool.ALL) {
                if (!tool.hidden && tool.group.equals(group)) {
                    names.add(group);
                    break;
                }
            }
        }
        assert names.size() > 1;
        return names;
    }

    private void createChips() {
        for (String name : categories()) {
            TextView chip = Ui.text(context, name, 13, theme.text, true);
            chip.setGravity(Gravity.CENTER);
            chip.setMinHeight(dp(Ui.MIN_TOUCH_DP));
            chip.setPadding(dp(14), 0, dp(14), 0);
            chip.setFocusable(true);
            Ui.setButtonRole(chip);
            LayoutParams size = new LayoutParams(-2, -2);
            size.rightMargin = dp(8);
            chips.addView(chip, size);
            chip.setOnClickListener(view -> {
                category = name;
                hideKeyboard();
                refresh();
                scroll.scrollTo(0, 0);
            });
        }
    }

    private void styleChips() {
        int insetPx = dp((Ui.MIN_TOUCH_DP - CHIP_VISUAL_HEIGHT_DP) / 2f);
        for (int index = 0; index < chips.getChildCount(); index++) {
            TextView chip = (TextView) chips.getChildAt(index);
            boolean selected = category.contentEquals(chip.getText());
            chip.setSelected(selected);
            chip.setTextColor(selected ? theme.bg : theme.text);
            chip.setBackground(new InsetDrawable(selected
                    ? Ui.background(context, theme.text, 0, CHIP_VISUAL_HEIGHT_DP / 2)
                    : Ui.glass(context, theme, CHIP_VISUAL_HEIGHT_DP / 2),
                    0, insetPx, 0, insetPx));
            Ui.pressable(chip, theme);
        }
    }

    private void refresh() {
        String query = search.getText().toString();
        boolean searching = !query.trim().isEmpty();
        styleChips();
        results.removeAllViews();
        for (String group : Tool.GROUPS) {
            if (group.equals(ALL)) continue;
            List<Tool> matches = new ArrayList<>();
            for (Tool tool : Tool.ALL) {
                // Hidden tools are search-only aliases.
                if (tool.group.equals(group) && (searching || !tool.hidden)
                        && tool.matches(category, query)) {
                    matches.add(tool);
                }
            }
            if (!matches.isEmpty()) addGroup(group, matches);
        }
        noResults.setVisibility(results.getChildCount() == 0 ? VISIBLE : GONE);
    }

    private void addGroup(String group, List<Tool> tools) {
        assert !tools.isEmpty();
        TextView heading = Ui.heading(context, theme.muted, group, 13);
        results.addView(heading, Ui.spaced(context, -1, -2, results.getChildCount() == 0
                ? 8 : 18));
        LinearLayout panel = Ui.column(context);
        panel.setBackground(Ui.glass(context, theme, Ui.CARD_RADIUS_DP));
        panel.setClipToOutline(true);
        for (int index = 0; index < tools.size(); index++) {
            if (index > 0) {
                View divider = new View(context);
                divider.setBackgroundColor(theme.divider);
                panel.addView(divider, new LayoutParams(-1, dp(1)));
            }
            panel.addView(toolRow(tools.get(index)), new LayoutParams(-1, -2));
        }
        results.addView(panel, Ui.spaced(context, -1, -2, 6));
    }

    private View toolRow(Tool tool) {
        LinearLayout row = Ui.row(context);
        row.setMinimumHeight(dp(ROW_MIN_HEIGHT_DP));
        row.setPadding(dp(14), dp(8), dp(14), dp(8));
        LinearLayout copy = Ui.column(context);
        copy.addView(Ui.text(context, tool.title, 15, theme.text, true));
        copy.addView(Ui.text(context, tool.description, 12, theme.muted, false));
        copy.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        row.addView(copy, new LayoutParams(0, -2, 1));
        boolean pro = premium.premium(tool.path);
        if (pro) {
            View badge = proBadge(context, theme);
            badge.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            LayoutParams badgeSize = new LayoutParams(-2, -2);
            badgeSize.leftMargin = dp(10);
            row.addView(badge, badgeSize);
        }
        row.setContentDescription(tool.title + ". " + tool.description + (pro ? ". Pro" : ""));
        Ui.setButtonRole(row);
        row.setFocusable(true);
        row.setClickable(true);
        Ui.pressable(row, theme);
        row.setOnClickListener(view -> {
            hideKeyboard();
            onTool.accept(tool);
        });
        return row;
    }

    static TextView proBadge(Context context, Theme theme) {
        TextView badge = Ui.text(context, "Pro", 12, theme.pro, true);
        badge.setPadding(Ui.dp(context, 8), Ui.dp(context, 3), Ui.dp(context, 8),
                Ui.dp(context, 3));
        badge.setBackground(Ui.background(context, theme.proSoft, 0, 8));
        return badge;
    }

    private LinearLayout createNoResults() {
        LinearLayout empty = Ui.column(context);
        empty.setPadding(dp(16), dp(16), dp(16), dp(16));
        empty.setBackground(Ui.glass(context, theme, Ui.CARD_RADIUS_DP));
        TextView title = Ui.heading(context, theme.text, "No matching tools", 16);
        title.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        empty.addView(title);
        empty.addView(Ui.text(context, "Try another search or clear the current filters.", 14,
                theme.muted, false), Ui.spaced(context, -1, -2, 6));
        TextView clear = Ui.button(context, theme, "Clear search and filters", false);
        clear.setOnClickListener(view -> {
            category = ALL;
            search.setText("");
            refresh();
            focusSearch();
            scroll.scrollTo(0, 0);
        });
        empty.addView(clear, Ui.spaced(context, -1, -2, 12));
        return empty;
    }

    private int dp(float value) { return Ui.dp(context, value); }
}
