package app.localpdf;

final class Trial {
    static final int DURATION_DAYS = 7;
    private static final long DAY_MILLIS = 24L * 60 * 60 * 1000;
    private static final long DURATION_MILLIS = DURATION_DAYS * DAY_MILLIS;

    static boolean active(long firstLaunch, long latestSeen, long now) {
        long effectiveTime = Math.max(latestSeen, now);
        return firstLaunch > 0 && effectiveTime >= firstLaunch
                && effectiveTime - firstLaunch < DURATION_MILLIS;
    }

    /** Whole days left in the trial, rounded up; 0 once it has ended or never started. */
    static int daysLeft(long firstLaunch, long latestSeen, long now) {
        if (!active(firstLaunch, latestSeen, now)) return 0;
        long remaining = firstLaunch + DURATION_MILLIS - Math.max(latestSeen, now);
        assert remaining > 0 && remaining <= DURATION_MILLIS;
        int days = (int) ((remaining + DAY_MILLIS - 1) / DAY_MILLIS);
        assert days >= 1 && days <= DURATION_DAYS;
        return days;
    }
}
