package app.localpdf;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.widget.LinearLayout;
import android.widget.TextView;

final class Ui {
    static final int BG = 0xff12181f;
    static final int PANEL = 0xff1c252e;
    static final int LINE = 0xff34404c;
    static final int TEXT = 0xfff2f5f5;
    static final int MUTED = 0xffafbdc6;
    static final int ACCENT = 0xffa4e3d4;
    static final int INK = 0xff152622;

    static int dp(Context context, float dp) {
        return Math.round(context.getResources().getDisplayMetrics().density * dp);
    }

    static TextView text(Context context, String value, int size, int color, boolean bold) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setFontFeatureSettings("kern");
        if (bold) view.setTypeface(Typeface.create("sans-serif-medium", Typeface.NORMAL));
        return view;
    }

    static LinearLayout column(Context context) {
        LinearLayout layout = new LinearLayout(context);
        layout.setOrientation(LinearLayout.VERTICAL);
        return layout;
    }

    static GradientDrawable background(Context context, int fill, int stroke, int radius) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(context, radius));
        if (stroke != 0) drawable.setStroke(dp(context, 1), stroke);
        return drawable;
    }

    static TextView button(Context context, String label, boolean primary) {
        TextView view = text(context, label, 15, primary ? INK : TEXT, true);
        view.setGravity(android.view.Gravity.CENTER);
        view.setMinHeight(dp(context, 48));
        view.setPadding(dp(context, 14), dp(context, 8), dp(context, 14), dp(context, 8));
        view.setBackground(background(context, primary ? ACCENT : PANEL, primary ? 0 : LINE, 12));
        view.setFocusable(true);
        return view;
    }

    private Ui() {}
}
