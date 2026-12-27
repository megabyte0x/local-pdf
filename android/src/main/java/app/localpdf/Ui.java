package app.localpdf;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.LayerDrawable;
import android.graphics.drawable.RippleDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.WindowInsets;
import android.view.accessibility.AccessibilityNodeInfo;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

final class Ui {
    static final int MIN_TOUCH_DP = 48;
    static final String MEDIUM = "sans-serif-medium";
    /** Corner radii of glass surfaces: cards and panels, large tiles, pill buttons. */
    static final int CARD_RADIUS_DP = 22;
    static final int TILE_RADIUS_DP = 26;
    static final int PILL_RADIUS_DP = MIN_TOUCH_DP / 2;

    static int dp(Context context, float dp) {
        return Math.round(context.getResources().getDisplayMetrics().density * dp);
    }

    static TextView text(Context context, String value, int size, int color, boolean bold) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setFontFeatureSettings("kern");
        if (bold) view.setTypeface(Typeface.create(MEDIUM, Typeface.NORMAL));
        return view;
    }

    /** A screen's large title, announced as a heading. */
    static TextView title(Context context, Theme theme, String value) {
        TextView view = text(context, value, 30, theme.text, true);
        view.setLetterSpacing(-0.02f);
        view.setAccessibilityHeading(true);
        return view;
    }

    static TextView heading(Context context, int color, String value, int size) {
        TextView view = text(context, value, size, color, true);
        view.setAccessibilityHeading(true);
        return view;
    }

    static LinearLayout column(Context context) {
        LinearLayout layout = new LinearLayout(context);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    static LinearLayout row(Context context) {
        LinearLayout layout = new LinearLayout(context);
        layout.setOrientation(LinearLayout.HORIZONTAL);
        layout.setGravity(Gravity.CENTER_VERTICAL);
        return layout;
    }

    static GradientDrawable background(Context context, int fill, int stroke, int radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(context, radius));
        if (stroke != 0) drawable.setStroke(dp(context, 1), stroke);
        return drawable;
    }

    /**
     * A frosted glass surface: a translucent fill with a hairline edge, and a light rim one dp
     * inside it, the Android stand-in for a Liquid Glass panel.
     */
    static Drawable glass(Context context, Theme theme, int fill, int radiusDp) {
        assert radiusDp > 0 && (fill >>> 24) > 0 : "glass needs a radius and a visible fill";
        int inset = dp(context, 1);
        GradientDrawable body = background(context, fill, theme.glass.edge, radiusDp);
        GradientDrawable rim = new GradientDrawable();
        rim.setColor(Color.TRANSPARENT);
        rim.setCornerRadius(Math.max(0, dp(context, radiusDp) - inset));
        rim.setStroke(inset, theme.glass.highlight);
        LayerDrawable layers = new LayerDrawable(new Drawable[]{body, rim});
        layers.setLayerInset(1, inset, inset, inset, inset);
        assert layers.getNumberOfLayers() == 2;
        return layers;
    }

    /** A glass card, panel or field with the theme's standard glass fill. */
    static Drawable glass(Context context, Theme theme, int radiusDp) {
        return glass(context, theme, theme.glass.fill, radiusDp);
    }

    /** The soft gradient behind glass screens, so their translucent surfaces read as glass. */
    static final class Backdrop extends GradientDrawable {
        Backdrop(Theme theme) {
            super(Orientation.TOP_BOTTOM, new int[]{
                theme.glass.backdropTop, theme.glass.backdropMid, theme.glass.backdropBottom
            });
        }
    }

    static Drawable backdrop(Theme theme) { return new Backdrop(theme); }

    static boolean hasBackdrop(View view) { return view.getBackground() instanceof Backdrop; }

    static TextView button(Context context, Theme theme, String label, boolean primary) {
        TextView view = text(context, label, 15, primary ? theme.onAccent : theme.text, true);
        view.setGravity(Gravity.CENTER);
        view.setMinHeight(dp(context, MIN_TOUCH_DP));
        view.setMinWidth(dp(context, MIN_TOUCH_DP));
        view.setPadding(dp(context, 18), dp(context, 8), dp(context, 18), dp(context, 8));
        view.setBackground(primary ? background(context, theme.accent, 0, PILL_RADIUS_DP)
                : glass(context, theme, PILL_RADIUS_DP));
        view.setFocusable(true);
        setButtonRole(view);
        pressable(view, theme);
        return view;
    }

    /** Adds touch feedback, clipped to the view's current background shape. */
    static void pressable(View view, Theme theme) {
        android.graphics.drawable.Drawable content = view.getBackground();
        view.setBackground(new RippleDrawable(ColorStateList.valueOf(theme.ripple), content,
                content == null ? new ColorDrawable(Color.WHITE) : null));
    }

    /** Reports a custom view to accessibility services as the given widget class. */
    static void setRole(View view, String className) {
        assert className != null && !className.isEmpty();
        view.setAccessibilityDelegate(new View.AccessibilityDelegate() {
            @Override public void onInitializeAccessibilityNodeInfo(
                    View host, AccessibilityNodeInfo info) {
                super.onInitializeAccessibilityNodeInfo(host, info);
                info.setClassName(className);
            }
        });
    }

    static void setButtonRole(View view) { setRole(view, Button.class.getName()); }

    static LinearLayout.LayoutParams spaced(Context context, int width, int height, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(width, height);
        params.topMargin = dp(context, topDp);
        return params;
    }

    /**
     * Pads a screen root for the system bars and the keyboard. targetSdk 35+ draws every
     * window edge to edge on Android 15, so API 30+ reads the insets directly; the window
     * no longer resizes for the keyboard there, so the IME inset counts at the bottom.
     * Older releases are not forced edge to edge, and fitsSystemWindows covers them.
     */
    static void fitSystemBars(View view, boolean top, boolean bottom) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            view.setOnApplyWindowInsetsListener((target, insets) -> {
                Insets bars = systemBars(insets);
                Insets ime = insets.getInsets(WindowInsets.Type.ime());
                target.setPadding(bars.left, top ? bars.top : 0, bars.right,
                        bottom ? Math.max(bars.bottom, ime.bottom) : 0);
                return insets;
            });
            view.requestApplyInsets();
        } else {
            view.setFitsSystemWindows(true);
        }
    }

    /** API 30+ only. */
    static Insets systemBars(WindowInsets insets) {
        assert Build.VERSION.SDK_INT >= Build.VERSION_CODES.R;
        return insets.getInsets(WindowInsets.Type.systemBars()
                | WindowInsets.Type.displayCutout());
    }

    private Ui() {}
}
