package app.localpdf;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.RectF;
import android.view.MotionEvent;
import android.view.View;

final class CropView extends View {
    private static final int NO_CORNER = -1;
    private static final int IMAGE_PADDING_DP = 16;
    private static final int HANDLE_RADIUS_DP = 7;
    private static final int HANDLE_TOUCH_RADIUS_DP = 44;

    private final Bitmap bitmap;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final RectF display = new RectF();
    private final Path path = new Path();
    private float[] points;
    private int dragging = NO_CORNER;

    CropView(Context context, Bitmap bitmap, float[] points) {
        super(context);
        assert !bitmap.isRecycled();
        assert ScanImages.normalized(points);
        this.bitmap = bitmap;
        this.points = points.clone();
        setContentDescription("Document crop. Drag each corner handle to adjust the edges.");
    }

    float[] points() {
        return points.clone();
    }

    void setPoints(float[] next) {
        assert ScanImages.normalized(next);
        points = next.clone();
        invalidate();
    }

    @Override protected void onSizeChanged(int widthPx, int heightPx, int oldWidth, int oldHeight) {
        if (widthPx == 0 || heightPx == 0) {
            display.setEmpty();
            return;
        }
        assert widthPx > 0 && heightPx > 0;
        int paddingPx = Ui.dp(getContext(), IMAGE_PADDING_DP);
        float scale = Math.min((float) Math.max(1, widthPx - paddingPx * 2) / bitmap.getWidth(),
                (float) Math.max(1, heightPx - paddingPx * 2) / bitmap.getHeight());
        float imageWidthPx = bitmap.getWidth() * scale;
        float imageHeightPx = bitmap.getHeight() * scale;
        display.set((widthPx - imageWidthPx) / 2, (heightPx - imageHeightPx) / 2,
                (widthPx + imageWidthPx) / 2, (heightPx + imageHeightPx) / 2);
        assert !display.isEmpty();
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        if (display.isEmpty()) return;
        assert !bitmap.isRecycled();
        assert points.length == ScanImages.COORDINATE_COUNT;
        paint.setStyle(Paint.Style.FILL);
        canvas.drawBitmap(bitmap, null, display, paint);
        path.reset();
        path.moveTo(xPx(0), yPx(0));
        for (int i = 1; i < ScanImages.CORNER_COUNT; i++) path.lineTo(xPx(i), yPx(i));
        path.close();
        canvas.save();
        canvas.clipOutPath(path);
        paint.setColor(0x99000000);
        canvas.drawRect(display, paint);
        canvas.restore();
        paint.setColor(Theme.CAMERA_ACCENT);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(Ui.dp(getContext(), 2));
        canvas.drawPath(path, paint);
        paint.setStyle(Paint.Style.FILL);
        int radiusPx = Ui.dp(getContext(), HANDLE_RADIUS_DP);
        for (int i = 0; i < ScanImages.CORNER_COUNT; i++) {
            canvas.drawCircle(xPx(i), yPx(i), radiusPx, paint);
        }
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN) {
            dragging = display.isEmpty() ? NO_CORNER : nearestCorner(event.getX(), event.getY());
            return dragging != NO_CORNER;
        }
        if (dragging == NO_CORNER) return false;
        if (action == MotionEvent.ACTION_MOVE && !display.isEmpty()) {
            moveCorner(event.getX(), event.getY());
        } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
            dragging = NO_CORNER;
            performClick();
        }
        return true;
    }

    private int nearestCorner(float touchXPx, float touchYPx) {
        assert !display.isEmpty();
        double bestPx = Ui.dp(getContext(), HANDLE_TOUCH_RADIUS_DP);
        int corner = NO_CORNER;
        for (int i = 0; i < ScanImages.CORNER_COUNT; i++) {
            double distancePx = Math.hypot(touchXPx - xPx(i), touchYPx - yPx(i));
            if (distancePx < bestPx) {
                bestPx = distancePx;
                corner = i;
            }
        }
        assert corner == NO_CORNER || bestPx < Ui.dp(getContext(), HANDLE_TOUCH_RADIUS_DP);
        return corner;
    }

    private void moveCorner(float touchXPx, float touchYPx) {
        assert dragging >= 0 && dragging < ScanImages.CORNER_COUNT;
        assert !display.isEmpty();
        float[] candidate = points.clone();
        int coordinate = dragging * ScanImages.COORDINATES_PER_CORNER;
        candidate[coordinate] = clamp((touchXPx - display.left) / display.width());
        candidate[coordinate + 1] = clamp((touchYPx - display.top) / display.height());
        if (ScanImages.valid(candidate)) {
            points = candidate;
            invalidate();
        }
    }

    @Override public boolean performClick() {
        super.performClick();
        return true;
    }

    private float xPx(int corner) {
        return display.left + points[corner * ScanImages.COORDINATES_PER_CORNER]
                * display.width();
    }

    private float yPx(int corner) {
        return display.top + points[corner * ScanImages.COORDINATES_PER_CORNER + 1]
                * display.height();
    }

    private static float clamp(float coordinate) {
        return Math.min(1, Math.max(0, coordinate));
    }
}
