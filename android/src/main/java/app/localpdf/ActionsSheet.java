package app.localpdf;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Insets;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import java.util.function.Consumer;

/** The bottom sheet of things to do with an opened PDF. */
final class ActionsSheet {
    /** A row's tool path; MORE_TOOLS is the button at the end. */
    static final String MORE_TOOLS = "";
    private static final String[][] ACTIONS = {
        {"compress-pdf", "Compress"},
        {"sign-pdf", "Sign"},
        {"merge-pdf", "Merge with another PDF"},
        {Tool.PDF_IMAGES, "Convert to images"},
        {"ocr-pdf", "Make text searchable"},
    };
    private static final Icon.Glyph[] GLYPHS = {
        Icon.Glyph.COMPRESS, Icon.Glyph.SIGN, Icon.Glyph.MERGE, Icon.Glyph.IMAGES, Icon.Glyph.OCR
    };
    private static final int CORNER_DP = 28;
    private static final float DIM = 0.4f;
    /** How far the reader behind the sheet is blurred, on API 31+ where blur is enabled. */
    private static final int BLUR_DP = 24;
    private final Activity activity;
    private final Theme theme;
    private final Dialog dialog;

    ActionsSheet(Activity activity, Theme theme, PremiumAccess premium, Consumer<String> onPick) {
        assert ACTIONS.length == GLYPHS.length && onPick != null;
        this.activity = activity;
        this.theme = theme;
        dialog = new Dialog(activity, theme.dark
                ? android.R.style.Theme_Material_Dialog_NoActionBar
                : android.R.style.Theme_Material_Light_Dialog_NoActionBar);
        dialog.setTitle("What do you want to do?");
        dialog.setCanceledOnTouchOutside(true);
        Window window = dialog.getWindow();
        assert window != null;
        boolean blur = blurAvailable();
        dialog.setContentView(content(premium, blur, path -> {
            dialog.dismiss();
            onPick.accept(path);
        }));
        // With blur, the window itself carries the sheet's glass shape, so the blurred region
        // matches the rounded corners; without it, the sheet draws its own shape.
        window.setBackgroundDrawable(blur ? sheetShape() : new ColorDrawable(0));
        if (blur && Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            window.setBackgroundBlurRadius(dp(BLUR_DP));
        }
        window.setLayout(ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT);
        window.setGravity(Gravity.BOTTOM);
        window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
        window.setDimAmount(DIM);
        window.setWindowAnimations(android.R.style.Animation_InputMethod);
    }

    void show() {
        if (!activity.isFinishing() && !activity.isDestroyed() && !dialog.isShowing()) {
            dialog.show();
        }
    }

    void dismiss() {
        if (dialog.isShowing()) dialog.dismiss();
    }

    /** Cross-window blur needs API 31 and can be off, for example in battery saver. */
    private boolean blurAvailable() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return false;
        WindowManager windows = activity.getSystemService(WindowManager.class);
        return windows != null && windows.isCrossWindowBlurEnabled();
    }

    /** Frosted glass, rounded at the top, with the light rim along its top edge. */
    private GradientDrawable sheetShape() {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(theme.glass.sheetFill);
        shape.setStroke(dp(1), theme.glass.highlight);
        float corner = dp(CORNER_DP);
        shape.setCornerRadii(new float[]{corner, corner, corner, corner, 0, 0, 0, 0});
        return shape;
    }

    private View content(PremiumAccess premium, boolean blur, Consumer<String> pick) {
        LinearLayout sheet = Ui.column(activity);
        int padding = dp(20);
        sheet.setPadding(padding, dp(10), padding, dp(20));
        if (!blur) sheet.setBackground(sheetShape());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            int basePx = dp(20);
            sheet.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = Ui.systemBars(insets);
                view.setPadding(padding + bars.left, view.getPaddingTop(),
                        padding + bars.right, basePx + bars.bottom);
                return insets;
            });
        }
        View handle = new View(activity);
        handle.setBackground(Ui.background(activity, theme.line, 0, 3));
        handle.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        LinearLayout.LayoutParams handleSize = new LinearLayout.LayoutParams(dp(40), dp(5));
        handleSize.gravity = Gravity.CENTER_HORIZONTAL;
        handleSize.bottomMargin = dp(12);
        sheet.addView(handle, handleSize);
        sheet.addView(Ui.heading(activity, theme.text, "What do you want to do?", 17));
        LinearLayout rows = Ui.column(activity);
        for (int index = 0; index < ACTIONS.length; index++) {
            String path = ACTIONS[index][0];
            assert Tool.find(path) != null : path;
            rows.addView(row(GLYPHS[index], ACTIONS[index][1], premium.premium(path),
                    () -> pick.accept(path)), Ui.spaced(activity, -1, -2, index == 0 ? 6 : 0));
        }
        TextView more = Ui.button(activity, theme, "More tools for this PDF", false);
        more.setOnClickListener(view -> pick.accept(MORE_TOOLS));
        rows.addView(more, Ui.spaced(activity, -1, -2, 10));
        ScrollView scroll = new ScrollView(activity);
        scroll.addView(rows, new ScrollView.LayoutParams(-1, -2));
        sheet.addView(scroll, new LinearLayout.LayoutParams(-1, -2));
        FrameLayout root = new FrameLayout(activity);
        root.addView(sheet, new FrameLayout.LayoutParams(-1, -2, Gravity.BOTTOM));
        return root;
    }

    private View row(Icon.Glyph glyph, String label, boolean pro, Runnable action) {
        LinearLayout row = Ui.row(activity);
        row.setMinimumHeight(dp(Ui.MIN_TOUCH_DP + 4));
        FrameLayout box = new FrameLayout(activity);
        box.setBackground(Ui.background(activity, pro ? theme.proSoft : theme.accentSoft, 0, 10));
        box.addView(new Icon(activity, glyph, pro ? theme.pro : theme.accent),
                new FrameLayout.LayoutParams(dp(20), dp(20), Gravity.CENTER));
        row.addView(box, new LinearLayout.LayoutParams(dp(36), dp(36)));
        TextView text = Ui.text(activity, label, 15, theme.text, false);
        LinearLayout.LayoutParams textSize = new LinearLayout.LayoutParams(0, -2, 1);
        textSize.leftMargin = dp(14);
        row.addView(text, textSize);
        if (pro) row.addView(ToolsView.proBadge(activity, theme));
        for (int index = 0; index < row.getChildCount(); index++) {
            row.getChildAt(index).setImportantForAccessibility(
                    View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS);
        }
        row.setContentDescription(pro ? label + ". Pro" : label);
        Ui.setButtonRole(row);
        row.setFocusable(true);
        row.setClickable(true);
        Ui.pressable(row, theme);
        row.setOnClickListener(view -> action.run());
        return row;
    }

    private int dp(float value) { return Ui.dp(activity, value); }
}
