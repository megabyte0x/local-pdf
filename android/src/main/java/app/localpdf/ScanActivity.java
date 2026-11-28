package app.localpdf;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.hardware.Camera;
import android.net.Uri;
import android.os.Bundle;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Date;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

@SuppressWarnings("deprecation")
public class ScanActivity extends Activity {
    private static final int PERMISSION = 30, IMPORT = 31, SAVE = 32;
    private static final Executor FILES = Executors.newSingleThreadExecutor();
    private static final String[] FILTERS = {"Color", "Grayscale", "B&W"};
    private final ArrayList<File> pages = new ArrayList<>();
    private File session, original, pendingSave;
    private String screen = "camera";
    private TextureView preview;
    private FrameLayout cameraFrame;
    private Camera camera;
    private boolean resumed, busy, permissionRequested, flash;
    private TextView capture, flashButton, cameraMessage;
    private Bitmap bitmap;
    private CropView crop;
    private int rotation, filter;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        String sessionId = state == null ? UUID.randomUUID().toString() : state.getString("session");
        session = new File(getCacheDir(), "scan-" + sessionId);
        session.mkdirs();
        if (state != null) {
            ArrayList<String> names = state.getStringArrayList("pages");
            if (names != null) for (String name : names) {
                File file = new File(session, name);
                if (file.isFile()) pages.add(file);
            }
            if (state.getString("save") != null) pendingSave = new File(session, state.getString("save"));
            rotation = state.getInt("rotation");
            filter = state.getInt("filter");
            permissionRequested = state.getBoolean("permission");
            if (state.getString("original") != null) {
                original = new File(session, state.getString("original"));
                if (original.isFile() && "crop".equals(state.getString("screen"))) {
                    loadCrop(original, state.getFloatArray("crop"));
                    return;
                }
            }
            if ("review".equals(state.getString("screen"))) {
                showReview();
                return;
            }
        }
        showCamera();
    }

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        if ("camera".equals(screen) && preview != null && !busy) {
            if (!permissionRequested && !hasCameraPermission()) {
                permissionRequested = true;
                requestPermissions(new String[]{Manifest.permission.CAMERA}, PERMISSION);
            } else if (preview.isAvailable()) startCamera();
        }
    }

    @Override protected void onPause() {
        resumed = false;
        stopCamera();
        super.onPause();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("session", session.getName().substring(5));
        ArrayList<String> names = new ArrayList<>();
        for (File file : pages) names.add(file.getName());
        state.putStringArrayList("pages", names);
        state.putString("screen", screen);
        if (pendingSave != null) state.putString("save", pendingSave.getName());
        if (original != null) state.putString("original", original.getName());
        state.putInt("rotation", rotation);
        state.putInt("filter", filter);
        state.putBoolean("permission", permissionRequested);
        if (crop != null) state.putFloatArray("crop", crop.points());
    }

    @Override protected void onDestroy() {
        stopCamera();
        if (isFinishing()) FILES.execute(() -> {
            File[] files = session.listFiles();
            if (files != null) for (File file : files) file.delete();
            session.delete();
        });
        super.onDestroy();
    }

    private void showCamera() {
        screen = "camera";
        crop = null;
        bitmap = null;
        LinearLayout root = shell("Scan document", pages.isEmpty() ? "Fit the paper inside the guide." : pageCount());
        cameraFrame = new FrameLayout(this);
        cameraFrame.setBackgroundColor(0xff0a1014);
        cameraFrame.setClipChildren(true);
        preview = new TextureView(this);
        cameraFrame.addView(preview, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        cameraFrame.addView(new Guide(), new FrameLayout.LayoutParams(-1, -1));
        cameraMessage = Ui.text(this, "", 14, Ui.TEXT, false);
        cameraMessage.setGravity(Gravity.CENTER);
        cameraMessage.setPadding(dp(20), 0, dp(20), 0);
        cameraFrame.addView(cameraMessage, new FrameLayout.LayoutParams(-1, -1));
        cameraFrame.addOnLayoutChangeListener((view, l, t, r, b, ol, ot, or, ob) -> updatePreviewSize());
        root.addView(cameraFrame, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout controls = controls(root);
        flashButton = Ui.button(this, "Flash off", false);
        flashButton.setVisibility(View.GONE);
        flashButton.setOnClickListener(v -> setFlash());
        slot(controls, flashButton);
        capture = Ui.button(this, "Capture", true);
        capture.setEnabled(false);
        capture.setAlpha(.55f);
        capture.setOnClickListener(v -> takePhoto());
        slot(controls, capture);
        TextView importPhoto = Ui.button(this, "Import", false);
        importPhoto.setOnClickListener(v -> importPhoto());
        slot(controls, importPhoto);
        if (!pages.isEmpty()) {
            TextView review = Ui.button(this, "Review " + pageCount(), false);
            review.setOnClickListener(v -> showReview());
            fullAction(root, review);
        }
        preview.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override public void onSurfaceTextureAvailable(SurfaceTexture surface, int width, int height) { startCamera(); }
            @Override public void onSurfaceTextureSizeChanged(SurfaceTexture surface, int width, int height) {}
            @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) { stopCamera(); return true; }
            @Override public void onSurfaceTextureUpdated(SurfaceTexture surface) {}
        });
        setContentView(root);
        if (resumed && preview.isAvailable()) startCamera();
    }

    private void startCamera() {
        if (!resumed || busy || camera != null || preview == null || !preview.isAvailable() || !screen.equals("camera")) return;
        if (!hasCameraPermission()) {
            cameraMessage.setText("Allow camera access, or import a photo.");
            cameraMessage.setOnClickListener(v -> requestPermissions(new String[]{Manifest.permission.CAMERA}, PERMISSION));
            return;
        }
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            int id = -1;
            for (int i = 0; i < Camera.getNumberOfCameras(); i++) {
                Camera.getCameraInfo(i, info);
                if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) { id = i; break; }
            }
            if (id < 0) throw new IOException("No back camera");
            camera = Camera.open(id);
            int display = getWindowManager().getDefaultDisplay().getRotation();
            int degrees = display == Surface.ROTATION_90 ? 90 : display == Surface.ROTATION_180 ? 180 : display == Surface.ROTATION_270 ? 270 : 0;
            camera.setDisplayOrientation((info.orientation - degrees + 360) % 360);
            Camera.Parameters parameters = camera.getParameters();
            List<String> focus = parameters.getSupportedFocusModes();
            if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
                parameters.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
            }
            parameters.setJpegQuality(94);
            parameters.setRotation((info.orientation + degrees) % 360);
            Camera.Size selected = parameters.getPictureSize();
            Camera.Size smallest = selected;
            for (Camera.Size size : parameters.getSupportedPictureSizes()) {
                if ((long) size.width * size.height < (long) smallest.width * smallest.height) smallest = size;
                if (size.width <= 3600 && (selected.width > 3600
                        || (long) size.width * size.height > (long) selected.width * selected.height)) selected = size;
            }
            if (selected.width > 3600) selected = smallest;
            parameters.setPictureSize(selected.width, selected.height);
            Camera.Size best = parameters.getPreviewSize();
            for (Camera.Size size : parameters.getSupportedPreviewSizes()) {
                if (size.width > 1920) continue;
                if (previewScore(size, selected) < previewScore(best, selected)) best = size;
            }
            parameters.setPreviewSize(best.width, best.height);
            List<String> supportedFlash = parameters.getSupportedFlashModes();
            boolean canFlash = supportedFlash != null && supportedFlash.contains(Camera.Parameters.FLASH_MODE_TORCH)
                    && supportedFlash.contains(Camera.Parameters.FLASH_MODE_OFF);
            if (canFlash) parameters.setFlashMode(flash ? Camera.Parameters.FLASH_MODE_TORCH : Camera.Parameters.FLASH_MODE_OFF);
            camera.setParameters(parameters);
            camera.setPreviewTexture(preview.getSurfaceTexture());
            camera.startPreview();
            cameraMessage.setText("");
            cameraMessage.setOnClickListener(null);
            cameraMessage.setClickable(false);
            flashButton.setVisibility(canFlash ? View.VISIBLE : View.GONE);
            flashButton.setText(flash ? "Flash on" : "Flash off");
            capture.setEnabled(true);
            capture.setAlpha(1);
            updatePreviewSize();
        } catch (RuntimeException | IOException error) {
            stopCamera();
            cameraMessage.setText("Camera unavailable. You can import a photo.");
        }
    }

    private static double previewScore(Camera.Size preview, Camera.Size photo) {
        return Math.abs((double) preview.width / preview.height - (double) photo.width / photo.height) * 10
                + Math.abs(1280 - preview.width) / 4000.0;
    }

    private void updatePreviewSize() {
        if (camera == null || preview == null || cameraFrame.getHeight() == 0 || cameraFrame.getWidth() == 0) return;
        Camera.Size image = camera.getParameters().getPreviewSize();
        int width = cameraFrame.getWidth(), height = cameraFrame.getHeight();
        float scale = Math.min((float) width / image.height, (float) height / image.width);
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) preview.getLayoutParams();
        int w = Math.round(image.height * scale), h = Math.round(image.width * scale);
        if (params.width == w && params.height == h) return;
        params.width = w;
        params.height = h;
        preview.setLayoutParams(params);
    }

    private void setFlash() {
        if (camera == null) return;
        try {
            Camera.Parameters params = camera.getParameters();
            params.setFlashMode(flash ? Camera.Parameters.FLASH_MODE_OFF : Camera.Parameters.FLASH_MODE_TORCH);
            camera.setParameters(params);
            flash = !flash;
            flashButton.setText(flash ? "Flash on" : "Flash off");
        } catch (RuntimeException error) { notifyUser("Flash couldn’t be changed."); }
    }

    private void stopCamera() {
        if (camera != null) {
            camera.release();
            camera = null;
        }
        if (capture != null) {
            capture.setEnabled(false);
            capture.setAlpha(.55f);
        }
    }

    private void takePhoto() {
        if (camera == null || busy) return;
        busy = true;
        capture.setEnabled(false);
        rotation = 0;
        filter = 0;
        try {
            camera.takePicture(null, null, (jpeg, source) -> {
                stopCamera();
                showLoading("Preparing photo…");
                FILES.execute(() -> {
                    File photo = randomFile("photo");
                    try (FileOutputStream output = new FileOutputStream(photo)) { output.write(jpeg); }
                    catch (IOException error) { photo.delete(); cropFailed(); return; }
                    runOnUiThread(() -> loadCrop(photo, null));
                });
            });
        } catch (RuntimeException error) {
            busy = false;
            stopCamera();
            startCamera();
            notifyUser("Couldn’t take a photo. Try again.");
        }
    }

    private void importPhoto() {
        if (busy) return;
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        picker.addCategory(Intent.CATEGORY_OPENABLE);
        picker.setType("image/*");
        picker.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        startActivityForResult(picker, IMPORT);
    }

    private void loadCrop(File file, float[] savedPoints) {
        if (isDestroyed() || isFinishing()) { file.delete(); return; }
        screen = "crop";
        original = file;
        busy = true;
        showLoading("Preparing photo…");
        int savedRotation = rotation;
        FILES.execute(() -> {
            try {
                Bitmap loaded = ScanImages.decode(file, 2200);
                if (savedRotation != 0) loaded = rotated(loaded, savedRotation);
                float[] points = savedPoints == null ? ScanImages.suggest(loaded) : savedPoints;
                Bitmap ready = loaded;
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) return;
                    bitmap = ready;
                    busy = false;
                    showCrop(points);
                });
            } catch (IOException | RuntimeException error) { cropFailed(); }
        });
    }

    private void showCrop(float[] points) {
        screen = "crop";
        LinearLayout root = shell("Crop page", "Drag the corners to fit the paper.");
        crop = new CropView(this, bitmap, points);
        root.addView(crop, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout options = controls(root);
        TextView rotate = Ui.button(this, "Rotate", false);
        rotate.setOnClickListener(v -> {
            float[] previous = crop.points(), next = new float[8];
            for (int i = 0; i < 4; i++) {
                int source = ((i + 3) % 4) * 2;
                next[i * 2] = 1 - previous[source + 1];
                next[i * 2 + 1] = previous[source];
            }
            bitmap = rotated(bitmap, 90);
            rotation = (rotation + 90) % 360;
            showCrop(next);
        });
        slot(options, rotate);
        TextView reset = Ui.button(this, "Full frame", false);
        reset.setOnClickListener(v -> crop.setPoints(ScanImages.fullFrame()));
        slot(options, reset);
        TextView chooseFilter = Ui.button(this, FILTERS[filter], false);
        chooseFilter.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("Page filter")
                .setSingleChoiceItems(FILTERS, filter, (dialog, which) -> {
                    filter = which;
                    chooseFilter.setText(FILTERS[which]);
                    dialog.dismiss();
                }).setNegativeButton("Cancel", null).show());
        slot(options, chooseFilter);
        TextView keep = Ui.button(this, "Keep page", true);
        keep.setOnClickListener(v -> keepPage());
        fullAction(root, keep);
        setContentView(root);
    }

    private void keepPage() {
        if (busy || crop == null) return;
        busy = true;
        float[] points = crop.points();
        Bitmap source = bitmap;
        int selectedFilter = filter;
        File photo = original;
        showLoading("Adding page…");
        FILES.execute(() -> {
            File page = randomFile("page");
            try {
                Bitmap result = ScanImages.crop(source, points, selectedFilter);
                try (FileOutputStream out = new FileOutputStream(page)) {
                    if (!result.compress(Bitmap.CompressFormat.JPEG, 91, out)) throw new IOException("Compression failed");
                } finally { result.recycle(); }
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) { page.delete(); return; }
                    photo.delete();
                    original = null;
                    bitmap = null;
                    busy = false;
                    pages.add(page);
                    showReview();
                });
            } catch (IOException | RuntimeException error) {
                page.delete();
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    busy = false;
                    showCrop(points);
                    notifyUser("Couldn’t add this page.");
                });
            }
        });
    }

    private void showReview() {
        stopCamera();
        screen = "review";
        crop = null;
        bitmap = null;
        LinearLayout root = shell("Review scan", pageCount());
        ScrollView scroll = new ScrollView(this);
        LinearLayout list = Ui.column(this);
        list.setPadding(dp(16), 0, dp(16), dp(12));
        scroll.addView(list);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        for (int i = 0; i < pages.size(); i++) {
            final int index = i;
            File page = pages.get(i);
            LinearLayout row = new LinearLayout(this);
            row.setPadding(dp(10), dp(9), dp(10), dp(9));
            row.setGravity(Gravity.CENTER_VERTICAL);
            row.setBackground(Ui.background(this, Ui.PANEL, Ui.LINE, 12));
            LinearLayout.LayoutParams rowSize = new LinearLayout.LayoutParams(-1, -2);
            rowSize.topMargin = dp(7);
            list.addView(row, rowSize);
            ImageView thumb = new ImageView(this);
            thumb.setScaleType(ImageView.ScaleType.FIT_CENTER);
            row.addView(thumb, new LinearLayout.LayoutParams(dp(59), dp(74)));
            FILES.execute(() -> {
                try {
                    Bitmap thumbnail = ScanImages.decode(page, 160);
                    runOnUiThread(() -> { if (thumb.isAttachedToWindow()) thumb.setImageBitmap(thumbnail); });
                } catch (IOException ignored) {}
            });
            TextView title = Ui.text(this, "Page " + (i + 1), 15, Ui.TEXT, true);
            title.setPadding(dp(8), 0, 0, 0);
            row.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
            smallAction(row, "↑", "Move page up", i > 0, () -> reorder(index, index - 1));
            smallAction(row, "↓", "Move page down", i < pages.size() - 1, () -> reorder(index, index + 1));
            smallAction(row, "×", "Delete page", true, () -> new AlertDialog.Builder(this)
                    .setTitle("Delete page " + (index + 1) + "?")
                    .setNegativeButton("Cancel", null).setPositiveButton("Delete", (dialog, which) -> {
                        pages.remove(index).delete();
                        if (pages.isEmpty()) showCamera(); else showReview();
                    }).show());
        }
        LinearLayout actions = controls(root);
        TextView more = Ui.button(this, "Add page", false);
        more.setOnClickListener(v -> showCamera());
        slot(actions, more);
        TextView save = Ui.button(this, "Save PDF", true);
        save.setEnabled(!pages.isEmpty() && pendingSave == null);
        save.setOnClickListener(v -> save());
        slot(actions, save);
        setContentView(root);
    }

    private void reorder(int from, int to) {
        Collections.swap(pages, from, to);
        showReview();
    }

    private void save() {
        if (pages.isEmpty() || busy || pendingSave != null) return;
        busy = true;
        showLoading("Creating PDF…");
        ArrayList<File> images = new ArrayList<>(pages);
        FILES.execute(() -> {
            File output = new File(session, UUID.randomUUID().toString() + ".pdf");
            try { ScanImages.pdf(images, output); }
            catch (IOException | RuntimeException error) {
                output.delete();
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    busy = false;
                    showReview();
                    notifyUser("Couldn’t create the PDF.");
                });
                return;
            }
            runOnUiThread(() -> {
                if (isDestroyed() || isFinishing()) { output.delete(); return; }
                busy = false;
                pendingSave = output;
                showReview();
                String stamp = new SimpleDateFormat("yyyy-MM-dd_HHmm", Locale.ROOT).format(new Date());
                try { OutputFiles.choose(this, SAVE, "Scan_" + stamp + ".pdf", "application/pdf"); }
                catch (RuntimeException error) {
                    pendingSave = null;
                    output.delete();
                    showReview();
                    notifyUser("Android’s file picker is unavailable.");
                }
            });
        });
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == IMPORT && uri != null) {
            stopCamera();
            busy = true;
            rotation = 0;
            filter = 0;
            showLoading("Importing photo…");
            FILES.execute(() -> {
                File photo = randomFile("photo");
                try (InputStream in = getContentResolver().openInputStream(uri); FileOutputStream out = new FileOutputStream(photo)) {
                    if (in == null) throw new IOException("Missing input stream");
                    byte[] buffer = new byte[65536];
                    int read;
                    long total = 0;
                    while ((read = in.read(buffer)) != -1) {
                        total += read;
                        if (total > 70L * 1024 * 1024) throw new IOException("Image too large");
                        out.write(buffer, 0, read);
                    }
                } catch (IOException | RuntimeException error) { photo.delete(); cropFailed(); return; }
                runOnUiThread(() -> loadCrop(photo, null));
            });
        } else if (request == SAVE && pendingSave != null) {
            File output = pendingSave;
            pendingSave = null;
            if (uri != null) OutputFiles.write(this, FILES, output, uri, () -> {});
            else output.delete();
            showReview();
        }
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == PERMISSION) startCamera();
    }

    @Override public void onBackPressed() {
        if (busy) return;
        if (screen.equals("crop")) {
            if (original != null) original.delete();
            original = null;
            showCamera();
        } else if (!pages.isEmpty()) {
            new AlertDialog.Builder(this).setTitle("Discard this scan?")
                    .setMessage("Any pages you haven’t saved will be lost.")
                    .setNegativeButton("Keep scanning", null)
                    .setPositiveButton("Discard", (dialog, which) -> finish()).show();
        } else super.onBackPressed();
    }

    private void cropFailed() {
        runOnUiThread(() -> {
            if (isDestroyed() || isFinishing()) return;
            if (original != null) original.delete();
            original = null;
            busy = false;
            showCamera();
            notifyUser("This image couldn’t be opened.");
        });
    }

    private void showLoading(String label) {
        TextView status = Ui.text(this, label, 17, Ui.TEXT, true);
        status.setGravity(Gravity.CENTER);
        status.setBackgroundColor(Ui.BG);
        setContentView(status);
    }

    private LinearLayout shell(String title, String subtitle) {
        LinearLayout root = Ui.column(this);
        root.setBackgroundColor(Ui.BG);
        LinearLayout heading = new LinearLayout(this);
        heading.setPadding(dp(13), dp(7), dp(12), dp(12));
        heading.setGravity(Gravity.CENTER_VERTICAL);
        TextView back = Ui.button(this, "‹", false);
        back.setTextSize(24);
        back.setContentDescription("Back");
        back.setOnClickListener(v -> onBackPressed());
        heading.addView(back, new LinearLayout.LayoutParams(dp(48), -2));
        LinearLayout labels = Ui.column(this);
        labels.setPadding(dp(12), 0, 0, 0);
        labels.addView(Ui.text(this, title, 20, Ui.TEXT, true));
        labels.addView(Ui.text(this, subtitle, 13, Ui.MUTED, false));
        heading.addView(labels, new LinearLayout.LayoutParams(0, -2, 1));
        root.addView(heading);
        return root;
    }

    private LinearLayout controls(LinearLayout root) {
        LinearLayout row = new LinearLayout(this);
        row.setPadding(dp(12), dp(8), dp(12), dp(8));
        root.addView(row);
        return row;
    }

    private void slot(LinearLayout actions, View button) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(0, -2, 1);
        size.setMargins(dp(3), 0, dp(3), 0);
        actions.addView(button, size);
    }

    private void fullAction(LinearLayout root, View button) {
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(-1, -2);
        size.setMargins(dp(15), 0, dp(15), dp(9));
        root.addView(button, size);
    }

    private void smallAction(LinearLayout row, String label, String hint, boolean enabled, Runnable action) {
        TextView button = Ui.button(this, label, false);
        button.setTextSize(18);
        button.setPadding(0, 0, 0, 0);
        button.setEnabled(enabled);
        button.setAlpha(enabled ? 1 : .35f);
        button.setContentDescription(hint);
        button.setOnClickListener(v -> action.run());
        LinearLayout.LayoutParams size = new LinearLayout.LayoutParams(dp(43), dp(48));
        size.leftMargin = dp(4);
        row.addView(button, size);
    }

    private static Bitmap rotated(Bitmap source, int degrees) {
        Matrix matrix = new Matrix();
        matrix.postRotate(degrees);
        return Bitmap.createBitmap(source, 0, 0, source.getWidth(), source.getHeight(), matrix, true);
    }

    private boolean hasCameraPermission() { return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED; }
    private int dp(float value) { return Ui.dp(this, value); }
    private String pageCount() { return pages.size() + (pages.size() == 1 ? " page" : " pages"); }
    private File randomFile(String type) { return new File(session, type + "-" + UUID.randomUUID() + ".jpg"); }
    private void notifyUser(String text) { Toast.makeText(this, text, Toast.LENGTH_LONG).show(); }

    private final class Guide extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        Guide() { super(ScanActivity.this); }
        @Override protected void onDraw(Canvas canvas) {
            int width = Math.min(getWidth(), Math.round(getHeight() * .77f));
            int height = Math.min(Math.round(width * 1.25f), getHeight());
            float l = (getWidth() - width) / 2f + dp(18), r = getWidth() - l;
            float t = (getHeight() - height) / 2f + dp(20), b = getHeight() - t;
            if (r <= l || b <= t) return;
            paint.setColor(Ui.ACCENT);
            paint.setStrokeWidth(dp(2));
            paint.setStrokeCap(Paint.Cap.ROUND);
            int edge = dp(23);
            for (float x : new float[]{l, r}) for (float y : new float[]{t, b}) {
                canvas.drawLine(x, y, x + (x == l ? edge : -edge), y, paint);
                canvas.drawLine(x, y, x, y + (y == t ? edge : -edge), paint);
            }
        }
    }
}
