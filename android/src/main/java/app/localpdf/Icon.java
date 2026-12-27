package app.localpdf;

import android.content.Context;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.view.View;

/** Decorative line icons drawn on a 24-unit grid, traced from the approved mockup. */
final class Icon extends View {
    enum Glyph {
        SEARCH, FILE, SCAN, MERGE, COMPRESS, SIGN, IMAGES, OCR,
        HOME, TOOLS, SETTINGS, CHECK, CLOSE, BACK, SHARE
    }

    private static final float GRID = 24f;
    private static final float STROKE = 1.8f;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
    private final Path path = new Path();
    private final RectF box = new RectF();
    private final Glyph glyph;

    Icon(Context context, Glyph glyph, int color) {
        super(context);
        assert glyph != null;
        this.glyph = glyph;
        paint.setColor(color);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeCap(Paint.Cap.ROUND);
        paint.setStrokeJoin(Paint.Join.ROUND);
        paint.setStrokeWidth(STROKE);
        setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
    }

    void setColor(int color) {
        paint.setColor(color);
        invalidate();
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        float size = Math.min(getWidth() - getPaddingLeft() - getPaddingRight(),
                getHeight() - getPaddingTop() - getPaddingBottom());
        if (size <= 0) return;
        canvas.save();
        canvas.translate(getPaddingLeft() + (getWidth() - getPaddingLeft() - getPaddingRight()
                - size) / 2, getPaddingTop() + (getHeight() - getPaddingTop()
                - getPaddingBottom() - size) / 2);
        canvas.scale(size / GRID, size / GRID);
        draw(canvas, glyph);
        canvas.restore();
    }

    private void draw(Canvas canvas, Glyph type) {
        switch (type) {
            case SEARCH -> {
                canvas.drawCircle(11, 11, 7, paint);
                lines(canvas, 20, 20, 16, 16);
            }
            case FILE -> {
                lines(canvas, 14, 3, 7, 3, 5, 5, 5, 19, 7, 21, 17, 21, 19, 19, 19, 8, 14, 3);
                lines(canvas, 14, 3, 14, 8, 19, 8);
            }
            case SCAN -> {
                corners(canvas, 3, 21, 2, 3);
                lines(canvas, 7, 12, 17, 12);
            }
            case MERGE -> {
                rect(canvas, 8, 7, 19, 21, 1.5f);
                lines(canvas, 5, 17, 5, 4, 16, 4);
            }
            case COMPRESS -> {
                lines(canvas, 4, 4, 9, 9);
                lines(canvas, 9, 5, 9, 9, 5, 9);
                lines(canvas, 20, 20, 15, 15);
                lines(canvas, 15, 19, 15, 15, 19, 15);
            }
            case SIGN -> {
                lines(canvas, 4, 17, 6, 13, 16, 3, 20, 7, 10, 17, 4, 17);
                lines(canvas, 4, 21, 20, 21);
            }
            case IMAGES -> {
                rect(canvas, 3, 5, 21, 19, 2);
                canvas.drawCircle(9, 10, 1.5f, paint);
                lines(canvas, 5, 17, 10, 13, 13, 15, 17, 11, 19, 13);
            }
            case OCR -> {
                corners(canvas, 4, 20, 1, 2);
                lines(canvas, 8, 9, 16, 9);
                lines(canvas, 8, 12, 16, 12);
                lines(canvas, 8, 15, 13, 15);
            }
            case HOME -> lines(canvas, 3, 11, 12, 4, 21, 11, 21, 20, 20, 21, 15, 21, 15, 15,
                    9, 15, 9, 21, 4, 21, 3, 20, 3, 11);
            case TOOLS -> {
                rect(canvas, 4, 4, 11, 11, 1.5f);
                rect(canvas, 13, 4, 20, 11, 1.5f);
                rect(canvas, 4, 13, 11, 20, 1.5f);
                rect(canvas, 13, 13, 20, 20, 1.5f);
            }
            case SETTINGS -> {
                canvas.drawCircle(12, 12, 3, paint);
                lines(canvas, 12, 2, 12, 5);
                lines(canvas, 12, 19, 12, 22);
                lines(canvas, 2, 12, 5, 12);
                lines(canvas, 19, 12, 22, 12);
                lines(canvas, 5, 5, 7, 7);
                lines(canvas, 17, 17, 19, 19);
                lines(canvas, 5, 19, 7, 17);
                lines(canvas, 17, 7, 19, 5);
            }
            case CHECK -> lines(canvas, 5, 12, 10, 17, 19, 7);
            case CLOSE -> {
                lines(canvas, 6, 6, 18, 18);
                lines(canvas, 18, 6, 6, 18);
            }
            case BACK -> lines(canvas, 15, 5, 8, 12, 15, 19);
            case SHARE -> {
                lines(canvas, 12, 3, 12, 15);
                lines(canvas, 8, 7, 12, 3, 16, 7);
                lines(canvas, 5, 13, 5, 19, 7, 21, 17, 21, 19, 19, 19, 13);
            }
        }
    }

    /** Four corner brackets of a square from low to high, with arms of the given length. */
    private void corners(Canvas canvas, float low, float high, float bend, float arm) {
        assert high > low && arm > bend;
        lines(canvas, low, low + arm + bend, low, low + bend, low + bend, low, low + arm + bend,
                low);
        lines(canvas, high - arm - bend, low, high - bend, low, high, low + bend, high,
                low + arm + bend);
        lines(canvas, high, high - arm - bend, high, high - bend, high - bend, high,
                high - arm - bend, high);
        lines(canvas, low + arm + bend, high, low + bend, high, low, high - bend, low,
                high - arm - bend);
    }

    private void rect(Canvas canvas, float left, float top, float right, float bottom,
            float radius) {
        box.set(left, top, right, bottom);
        canvas.drawRoundRect(box, radius, radius, paint);
    }

    private void lines(Canvas canvas, float... points) {
        assert points.length >= 4 && points.length % 2 == 0;
        path.reset();
        path.moveTo(points[0], points[1]);
        for (int i = 2; i < points.length; i += 2) path.lineTo(points[i], points[i + 1]);
        canvas.drawPath(path, paint);
    }
}
