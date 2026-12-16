package app.localpdf;

public final class TrialTest {
    public static void main(String[] args) {
        long start = 1000;
        long duration = 7L * 24 * 60 * 60 * 1000;
        check(Trial.active(start, 0, start), "first launch");
        check(Trial.active(start, start, start + duration - 1), "before the deadline");
        check(!Trial.active(start, start, start + duration), "exactly seven days");
        check(!Trial.active(start, start + duration, start), "clock rollback after expiration");
        check(!Trial.active(0, start, start), "no trial start");
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError(label);
    }
}
