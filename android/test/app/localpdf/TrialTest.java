package app.localpdf;

public final class TrialTest {
    private static final long DAY = 24L * 60 * 60 * 1000;

    public static void main(String[] args) {
        long start = 1000;
        long duration = 7L * 24 * 60 * 60 * 1000;
        check(Trial.active(start, 0, start), "first launch");
        check(Trial.active(start, start, start + duration - 1), "before the deadline");
        check(!Trial.active(start, start, start + duration), "exactly seven days");
        check(!Trial.active(start, start + duration, start), "clock rollback after expiration");
        check(!Trial.active(0, start, start), "no trial start");
        daysLeft(start, duration);
    }

    private static void daysLeft(long start, long duration) {
        check(Trial.daysLeft(start, 0, start) == 7, "seven days left on first launch");
        check(Trial.daysLeft(start, start, start + 1) == 7, "partial day rounds up");
        check(Trial.daysLeft(start, start, start + DAY) == 6, "one full day used");
        check(Trial.daysLeft(start, start, start + DAY + 1) == 6, "just past one day");
        check(Trial.daysLeft(start, start, start + duration - 1) == 1, "last millisecond");
        check(Trial.daysLeft(start, start, start + duration) == 0, "ended at seven days");
        check(Trial.daysLeft(start, start, start + 30 * DAY) == 0, "long after the end");
        check(Trial.daysLeft(start, start + 3 * DAY, start) == 4, "clock rollback keeps latest");
        check(Trial.daysLeft(start, start + duration, start) == 0, "rollback after the end");
        check(Trial.daysLeft(0, start, start) == 0, "no trial start");
        check(Trial.daysLeft(start, 0, start - 1) == 0, "clock before the start");
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
    }
}
