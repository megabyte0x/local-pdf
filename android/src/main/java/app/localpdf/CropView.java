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
    private final Bitmap bitmap;
    private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
    private final RectF display = new RectF();
    private final Path path = new Path();
    private float[] points;
    private int dragging = -1;

    CropView(Context context, Bitmap bitmap, float[] points) {
        super(context);
        this.bitmap = bitmap;
        this.points = points.clone();
        setContentDescription("Document crop. Drag each corner handle to adjust the edges.");
    }

    float[] points() { return points.clone(); }

    void setPoints(float[] next) {
        points = next.clone();
        invalidate();
    }

    @Override protected void onSizeChanged(int w, int h, int oldw, int oldh) {
        if (w == 0 || h == 0) return;
        int pad = Ui.dp(getContext(), 16);
        float scale = Math.min((float) Math.max(1, w - pad * 2) / bitmap.getWidth(),
                (float) Math.max(1, h - pad * 2) / bitmap.getHeight());
        float width = bitmap.getWidth() * scale, height = bitmap.getHeight() * scale;
        display.set((w - width) / 2, (h - height) / 2, (w + width) / 2, (h + height) / 2);
    }

    @Override protected void onDraw(Canvas canvas) {
        super.onDraw(canvas);
        paint.setStyle(Paint.Style.FILL);
        canvas.drawBitmap(bitmap, null, display, paint);
        path.reset();
        path.moveTo(x(0), y(0));
        for (int i = 2; i < 8; i += 2) path.lineTo(x(i), y(i));
        path.close();
        canvas.save();
        canvas.clipOutPath(path);
        paint.setColor(0x99000000);
        canvas.drawRect(display, paint);
        canvas.restore();
        paint.setColor(Ui.ACCENT);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(Ui.dp(getContext(), 2));
        canvas.drawPath(path, paint);
        paint.setStyle(Paint.Style.FILL);
        for (int i = 0; i < 8; i += 2) canvas.drawCircle(x(i), y(i), Ui.dp(getContext(), 7), paint);
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        if (event.getActionMasked() == MotionEvent.ACTION_DOWN) {
            double best = Ui.dp(getContext(), 44);
            for (int i = 0; i < 8; i += 2) {
                double d = Math.hypot(event.getX() - x(i), event.getY() - y(i));
                if (d < best) { best = d; dragging = i; }
            }
            return dragging != -1;
        }
        if (dragging < 0) return false;
        if (event.getActionMasked() == MotionEvent.ACTION_MOVE) {
            float[] candidate = points.clone();
            candidate[dragging] = clamp((event.getX() - display.left) / display.width());
            candidate[dragging + 1] = clamp((event.getY() - display.top) / display.height());
            if (ScanImages.valid(candidate)) setPoints(candidate);
        } else if (event.getActionMasked() == MotionEvent.ACTION_UP || event.getActionMasked() == MotionEvent.ACTION_CANCEL) {
            dragging = -1;
            performClick();
        }
        return true;
    }

    @Override public boolean performClick() { super.performClick(); return true; }
    private float x(int i) { return display.left + points[i] * display.width(); }
    private float y(int i) { return display.top + points[i + 1] * display.height(); }
    private static float clamp(float p) { return Math.min(1, Math.max(0, p)); }
}
