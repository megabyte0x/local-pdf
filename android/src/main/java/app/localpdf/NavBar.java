package app.localpdf;

import android.content.Context;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.function.Consumer;

/** The bottom bar that switches between the Home, Tools and Settings tabs. */
final class NavBar extends LinearLayout {
    enum Tab { HOME, TOOLS, SETTINGS }

    private static final int ITEM_MIN_HEIGHT_DP = 56;
    private static final int ICON_DP = 22;
    private static final String[] LABELS = {"Home", "Tools", "Settings"};
    private static final Icon.Glyph[] GLYPHS = {
        Icon.Glyph.HOME, Icon.Glyph.TOOLS, Icon.Glyph.SETTINGS
    };
    private final Theme theme;
    private final LinearLayout items;

    NavBar(Context context, Theme theme, Consumer<Tab> onSelect) {
        super(context);
        assert onSelect != null && LABELS.length == Tab.values().length
                && GLYPHS.length == LABELS.length;
        this.theme = theme;
        setOrientation(VERTICAL);
        setBackgroundColor(theme.panel);
        View border = new View(context);
        border.setBackgroundColor(theme.line);
        addView(border, new LayoutParams(-1, Ui.dp(context, 1)));
        items = new LinearLayout(context);
        items.setPadding(0, Ui.dp(context, 4), 0, Ui.dp(context, 4));
        addView(items, new LayoutParams(-1, -2));
        for (Tab tab : Tab.values()) {
            View item = item(context, tab);
            item.setOnClickListener(view -> onSelect.accept(tab));
            items.addView(item, new LayoutParams(0, -2, 1));
        }
        assert items.getChildCount() == Tab.values().length;
    }

    private LinearLayout item(Context context, Tab tab) {
        LinearLayout item = Ui.column(context);
        item.setGravity(Gravity.CENTER);
        item.setMinimumHeight(Ui.dp(context, ITEM_MIN_HEIGHT_DP));
        item.setFocusable(true);
        item.setClickable(true);
        item.setContentDescription(LABELS[tab.ordinal()]);
        Ui.setButtonRole(item);
        Icon icon = new Icon(context, GLYPHS[tab.ordinal()], theme.muted);
        item.addView(icon, new LayoutParams(Ui.dp(context, ICON_DP), Ui.dp(context, ICON_DP)));
        TextView label = Ui.text(context, LABELS[tab.ordinal()], 12, theme.muted, false);
        label.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        item.addView(label, Ui.spaced(context, -2, -2, 3));
        return item;
    }

    void select(Tab selected) {
        assert selected != null;
        for (int index = 0; index < items.getChildCount(); index++) {
            LinearLayout item = (LinearLayout) items.getChildAt(index);
            boolean active = index == selected.ordinal();
            int color = active ? theme.accent : theme.muted;
            item.setSelected(active);
            ((Icon) item.getChildAt(0)).setColor(color);
            TextView label = (TextView) item.getChildAt(1);
            label.setTextColor(color);
            label.setTypeface(Typeface.create(active ? Ui.MEDIUM : "sans-serif",
                    Typeface.NORMAL));
        }
    }
}
