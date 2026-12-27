package app.localpdf;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.Insets;
import android.graphics.Matrix;
import android.graphics.Paint;
import android.graphics.SurfaceTexture;
import android.graphics.drawable.GradientDrawable;
import android.hardware.Camera;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Log;
import android.view.Gravity;
import android.view.Surface;
import android.view.TextureView;
import android.view.View;
import android.view.WindowInsets;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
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
    private static final int PERMISSION = 30;
    private static final int IMPORT = 31;
    private static final int SAVE = 32;
    private static final String TAG = "ScanActivity";
    private static final String SESSION_PREFIX = "scan-";
    private static final String CAMERA_SCREEN = "camera";
    private static final String CROP_SCREEN = "crop";
    private static final String REVIEW_SCREEN = "review";
    private static final int QUARTER_TURN_DEGREES = 90;
    private static final int FULL_TURN_DEGREES = 360;
    private static final int PICTURE_MAX_WIDTH_PX = 3600;
    private static final int PREVIEW_MAX_WIDTH_PX = 1920;
    private static final int PREVIEW_PREFERRED_WIDTH_PX = 1280;
    private static final int THUMBNAIL_MAX_SIDE_PX = 160;
    private static final int CAPTURE_JPEG_QUALITY = 94;
    private static final int PAGE_JPEG_QUALITY = 91;
    private static final long IMPORT_MAX_BYTES = 70L * 1024 * 1024;
    private static final Executor FILES = Executors.newSingleThreadExecutor();
    private static final String[] FILTERS = {"Color", "Grayscale", "B&W"};
    private final ArrayList<File> pages = new ArrayList<>();
    private File session, original, pendingSave;
    private String screen = CAMERA_SCREEN;
    private TextureView preview;
    private FrameLayout cameraFrame;
    private Camera camera;
    private boolean resumed, busy, permissionRequested, flash;
    private TextView capture, flashButton, cameraMessage;
    private Bitmap bitmap;
    private CropView crop;
    private OnBackInvokedCallback scanBack;
    private int rotationDegrees, filter;
    private Theme theme;

    @Override protected void onCreate(Bundle state) {
        theme = Theme.applyTo(this);
        super.onCreate(state);
        theme.styleBars(getWindow());
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            scanBack = this::backFromScan;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, scanBack);
        }
        getWindow().addFlags(android.view.WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        String sessionId = state == null ? null : state.getString("session");
        if (sessionId == null) sessionId = UUID.randomUUID().toString();
        session = new File(getCacheDir(), SESSION_PREFIX + sessionId);
        if (!session.isDirectory() && !session.mkdirs()) {
            Log.w(TAG, "Could not create the scan cache directory");
        }
        if (state == null || !restoreSession(state)) showCamera();
    }

    private boolean restoreSession(Bundle state) {
        assert pages.isEmpty();
        assert session.getName().startsWith(SESSION_PREFIX);
        ArrayList<String> names = state.getStringArrayList("pages");
        if (names != null) {
            for (String name : names) {
                File file = new File(session, name);
                if (file.isFile()) pages.add(file);
            }
        }
        String saveName = state.getString("save");
        if (saveName != null) pendingSave = new File(session, saveName);
        rotationDegrees = state.getInt("rotation");
        filter = state.getInt("filter");
        permissionRequested = state.getBoolean("permission");
        String originalName = state.getString("original");
        String savedScreen = state.getString("screen");
        if (originalName != null) {
            original = new File(session, originalName);
            if (original.isFile() && CROP_SCREEN.equals(savedScreen)) {
                loadCrop(original, state.getFloatArray("crop"));
                return true;
            }
        }
        if (REVIEW_SCREEN.equals(savedScreen)) {
            showReview();
            return true;
        }
        return false;
    }

    @Override protected void onResume() {
        super.onResume();
        Analytics.get(this).record(Analytics.Event.screen_view, "scan");
        resumed = true;
        if (CAMERA_SCREEN.equals(screen) && preview != null && !busy) {
            if (!permissionRequested && !hasCameraPermission()) {
                permissionRequested = true;
                requestCameraPermission();
            } else if (preview.isAvailable()) {
                startCamera();
            }
        }
    }

    @Override protected void onPause() {
        resumed = false;
        stopCamera();
        super.onPause();
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        assert session.getName().startsWith(SESSION_PREFIX);
        assert rotationDegrees >= 0 && rotationDegrees < FULL_TURN_DEGREES;
        state.putString("session", session.getName().substring(SESSION_PREFIX.length()));
        ArrayList<String> names = new ArrayList<>();
        for (File file : pages) names.add(file.getName());
        state.putStringArrayList("pages", names);
        state.putString("screen", screen);
        if (pendingSave != null) state.putString("save", pendingSave.getName());
        if (original != null) state.putString("original", original.getName());
        state.putInt("rotation", rotationDegrees);
        state.putInt("filter", filter);
        state.putBoolean("permission", permissionRequested);
        if (crop != null) state.putFloatArray("crop", crop.points());
    }

    @Override protected void onDestroy() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(scanBack);
        }
        stopCamera();
        if (isFinishing()) FILES.execute(() -> {
            File[] files = session.listFiles();
            if (files != null) for (File file : files) file.delete();
            session.delete();
        });
        super.onDestroy();
    }

    private void showCamera() {
        screen = CAMERA_SCREEN;
        crop = null;
        bitmap = null;
        String subtitle = pages.isEmpty() ? "Fit the paper inside the guide." : pageCount();
        LinearLayout root = shell("Scan document", subtitle);
        addCameraFrame(root);
        addCameraControls(root);
        showScreen(root);
        if (resumed && preview.isAvailable()) startCamera();
    }

    private void addCameraFrame(LinearLayout root) {
        cameraFrame = new FrameLayout(this);
        cameraFrame.setBackgroundColor(0xff0a1014);
        cameraFrame.setClipChildren(true);
        preview = new TextureView(this);
        cameraFrame.addView(preview, new FrameLayout.LayoutParams(-1, -1, Gravity.CENTER));
        cameraFrame.addView(new Guide(), new FrameLayout.LayoutParams(-1, -1));
        cameraMessage = Ui.text(this, "", 14, Theme.CAMERA_TEXT, false);
        cameraMessage.setGravity(Gravity.CENTER);
        cameraMessage.setPadding(dp(20), 0, dp(20), 0);
        cameraFrame.addView(cameraMessage, new FrameLayout.LayoutParams(-1, -1));
        cameraFrame.addOnLayoutChangeListener(
                (view, l, t, r, b, ol, ot, or, ob) -> updatePreviewSize());
        root.addView(cameraFrame, new LinearLayout.LayoutParams(-1, 0, 1));
        preview.setSurfaceTextureListener(new TextureView.SurfaceTextureListener() {
            @Override public void onSurfaceTextureAvailable(SurfaceTexture surface,
                    int width, int height) {
                startCamera();
            }

            @Override public void onSurfaceTextureSizeChanged(SurfaceTexture surface,
                    int width, int height) {}

            @Override public boolean onSurfaceTextureDestroyed(SurfaceTexture surface) {
                stopCamera();
                return true;
            }

            @Override public void onSurfaceTextureUpdated(SurfaceTexture surface) {}
        });
    }

    private void addCameraControls(LinearLayout root) {
        LinearLayout controls = controls(root);
        flashButton = Ui.button(this, theme, "Flash off", false);
        flashButton.setVisibility(View.GONE);
        flashButton.setOnClickListener(v -> setFlash());
        slot(controls, flashButton);
        capture = Ui.button(this, theme, "Capture", true);
        setCaptureEnabled(false);
        capture.setOnClickListener(v -> takePhoto());
        slot(controls, capture);
        TextView importPhoto = Ui.button(this, theme, "Import", false);
        importPhoto.setOnClickListener(v -> importPhoto());
        slot(controls, importPhoto);
        if (!pages.isEmpty()) {
            TextView review = Ui.button(this, theme, "Review " + pageCount(), false);
            review.setOnClickListener(v -> showReview());
            fullAction(root, review);
        }
    }

    private void startCamera() {
        if (!resumed || busy || camera != null || preview == null || !preview.isAvailable()
                || !CAMERA_SCREEN.equals(screen)) return;
        if (!hasCameraPermission()) {
            cameraMessage.setText("Allow camera access, or import a photo.");
            cameraMessage.setOnClickListener(v -> requestCameraPermission());
            return;
        }
        try {
            Camera.CameraInfo info = new Camera.CameraInfo();
            camera = Camera.open(backCameraId(info));
            boolean canFlash = configureCamera(info);
            camera.setPreviewTexture(preview.getSurfaceTexture());
            camera.startPreview();
            cameraMessage.setText("");
            cameraMessage.setOnClickListener(null);
            cameraMessage.setClickable(false);
            flashButton.setVisibility(canFlash ? View.VISIBLE : View.GONE);
            flashButton.setText(flash ? "Flash on" : "Flash off");
            setCaptureEnabled(true);
            updatePreviewSize();
        } catch (RuntimeException | IOException error) {
            stopCamera();
            cameraMessage.setText("Camera unavailable. You can import a photo.");
        }
    }

    private static int backCameraId(Camera.CameraInfo info) throws IOException {
        int cameraCount = Camera.getNumberOfCameras();
        for (int i = 0; i < cameraCount; i++) {
            Camera.getCameraInfo(i, info);
            if (info.facing == Camera.CameraInfo.CAMERA_FACING_BACK) return i;
        }
        throw new IOException("No back camera");
    }

    private boolean configureCamera(Camera.CameraInfo info) {
        assert camera != null;
        assert info.facing == Camera.CameraInfo.CAMERA_FACING_BACK;
        int displayDegrees = displayRotationDegrees();
        camera.setDisplayOrientation(
                (info.orientation - displayDegrees + FULL_TURN_DEGREES) % FULL_TURN_DEGREES);
        Camera.Parameters parameters = camera.getParameters();
        List<String> focus = parameters.getSupportedFocusModes();
        if (focus != null && focus.contains(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE)) {
            parameters.setFocusMode(Camera.Parameters.FOCUS_MODE_CONTINUOUS_PICTURE);
        }
        parameters.setJpegQuality(CAPTURE_JPEG_QUALITY);
        parameters.setRotation((info.orientation + displayDegrees) % FULL_TURN_DEGREES);
        Camera.Size picture = selectPictureSize(parameters);
        parameters.setPictureSize(picture.width, picture.height);
        Camera.Size view = selectPreviewSize(parameters, picture);
        parameters.setPreviewSize(view.width, view.height);
        List<String> modes = parameters.getSupportedFlashModes();
        boolean canFlash = modes != null && modes.contains(Camera.Parameters.FLASH_MODE_TORCH)
                && modes.contains(Camera.Parameters.FLASH_MODE_OFF);
        if (canFlash) parameters.setFlashMode(flashMode(flash));
        camera.setParameters(parameters);
        return canFlash;
    }

    private int displayRotationDegrees() {
        switch (getWindowManager().getDefaultDisplay().getRotation()) {
            case Surface.ROTATION_90: return QUARTER_TURN_DEGREES;
            case Surface.ROTATION_180: return 2 * QUARTER_TURN_DEGREES;
            case Surface.ROTATION_270: return 3 * QUARTER_TURN_DEGREES;
            default: return 0;
        }
    }

    private static Camera.Size selectPictureSize(Camera.Parameters parameters) {
        Camera.Size selected = parameters.getPictureSize();
        Camera.Size smallest = selected;
        for (Camera.Size size : parameters.getSupportedPictureSizes()) {
            long pixels = imageAreaPixels(size);
            if (pixels < imageAreaPixels(smallest)) smallest = size;
            if (size.width <= PICTURE_MAX_WIDTH_PX && (selected.width > PICTURE_MAX_WIDTH_PX
                    || pixels > imageAreaPixels(selected))) {
                selected = size;
            }
        }
        assert imageAreaPixels(smallest) <= imageAreaPixels(selected);
        return selected.width <= PICTURE_MAX_WIDTH_PX ? selected : smallest;
    }

    private static Camera.Size selectPreviewSize(Camera.Parameters parameters, Camera.Size photo) {
        Camera.Size best = parameters.getPreviewSize();
        double bestScore = previewScore(best, photo);
        for (Camera.Size size : parameters.getSupportedPreviewSizes()) {
            if (size.width > PREVIEW_MAX_WIDTH_PX) continue;
            double score = previewScore(size, photo);
            if (score < bestScore) {
                best = size;
                bestScore = score;
            }
        }
        return best;
    }

    private static long imageAreaPixels(Camera.Size size) {
        assert size.width > 0 : size.width;
        assert size.height > 0 : size.height;
        return (long) size.width * size.height;
    }

    private static double previewScore(Camera.Size preview, Camera.Size photo) {
        assert preview.height > 0;
        assert photo.height > 0;
        double aspectError = (double) preview.width / preview.height
                - (double) photo.width / photo.height;
        return Math.abs(aspectError) * 10
                + Math.abs(PREVIEW_PREFERRED_WIDTH_PX - preview.width) / 4000.0;
    }

    private void updatePreviewSize() {
        if (camera == null || preview == null) return;
        int frameWidthPx = cameraFrame.getWidth();
        int frameHeightPx = cameraFrame.getHeight();
        if (frameWidthPx == 0 || frameHeightPx == 0) return;
        Camera.Size image = camera.getParameters().getPreviewSize();
        assert image.width > 0 && image.height > 0;
        float scale = Math.min((float) frameWidthPx / image.height,
                (float) frameHeightPx / image.width);
        FrameLayout.LayoutParams params = (FrameLayout.LayoutParams) preview.getLayoutParams();
        int widthPx = Math.round(image.height * scale);
        int heightPx = Math.round(image.width * scale);
        assert widthPx <= frameWidthPx && heightPx <= frameHeightPx;
        if (params.width == widthPx && params.height == heightPx) return;
        params.width = widthPx;
        params.height = heightPx;
        preview.setLayoutParams(params);
    }

    private void setFlash() {
        if (camera == null) return;
        try {
            Camera.Parameters params = camera.getParameters();
            params.setFlashMode(flashMode(!flash));
            camera.setParameters(params);
            flash = !flash;
            flashButton.setText(flash ? "Flash on" : "Flash off");
        } catch (RuntimeException error) {
            notifyUser("Flash couldn’t be changed.");
        }
    }

    private static String flashMode(boolean enabled) {
        return enabled ? Camera.Parameters.FLASH_MODE_TORCH : Camera.Parameters.FLASH_MODE_OFF;
    }

    private void stopCamera() {
        if (camera != null) {
            camera.release();
            camera = null;
        }
        if (capture != null) setCaptureEnabled(false);
    }

    private void setCaptureEnabled(boolean enabled) {
        capture.setEnabled(enabled);
        capture.setAlpha(enabled ? 1 : .55f);
    }

    private void takePhoto() {
        if (camera == null || busy) return;
        busy = true;
        capture.setEnabled(false);
        resetPhotoOptions();
        try {
            camera.takePicture(null, null, this::onPhotoCaptured);
        } catch (RuntimeException error) {
            busy = false;
            stopCamera();
            startCamera();
            notifyUser("Couldn’t take a photo. Try again.");
        }
    }

    private void onPhotoCaptured(byte[] jpeg, Camera source) {
        stopCamera();
        showLoading("Preparing photo…");
        FILES.execute(() -> {
            File photo = randomFile("photo");
            try (FileOutputStream output = new FileOutputStream(photo)) {
                if (jpeg == null || jpeg.length == 0) throw new IOException("Empty capture");
                output.write(jpeg);
            } catch (IOException error) {
                photo.delete();
                cropFailed();
                return;
            }
            runOnUiThread(() -> loadCrop(photo, null));
        });
    }

    private void resetPhotoOptions() {
        rotationDegrees = 0;
        filter = ScanImages.FILTER_COLOR;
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
        if (isDestroyed() || isFinishing()) {
            file.delete();
            return;
        }
        screen = CROP_SCREEN;
        original = file;
        busy = true;
        showLoading("Preparing photo…");
        int savedRotationDegrees = rotationDegrees;
        FILES.execute(() -> prepareCrop(file, savedPoints, savedRotationDegrees));
    }

    private void prepareCrop(File file, float[] savedPoints, int savedRotationDegrees) {
        Bitmap ready;
        float[] points;
        try {
            Bitmap loaded = ScanImages.decode(file, ScanImages.PAGE_MAX_SIDE_PX);
            ready = savedRotationDegrees == 0 ? loaded : rotated(loaded, savedRotationDegrees);
            if (ready != loaded) loaded.recycle();
            points = ScanImages.normalized(savedPoints) ? savedPoints : ScanImages.suggest(ready);
        } catch (IOException | RuntimeException error) {
            cropFailed();
            return;
        }
        runOnUiThread(() -> {
            if (isDestroyed() || isFinishing()) {
                ready.recycle();
                return;
            }
            bitmap = ready;
            busy = false;
            showCrop(points);
        });
    }

    private void showCrop(float[] points) {
        assert bitmap != null && !bitmap.isRecycled();
        assert ScanImages.normalized(points);
        screen = CROP_SCREEN;
        LinearLayout root = shell("Crop page", "Drag the corners to fit the paper.");
        crop = new CropView(this, bitmap, points);
        root.addView(crop, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout options = controls(root);
        TextView rotate = Ui.button(this, theme, "Rotate", false);
        rotate.setOnClickListener(v -> rotateCrop());
        slot(options, rotate);
        TextView reset = Ui.button(this, theme, "Full frame", false);
        reset.setOnClickListener(v -> crop.setPoints(ScanImages.fullFrame()));
        slot(options, reset);
        TextView chooseFilter = Ui.button(this, theme, FILTERS[filter], false);
        chooseFilter.setOnClickListener(v -> new AlertDialog.Builder(this).setTitle("Page filter")
                .setSingleChoiceItems(FILTERS, filter, (dialog, which) -> {
                    filter = which;
                    chooseFilter.setText(FILTERS[which]);
                    dialog.dismiss();
                }).setNegativeButton("Cancel", null).show());
        slot(options, chooseFilter);
        TextView keep = Ui.button(this, theme, "Keep page", true);
        keep.setOnClickListener(v -> keepPage());
        fullAction(root, keep);
        showScreen(root);
    }

    private void rotateCrop() {
        assert crop != null && CROP_SCREEN.equals(screen);
        float[] previous = crop.points();
        float[] next = new float[ScanImages.COORDINATE_COUNT];
        int corners = ScanImages.CORNER_COUNT;
        int stride = ScanImages.COORDINATES_PER_CORNER;
        for (int corner = 0; corner < corners; corner++) {
            int source = ((corner + corners - 1) % corners) * stride;
            next[corner * stride] = 1 - previous[source + 1];
            next[corner * stride + 1] = previous[source];
        }
        assert ScanImages.normalized(next);
        bitmap = rotated(bitmap, QUARTER_TURN_DEGREES);
        rotationDegrees = (rotationDegrees + QUARTER_TURN_DEGREES) % FULL_TURN_DEGREES;
        showCrop(next);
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
                writePage(source, points, selectedFilter, page);
                runOnUiThread(() -> {
                    if (isDestroyed() || isFinishing()) {
                        page.delete();
                        return;
                    }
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

    private static void writePage(Bitmap source, float[] points, int filter, File target)
            throws IOException {
        assert !source.isRecycled();
        assert ScanImages.normalized(points);
        Bitmap result = ScanImages.crop(source, points, filter);
        try (FileOutputStream output = new FileOutputStream(target)) {
            if (!result.compress(Bitmap.CompressFormat.JPEG, PAGE_JPEG_QUALITY, output)) {
                throw new IOException("Compression failed");
            }
        } finally {
            result.recycle();
        }
    }

    private void showReview() {
        stopCamera();
        screen = REVIEW_SCREEN;
        crop = null;
        bitmap = null;
        LinearLayout root = shell("Review scan", pageCount());
        ScrollView scroll = new ScrollView(this);
        LinearLayout list = Ui.column(this);
        list.setPadding(dp(16), 0, dp(16), dp(12));
        scroll.addView(list);
        root.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        for (int i = 0; i < pages.size(); i++) addPageRow(list, i);
        LinearLayout actions = controls(root);
        TextView more = Ui.button(this, theme, "Add page", false);
        more.setOnClickListener(v -> showCamera());
        slot(actions, more);
        TextView save = Ui.button(this, theme, "Save PDF", true);
        save.setEnabled(!pages.isEmpty() && pendingSave == null);
        save.setOnClickListener(v -> save());
        slot(actions, save);
        showScreen(root);
    }

    private void addPageRow(LinearLayout list, int index) {
        assert index >= 0 && index < pages.size();
        LinearLayout row = new LinearLayout(this);
        row.setPadding(dp(10), dp(9), dp(10), dp(9));
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setBackground(Ui.background(this, theme.panel, theme.line, 12));
        LinearLayout.LayoutParams rowSize = new LinearLayout.LayoutParams(-1, -2);
        rowSize.topMargin = dp(7);
        list.addView(row, rowSize);
        ImageView thumb = new ImageView(this);
        thumb.setScaleType(ImageView.ScaleType.FIT_CENTER);
        row.addView(thumb, new LinearLayout.LayoutParams(dp(59), dp(74)));
        File page = pages.get(index);
        FILES.execute(() -> loadThumbnail(page, thumb));
        TextView title = Ui.text(this, "Page " + (index + 1), 15, theme.text, true);
        title.setPadding(dp(8), 0, 0, 0);
        row.addView(title, new LinearLayout.LayoutParams(0, -2, 1));
        smallAction(row, "↑", "Move page up", index > 0, () -> reorder(index, index - 1));
        smallAction(row, "↓", "Move page down", index < pages.size() - 1,
                () -> reorder(index, index + 1));
        smallAction(row, "×", "Delete page", true, () -> confirmDelete(index));
    }

    private void loadThumbnail(File page, ImageView view) {
        try {
            Bitmap thumbnail = ScanImages.decode(page, THUMBNAIL_MAX_SIDE_PX);
            runOnUiThread(() -> {
                if (view.isAttachedToWindow()) {
                    view.setImageBitmap(thumbnail);
                } else {
                    thumbnail.recycle();
                }
            });
        } catch (IOException ignored) {
            // Thumbnails are optional, and the page may have been deleted before decoding.
        }
    }

    private void confirmDelete(int index) {
        new AlertDialog.Builder(this).setTitle("Delete page " + (index + 1) + "?")
                .setNegativeButton("Cancel", null).setPositiveButton("Delete", (dialog, which) -> {
                    pages.remove(index).delete();
                    if (pages.isEmpty()) {
                        showCamera();
                    } else {
                        showReview();
                    }
                }).show();
    }

    private void reorder(int from, int to) {
        assert from >= 0 && from < pages.size();
        assert to >= 0 && to < pages.size();
        Collections.swap(pages, from, to);
        showReview();
    }

    private void save() {
        if (pages.isEmpty() || busy || pendingSave != null) return;
        Analytics analytics = Analytics.get(this);
        analytics.record(Analytics.Event.tool_start, "scan");
        busy = true;
        showLoading("Creating PDF…");
        ArrayList<File> images = new ArrayList<>(pages);
        FILES.execute(() -> {
            File output = new File(session, UUID.randomUUID().toString() + ".pdf");
            try {
                ScanImages.pdf(images, output);
                analytics.record(Analytics.Event.tool_complete, "scan");
            } catch (IOException | RuntimeException error) {
                analytics.record(Analytics.Event.tool_fail, "scan");
                output.delete();
                runOnUiThread(() -> {
                    if (isDestroyed()) return;
                    busy = false;
                    showReview();
                    notifyUser("Couldn’t create the PDF.");
                });
                return;
            }
            runOnUiThread(() -> choosePdfTarget(output));
        });
    }

    private void choosePdfTarget(File output) {
        if (isDestroyed() || isFinishing()) {
            output.delete();
            return;
        }
        assert busy && pendingSave == null;
        assert output.isFile();
        busy = false;
        pendingSave = output;
        showReview();
        String stamp = new SimpleDateFormat("yyyy-MM-dd_HHmm", Locale.ROOT).format(new Date());
        try {
            OutputFiles.choose(this, SAVE, "Scan_" + stamp + ".pdf", "application/pdf");
        } catch (RuntimeException error) {
            pendingSave = null;
            output.delete();
            showReview();
            notifyUser("Android’s file picker is unavailable.");
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        Uri uri = result == RESULT_OK && data != null ? data.getData() : null;
        if (request == IMPORT && uri != null) {
            startImport(uri);
        } else if (request == SAVE && pendingSave != null) {
            File output = pendingSave;
            pendingSave = null;
            if (uri != null) OutputFiles.write(this, FILES, output, uri, () -> {});
            else output.delete();
            showReview();
        }
    }

    private void startImport(Uri uri) {
        stopCamera();
        busy = true;
        resetPhotoOptions();
        showLoading("Importing photo…");
        FILES.execute(() -> {
            File photo = randomFile("photo");
            try (InputStream input = getContentResolver().openInputStream(uri);
                    FileOutputStream output = new FileOutputStream(photo)) {
                if (input == null) throw new IOException("Missing input stream");
                copyImportedPhoto(input, output);
            } catch (IOException | RuntimeException error) {
                photo.delete();
                cropFailed();
                return;
            }
            runOnUiThread(() -> loadCrop(photo, null));
        });
    }

    private static void copyImportedPhoto(InputStream input, FileOutputStream output)
            throws IOException {
        byte[] buffer = new byte[ScanImages.COPY_BUFFER_BYTES];
        for (long remainingBytes = IMPORT_MAX_BYTES; remainingBytes > 0; ) {
            int chunkBytes = (int) Math.min(buffer.length, remainingBytes);
            int readBytes = input.read(buffer, 0, chunkBytes);
            if (readBytes == -1) return;
            if (readBytes == 0) throw new IOException("Image stream made no progress");
            assert readBytes > 0 && readBytes <= chunkBytes;
            output.write(buffer, 0, readBytes);
            remainingBytes -= readBytes;
            assert remainingBytes >= 0;
        }
        if (input.read() != -1) throw new IOException("Image too large");
    }

    @Override public void onRequestPermissionsResult(int request, String[] permissions,
            int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request == PERMISSION) startCamera();
    }

    @Override public void onBackPressed() {
        if (!handleScanBack()) super.onBackPressed();
    }

    private void backFromScan() {
        if (!handleScanBack()) finish();
    }

    private boolean handleScanBack() {
        if (busy) return true;
        if (CROP_SCREEN.equals(screen)) {
            if (original != null) original.delete();
            original = null;
            showCamera();
        } else if (!pages.isEmpty()) {
            new AlertDialog.Builder(this).setTitle("Discard this scan?")
                    .setMessage("Any pages you haven’t saved will be lost.")
                    .setNegativeButton("Keep scanning", null)
                    .setPositiveButton("Discard", (dialog, which) -> finish()).show();
        } else {
            return false;
        }
        return true;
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
        TextView status = Ui.text(this, label, 17, theme.text, true);
        status.setGravity(Gravity.CENTER);
        status.setBackgroundColor(theme.bg);
        showScreen(status);
    }

    private void showScreen(View content) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            content.setOnApplyWindowInsetsListener((view, insets) -> {
                Insets bars = insets.getInsets(WindowInsets.Type.systemBars());
                view.setPadding(bars.left, bars.top, bars.right, bars.bottom);
                return insets;
            });
        }
        setContentView(content);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) content.requestApplyInsets();
    }

    private LinearLayout shell(String title, String subtitle) {
        LinearLayout root = Ui.column(this);
        root.setBackgroundColor(theme.bg);
        LinearLayout heading = new LinearLayout(this);
        heading.setPadding(dp(13), dp(7), dp(12), dp(12));
        heading.setGravity(Gravity.CENTER_VERTICAL);
        TextView back = Ui.button(this, theme, "‹", false);
        back.setTextSize(24);
        back.setContentDescription("Back");
        back.setOnClickListener(v -> backFromScan());
        heading.addView(back, new LinearLayout.LayoutParams(dp(48), -2));
        LinearLayout labels = Ui.column(this);
        labels.setPadding(dp(12), 0, 0, 0);
        labels.addView(Ui.text(this, title, 20, theme.text, true));
        labels.addView(Ui.text(this, subtitle, 13, theme.muted, false));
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

    private void smallAction(LinearLayout row, String label, String hint, boolean enabled,
            Runnable action) {
        TextView button = Ui.button(this, theme, label, false);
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
        assert !source.isRecycled();
        assert degrees >= 0 && degrees < FULL_TURN_DEGREES && degrees % QUARTER_TURN_DEGREES == 0;
        int widthPx = source.getWidth();
        int heightPx = source.getHeight();
        Matrix matrix = new Matrix();
        matrix.postRotate(degrees);
        Bitmap result = Bitmap.createBitmap(source, 0, 0, widthPx, heightPx, matrix, true);
        boolean swapSides = degrees % (2 * QUARTER_TURN_DEGREES) != 0;
        assert result.getWidth() == (swapSides ? heightPx : widthPx);
        assert result.getHeight() == (swapSides ? widthPx : heightPx);
        return result;
    }

    private void requestCameraPermission() {
        requestPermissions(new String[]{Manifest.permission.CAMERA}, PERMISSION);
    }

    private boolean hasCameraPermission() {
        return checkSelfPermission(Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED;
    }

    private int dp(float value) {
        return Ui.dp(this, value);
    }

    private String pageCount() {
        return pages.size() + (pages.size() == 1 ? " page" : " pages");
    }

    private File randomFile(String type) {
        return new File(session, type + "-" + UUID.randomUUID() + ".jpg");
    }

    private void notifyUser(String text) {
        Toast.makeText(this, text, Toast.LENGTH_LONG).show();
    }

    private final class Guide extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        Guide() {
            super(ScanActivity.this);
        }

        @Override protected void onDraw(Canvas canvas) {
            int widthPx = Math.min(getWidth(), Math.round(getHeight() * .77f));
            int heightPx = Math.min(Math.round(widthPx * 1.25f), getHeight());
            float leftPx = (getWidth() - widthPx) / 2f + dp(18);
            float rightPx = getWidth() - leftPx;
            float topPx = (getHeight() - heightPx) / 2f + dp(20);
            float bottomPx = getHeight() - topPx;
            if (rightPx <= leftPx || bottomPx <= topPx) return;
            paint.setColor(Theme.CAMERA_ACCENT);
            paint.setStrokeWidth(dp(2));
            paint.setStrokeCap(Paint.Cap.ROUND);
            int edgePx = dp(23);
            drawCorner(canvas, leftPx, topPx, edgePx, edgePx);
            drawCorner(canvas, leftPx, bottomPx, edgePx, -edgePx);
            drawCorner(canvas, rightPx, topPx, -edgePx, edgePx);
            drawCorner(canvas, rightPx, bottomPx, -edgePx, -edgePx);
        }

        private void drawCorner(Canvas canvas, float xPx, float yPx, int dxPx, int dyPx) {
            canvas.drawLine(xPx, yPx, xPx + dxPx, yPx, paint);
            canvas.drawLine(xPx, yPx, xPx, yPx + dyPx, paint);
        }
    }
}
