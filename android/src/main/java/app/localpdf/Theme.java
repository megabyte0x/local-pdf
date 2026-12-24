package app.localpdf;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.drawable.ColorDrawable;
import android.os.Build;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;

/** The resolved light or dark palette, chosen from the appearance setting and system mode. */
final class Theme {
    static final String PREFERENCES = "local-pdf-settings";
    static final String APPEARANCE = "appearance";
    static final String SYSTEM = "system";
    static final String LIGHT = "light";
    static final String DARK = "dark";
    static final String[] APPEARANCES = {SYSTEM, LIGHT, DARK};
    /** Overlays drawn on camera frames and photos stay bright in either theme. */
    static final int CAMERA_ACCENT = 0xff5FC9B0;
    static final int CAMERA_TEXT = 0xffE8EEEC;

    private static final Theme LIGHT_THEME = new Theme(false,
            0xffF6F7F5, 0xffFFFFFF, 0xffDDE3E0, 0xff14201D, 0xff55625E,
            0xff0E6B5C, 0xffFFFFFF, 0xffE3F1ED, 0xff3B2F99, 0xffEEEBFB,
            0xffE6EAE8, 0xffEEF1EF, 0xffCFE9E2, 0xffE9ECEA);
    private static final Theme DARK_THEME = new Theme(true,
            0xff101614, 0xff1A2220, 0xff2C3633, 0xffE8EEEC, 0xffA3B0AC,
            0xff5FC9B0, 0xff0B1F1A, 0xff1E3A33, 0xffC2B9FF, 0xff2A2550,
            0xff232C29, 0xff252F2C, 0xff1E4A40, 0xff0C1110);

    final boolean dark;
    final int bg;
    final int panel;
    final int line;
    final int text;
    final int muted;
    final int accent;
    final int onAccent;
    final int accentSoft;
    final int pro;
    final int proSoft;
    /** The segmented control's track. */
    final int track;
    /** Hairline between rows inside one panel. */
    final int divider;
    /** Secondary text on an accent fill. */
    final int onAccentMuted;
    /** Behind a PDF page in the reader. */
    final int reader;
    /** Touch feedback over any surface. */
    final int ripple;

    private Theme(boolean dark, int bg, int panel, int line, int text, int muted, int accent,
            int onAccent, int accentSoft, int pro, int proSoft, int track, int divider,
            int onAccentMuted, int reader) {
        this.dark = dark;
        this.bg = bg;
        this.panel = panel;
        this.line = line;
        this.text = text;
        this.muted = muted;
        this.accent = accent;
        this.onAccent = onAccent;
        this.accentSoft = accentSoft;
        this.pro = pro;
        this.proSoft = proSoft;
        this.track = track;
        this.divider = divider;
        this.onAccentMuted = onAccentMuted;
        this.reader = reader;
        this.ripple = dark ? 0x33ffffff : 0x1f000000;
    }

    static Theme resolve(Context context) {
        int night = context.getResources().getConfiguration().uiMode
                & Configuration.UI_MODE_NIGHT_MASK;
        return isDark(appearance(context), night == Configuration.UI_MODE_NIGHT_YES)
                ? DARK_THEME : LIGHT_THEME;
    }

    /** Pure resolution, kept separate so it can be tested without a device. */
    static boolean isDark(String appearance, boolean systemNight) {
        assert isAppearance(appearance) : appearance;
        if (LIGHT.equals(appearance)) return false;
        if (DARK.equals(appearance)) return true;
        return systemNight;
    }

    static boolean isAppearance(String value) {
        for (String known : APPEARANCES) if (known.equals(value)) return true;
        return false;
    }

    static String appearance(Context context) {
        String value = preferences(context).getString(APPEARANCE, SYSTEM);
        return isAppearance(value) ? value : SYSTEM;
    }

    static void setAppearance(Context context, String value) {
        assert isAppearance(value) : value;
        preferences(context).edit().putString(APPEARANCE, value).apply();
    }

    private static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE);
    }

    /** The value passed to tool pages as the theme query parameter. */
    String queryValue() { return dark ? DARK : LIGHT; }

    /**
     * Call before super.onCreate so the window, dialogs and widgets match the palette.
     * Call styleBars after super.onCreate.
     */
    static Theme applyTo(Activity activity) {
        Theme theme = resolve(activity);
        int style = activity.getResources().getIdentifier(
                theme.dark ? "AppTheme" : "AppThemeLight", "style", activity.getPackageName());
        activity.setTheme(style != 0 ? style : theme.dark
                ? android.R.style.Theme_Material_NoActionBar
                : android.R.style.Theme_Material_Light_NoActionBar);
        return theme;
    }

    @SuppressWarnings("deprecation")
    void styleBars(Window window) {
        window.setBackgroundDrawable(new ColorDrawable(bg));
        window.setStatusBarColor(bg);
        window.setNavigationBarColor(bg);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller == null) return;
            int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(dark ? 0 : lightBars, lightBars);
        } else {
            View decor = window.getDecorView();
            int lightBars = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR
                    | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            int flags = decor.getSystemUiVisibility() & ~lightBars;
            decor.setSystemUiVisibility(dark ? flags : flags | lightBars);
        }
    }
}
