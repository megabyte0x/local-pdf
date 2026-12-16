package app.localpdf;

final class Trial {
    private static final long DURATION_MILLIS = 7L * 24 * 60 * 60 * 1000;

    static boolean active(long firstLaunch, long latestSeen, long now) {
        long effectiveTime = Math.max(latestSeen, now);
        return firstLaunch > 0 && effectiveTime >= firstLaunch
                && effectiveTime - firstLaunch < DURATION_MILLIS;
    }
}
