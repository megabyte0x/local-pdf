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
            0xffE6EAE8, 0xffEEF1EF, 0xffCFE9E2, 0xffE9ECEA,
            new Glass(0xffDDEFE8, 0xffEDF2EF, 0xffE9E6F8, 0xc2FFFFFF, 0x14000000, 0xccFFFFFF,
                    0xd9EEEBFB, 0xdbFFFFFF, 0xffE3F1ED, 0xf0FFFFFF, 0xff1A3A33));
    private static final Theme DARK_THEME = new Theme(true,
            0xff101614, 0xff1A2220, 0xff2C3633, 0xffE8EEEC, 0xffA3B0AC,
            0xff5FC9B0, 0xff0B1F1A, 0xff1E3A33, 0xffC2B9FF, 0xff2A2550,
            0xff232C29, 0xff252F2C, 0xff1E4A40, 0xff0C1110,
            new Glass(0xff14271F, 0xff101614, 0xff191830, 0xb31E2826, 0x40000000, 0x26FFFFFF,
                    0xcc2A2550, 0xe31E2826, 0xff1E3A33, 0xf01A2220, 0xff000000));

    /**
     * Frosted-glass surfaces, Android's stand-in for iOS Liquid Glass: translucent fills over a
     * soft backdrop gradient, a dark hairline edge and a light inner highlight. Every fill was
     * checked against the backdrop under it: body text and muted text stay at WCAG AA (4.5:1)
     * or better in both palettes, also where content scrolls under the floating tab bar.
     */
    static final class Glass {
        /** The backdrop gradient, top-left to bottom-right. */
        final int backdropTop;
        final int backdropMid;
        final int backdropBottom;
        /** Cards, panels, fields and secondary buttons. */
        final int fill;
        /** Hairline just outside a glass surface. */
        final int edge;
        /** Light rim just inside a glass surface. */
        final int highlight;
        /** The Pro trial strip. */
        final int proFill;
        /** The floating tab bar. */
        final int navFill;
        /** Behind the selected tab. */
        final int navSelected;
        /** The actions sheet, over a dimmed and, on API 31+, blurred reader. */
        final int sheetFill;
        /** The floating tab bar's shadow. */
        final int shadow;

        Glass(int backdropTop, int backdropMid, int backdropBottom, int fill, int edge,
                int highlight, int proFill, int navFill, int navSelected, int sheetFill,
                int shadow) {
            assert alpha(backdropTop) == 0xff && alpha(backdropMid) == 0xff
                    && alpha(backdropBottom) == 0xff : "the backdrop is opaque";
            assert alpha(fill) < 0xff && alpha(navFill) < 0xff : "glass is translucent";
            assert alpha(navSelected) == 0xff && alpha(shadow) == 0xff;
            this.backdropTop = backdropTop;
            this.backdropMid = backdropMid;
            this.backdropBottom = backdropBottom;
            this.fill = fill;
            this.edge = edge;
            this.highlight = highlight;
            this.proFill = proFill;
            this.navFill = navFill;
            this.navSelected = navSelected;
            this.sheetFill = sheetFill;
            this.shadow = shadow;
        }

        private static int alpha(int color) { return color >>> 24; }
    }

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
    final Glass glass;

    private Theme(boolean dark, int bg, int panel, int line, int text, int muted, int accent,
            int onAccent, int accentSoft, int pro, int proSoft, int track, int divider,
            int onAccentMuted, int reader, Glass glass) {
        assert glass != null;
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
        this.glass = glass;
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

    void styleBars(Window window) { styleBars(window, false); }

    /**
     * With backdrop set, the bars take the backdrop gradient's end colors so a glass screen has
     * no seam on releases that still color the bars (Android 15+ draws them transparent).
     */
    @SuppressWarnings("deprecation")
    void styleBars(Window window, boolean backdrop) {
        window.setBackgroundDrawable(new ColorDrawable(bg));
        window.setStatusBarColor(backdrop ? glass.backdropTop : bg);
        window.setNavigationBarColor(backdrop ? glass.backdropBottom : bg);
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
