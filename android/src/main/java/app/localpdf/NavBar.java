package app.localpdf;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Outline;
import android.graphics.Typeface;
import android.graphics.drawable.RippleDrawable;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewOutlineProvider;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.function.Consumer;

/**
 * The floating, pill-shaped bar that switches between the Home, Tools and Settings tabs: frosted
 * glass inset from the screen edges, with a soft shadow, over content that scrolls beneath it.
 */
final class NavBar extends LinearLayout {
    enum Tab { HOME, TOOLS, SETTINGS }

    static final int SIDE_MARGIN_DP = 20;
    static final int BOTTOM_MARGIN_DP = 12;
    private static final int MAX_WIDTH_DP = 480;
    private static final int RADIUS_DP = 32;
    private static final int PADDING_DP = 6;
    private static final int ITEM_MIN_HEIGHT_DP = 52;
    private static final int ITEM_RADIUS_DP = 26;
    private static final int ELEVATION_DP = 8;
    /** Space between the end of a page's content and the top of the bar. */
    private static final int CLEARANCE_GAP_DP = 12;
    /** Until the bar is first laid out: its padding plus one item. */
    private static final int ESTIMATED_HEIGHT_DP = ITEM_MIN_HEIGHT_DP + 2 * PADDING_DP;
    private static final float SHADOW_ALPHA = 0.6f;
    private static final int ICON_DP = 22;
    private static final String[] LABELS = {"Home", "Tools", "Settings"};
    private static final Icon.Glyph[] GLYPHS = {
        Icon.Glyph.HOME, Icon.Glyph.TOOLS, Icon.Glyph.SETTINGS
    };
    private final Theme theme;

    NavBar(Context context, Theme theme, Consumer<Tab> onSelect) {
        super(context);
        assert onSelect != null && LABELS.length == Tab.values().length
                && GLYPHS.length == LABELS.length;
        this.theme = theme;
        setOrientation(HORIZONTAL);
        setGravity(Gravity.CENTER_VERTICAL);
        int padding = Ui.dp(context, PADDING_DP);
        setPadding(padding, padding, padding, padding);
        setBackground(Ui.glass(context, theme, theme.glass.navFill, RADIUS_DP));
        floatAbove(context);
        for (Tab tab : Tab.values()) {
            View item = item(context, tab);
            item.setOnClickListener(view -> onSelect.accept(tab));
            addView(item, new LayoutParams(0, -2, 1));
        }
        assert getChildCount() == Tab.values().length;
    }

    /**
     * A translucent fill gives no shadow outline of its own, so the outline is set here: the
     * capsule shape at a reduced alpha, which keeps the shadow soft under the glass.
     */
    private void floatAbove(Context context) {
        int radiusPx = Ui.dp(context, RADIUS_DP);
        setOutlineProvider(new ViewOutlineProvider() {
            @Override public void getOutline(View view, Outline outline) {
                float radius = Math.min(radiusPx, view.getHeight() / 2f);
                outline.setRoundRect(0, 0, view.getWidth(), view.getHeight(), radius);
                outline.setAlpha(SHADOW_ALPHA);
            }
        });
        setClipToOutline(true);
        setElevation(Ui.dp(context, ELEVATION_DP));
        setOutlineAmbientShadowColor(theme.glass.shadow);
        setOutlineSpotShadowColor(theme.glass.shadow);
    }

    /** Caps the pill's width on tablets; the shell centers it. */
    @Override protected void onMeasure(int widthSpec, int heightSpec) {
        int maxPx = Ui.dp(getContext(), MAX_WIDTH_DP);
        if (MeasureSpec.getSize(widthSpec) > maxPx) {
            widthSpec = MeasureSpec.makeMeasureSpec(maxPx, MeasureSpec.EXACTLY);
        }
        super.onMeasure(widthSpec, heightSpec);
    }

    /**
     * The bottom padding a scrolling page needs so its last row clears the bar: the bar's
     * height, its bottom margin (which includes the gesture or button bar) and a small gap.
     */
    int clearancePx() {
        int height = getHeight() > 0 ? getHeight() : Ui.dp(getContext(), ESTIMATED_HEIGHT_DP);
        ViewGroup.LayoutParams params = getLayoutParams();
        int margin = params instanceof MarginLayoutParams
                ? ((MarginLayoutParams) params).bottomMargin : 0;
        int clearance = height + margin + Ui.dp(getContext(), CLEARANCE_GAP_DP);
        assert clearance > 0;
        return clearance;
    }

    private LinearLayout item(Context context, Tab tab) {
        LinearLayout item = Ui.column(context);
        item.setGravity(Gravity.CENTER);
        item.setMinimumHeight(Ui.dp(context, ITEM_MIN_HEIGHT_DP));
        item.setPadding(0, Ui.dp(context, 4), 0, Ui.dp(context, 4));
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
        Context context = getContext();
        for (int index = 0; index < getChildCount(); index++) {
            LinearLayout item = (LinearLayout) getChildAt(index);
            boolean active = index == selected.ordinal();
            int color = active ? theme.accent : theme.muted;
            item.setSelected(active);
            // The selected tab sits on a soft pill, so it differs by shape as well as color.
            item.setBackground(new RippleDrawable(ColorStateList.valueOf(theme.ripple),
                    active ? Ui.background(context, theme.glass.navSelected, 0, ITEM_RADIUS_DP)
                            : null,
                    Ui.background(context, Color.WHITE, 0, ITEM_RADIUS_DP)));
            ((Icon) item.getChildAt(0)).setColor(color);
            TextView label = (TextView) item.getChildAt(1);
            label.setTextColor(color);
            label.setTypeface(Typeface.create(active ? Ui.MEDIUM : "sans-serif",
                    Typeface.NORMAL));
        }
    }
}
