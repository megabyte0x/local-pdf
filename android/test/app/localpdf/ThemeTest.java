package app.localpdf;

public final class ThemeTest {
    public static void main(String[] args) {
        check(!Theme.isDark(Theme.SYSTEM, false), "system light");
        check(Theme.isDark(Theme.SYSTEM, true), "system dark");
        check(!Theme.isDark(Theme.LIGHT, true), "light overrides a dark system");
        check(Theme.isDark(Theme.DARK, false), "dark overrides a light system");
        check(Theme.isAppearance("system") && Theme.isAppearance("light")
                && Theme.isAppearance("dark"), "known appearances");
        check(!Theme.isAppearance("sepia") && !Theme.isAppearance(null), "unknown appearance");
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
    }
}
