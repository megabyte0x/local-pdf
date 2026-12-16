package app.localpdf;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.view.Gravity;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;
import android.window.OnBackInvokedCallback;
import android.window.OnBackInvokedDispatcher;
import java.io.File;
import java.io.IOException;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import org.json.JSONException;
import org.json.JSONObject;

public class MainActivity extends Activity {
    static final int PICK_WEB = 10;
    private static final int SAVE_WEB = 11;
    private static final int SHARE = 12;
    private static final int OPEN_PDF = 13;
    private static final int PHOTO_PERMISSION = 20;
    private static final Executor FILES = Executors.newSingleThreadExecutor();
    private HomeView home;
    private PremiumAccess premium;
    private LocalWeb web;
    private OnBackInvokedCallback toolBack;
    private String toolPath;
    private volatile File pendingSave;
    private LocalSpeech speech;
    private LocalWeb permissionSender;
    private Runnable afterPhotoPermission;
    private Uri readerPdf;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        premium = new PremiumAccess(this);
        speech = new LocalSpeech(this, FILES);
        readerPdf = readerSource();
        home = new HomeView(this, this::open, this::about);
        if (state != null && state.getString("save") != null) {
            pendingSave = new File(getCacheDir(), state.getString("save"));
        }
        Tool tool = readerPdf != null ? Tool.find(Tool.PDF_IMAGES)
                : state == null ? null : Tool.find(state.getString("tool"));
        if (tool == null) showHome();
        else open(tool);
        Analytics analytics = Analytics.get(this);
        if (analytics.available() && !analytics.decided() && tool == null) {
            new AlertDialog.Builder(this).setTitle("Share anonymous analytics?")
                    .setMessage(Analytics.DISCLOSURE)
                    .setNegativeButton("Decline", (dialog, which) -> analytics.setEnabled(false))
                    .setPositiveButton("Allow", (dialog, which) -> {
                        analytics.setEnabled(true);
                        analytics.record(Analytics.Event.screen_view, "home");
                    })
                    .setOnCancelListener(dialog -> analytics.setEnabled(false))
                    .show();
        }
    }

    Uri readerSource() { return null; }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        state.putString("tool", toolPath);
        if (pendingSave != null) state.putString("save", pendingSave.getName());
    }

    private void open(Tool tool) {
        if (blockPremium(tool.path)) {
            if (web == null) showHome();
            return;
        }
        if (tool.path.equals("scan")) {
            startActivity(new Intent(this, ScanActivity.class));
            return;
        }
        if (tool.path.equals("open-pdf")) {
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.setType("application/pdf");
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            startActivityForResult(pick, OPEN_PDF);
            return;
        }
        if (tool.path.equals("from-device")) {
            Analytics.get(this).record(Analytics.Event.tool_start, tool.path);
            Intent pick = new Intent(Intent.ACTION_OPEN_DOCUMENT);
            pick.setType("application/pdf");
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
            startActivityForResult(pick, SHARE);
            return;
        }
        disposeWeb();
        toolPath = tool.path;
        LinearLayout frame = Ui.column(this);
        frame.setBackgroundColor(Ui.BG);
        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(12), dp(5), dp(14), dp(7));
        TextView back = Ui.button(this, readerPdf == null ? "‹  Tools" : "‹  Back", false);
        back.setOnClickListener(v -> leaveTool());
        header.addView(back);
        TextView label = Ui.text(this, tool.title, 16, Ui.TEXT, true);
        label.setPadding(dp(13), 0, 0, 0);
        header.addView(label, new LinearLayout.LayoutParams(0, -2, 1));
        frame.addView(header, new LinearLayout.LayoutParams(-1, -2));
        boolean convertImages = Tool.PDF_IMAGES.equals(toolPath);
        Uri url = Uri.parse(LocalWeb.ORIGIN + "/" + tool.url());
        if (convertImages) {
            FILES.execute(() -> ImageExports.expire(getApplicationContext()));
            if (readerPdf != null) {
                url = url.buildUpon().appendQueryParameter("reader", "1").build();
            }
        }
        web = new LocalWeb(this, convertImages, readerPdf);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            toolBack = this::leaveTool;
            getOnBackInvokedDispatcher().registerOnBackInvokedCallback(
                    OnBackInvokedDispatcher.PRIORITY_DEFAULT, toolBack);
        }
        frame.addView(web, new LinearLayout.LayoutParams(-1, 0, 1));
        setContentView(frame);
        web.loadUrl(url.toString());
    }

    boolean blockPremium(String path) {
        if (!premium.locked(path)) return false;
        new AlertDialog.Builder(this).setTitle("Premium tool locked")
                .setMessage("Your 7-day trial has ended. Purchases are not available in this "
                        + "Android build. You can still open, share, and use free PDF tools.")
                .setPositiveButton("Done", null).show();
        return true;
    }

    private void leaveTool() {
        if (readerPdf == null) showHome();
        else finish();
    }

    void showHome() {
        disposeWeb();
        toolPath = null;
        if (home.getParent() instanceof ViewGroup) ((ViewGroup) home.getParent()).removeView(home);
        setContentView(home);
        Analytics.get(this).record(Analytics.Event.screen_view, "home");
    }

    private void disposeWeb() {
        if (web == null) return;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            getOnBackInvokedDispatcher().unregisterOnBackInvokedCallback(toolBack);
            toolBack = null;
        }
        LocalWeb old = web;
        web = null;
        speech.stop();
        if (old.getParent() instanceof ViewGroup) ((ViewGroup) old.getParent()).removeView(old);
        old.close();
    }

    @Override public void onBackPressed() {
        if (web != null) leaveTool();
        else super.onBackPressed();
    }

    @Override protected void onDestroy() {
        disposeWeb();
        speech.close();
        if (isFinishing() && pendingSave != null) pendingSave.delete();
        super.onDestroy();
    }

    boolean savePending() { return pendingSave != null; }

    void imageAction(LocalWeb sender, ImageExports store, List<ImageExports.Image> images,
            boolean gallery) {
        if (sender != web || isFinishing()) return;
        if (!gallery) {
            try {
                startActivity(store.share(images));
                store.retain(images);
                imageStatus(sender, "done", 0, 0);
            } catch (RuntimeException error) {
                imageStatus(sender, "unavailable", 0, 0);
            }
            return;
        }
        Runnable save = () -> saveImages(sender, store, images);
        if (Build.VERSION.SDK_INT == 28
                && checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE)
                        != PackageManager.PERMISSION_GRANTED) {
            permissionSender = sender;
            afterPhotoPermission = save;
            requestPermissions(new String[]{Manifest.permission.WRITE_EXTERNAL_STORAGE},
                    PHOTO_PERMISSION);
        } else save.run();
    }

    @Override
    public void onRequestPermissionsResult(int request, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(request, permissions, results);
        if (request != PHOTO_PERMISSION) return;
        Runnable save = afterPhotoPermission;
        LocalWeb sender = permissionSender;
        afterPhotoPermission = null;
        permissionSender = null;
        if (save == null || sender != web || isFinishing()) return;
        if (results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED) save.run();
        else imageStatus(sender, "permission", 0, 0);
    }

    private void saveImages(LocalWeb sender, ImageExports store, List<ImageExports.Image> images) {
        store.retainForSave(images);
        FILES.execute(() -> {
            int saved = 0;
            try {
                for (ImageExports.Image image : images) {
                    try {
                        store.save(image);
                        saved++;
                    } catch (IOException | JSONException | RuntimeException ignored) {}
                }
            } finally {
                store.releaseAfterSave(images);
            }
            int count = saved;
            runOnUiThread(() -> imageStatus(sender, "done", count, images.size() - count));
        });
    }

    private void imageStatus(LocalWeb sender, String status, int saved, int failed) {
        if (sender == web && !isFinishing()) sender.evaluateJavascript(
                "window.onImageAction?.(" + JSONObject.quote(status) + "," + saved
                        + "," + failed + ")", null);
    }

    void voice(LocalWeb sender, String text, String language, boolean export) {
        if (sender != web || isFinishing()) return;
        speech.request(sender, text, language, export, message -> {
            if (sender == web) sender.evaluateJavascript(
                    "window.onLocalSpeechStatus?.("
                            + org.json.JSONObject.quote(message) + ")", null);
        });
    }

    void stopVoice(LocalWeb sender) {
        if (sender == web) speech.stop();
    }

    void saveWeb(LocalWeb sender, File source, String name, String mime) {
        if (isFinishing() || sender != web || pendingSave != null) {
            source.delete();
            return;
        }
        pendingSave = source;
        try {
            OutputFiles.choose(this, SAVE_WEB, name, mime);
        } catch (RuntimeException error) {
            pendingSave = null;
            source.delete();
            Toast.makeText(this, "Android’s file picker is unavailable.", Toast.LENGTH_LONG).show();
        }
    }

    @Override protected void onActivityResult(int request, int result, Intent data) {
        super.onActivityResult(request, result, data);
        if (request == PICK_WEB && web != null) web.finishPicker(result, data);
        if (request == OPEN_PDF && result == RESULT_OK && data != null && data.getData() != null) {
            Intent read = new Intent(Intent.ACTION_VIEW).setClass(this, PdfReaderActivity.class)
                    .setDataAndType(data.getData(), "application/pdf")
                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivity(read);
        }
        if (request == SAVE_WEB) {
            File file = pendingSave;
            pendingSave = null;
            if (file == null) return;
            if (result == RESULT_OK && data != null && data.getData() != null) {
                OutputFiles.write(this, FILES, file, data.getData(), () -> {});
            } else file.delete();
        }
        if (request == SHARE && result == RESULT_OK && data != null && data.getData() != null) {
            Uri uri = data.getData();
            Intent share = new Intent(Intent.ACTION_SEND);
            share.setType("application/pdf");
            share.putExtra(Intent.EXTRA_STREAM, uri);
            share.setClipData(android.content.ClipData.newRawUri("PDF", uri));
            share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            try {
                startActivity(Intent.createChooser(share, "Share PDF"));
                Analytics.get(this).record(Analytics.Event.tool_complete, "from-device");
            } catch (android.content.ActivityNotFoundException error) {
                Analytics.get(this).record(Analytics.Event.tool_fail, "from-device");
                Toast.makeText(this, "Couldn’t share the PDF.", Toast.LENGTH_LONG).show();
            }
        }
    }

    private void about() {
        AlertDialog.Builder dialog = new AlertDialog.Builder(this).setTitle("About Local PDF")
                .setMessage("PDF tools and camera scanning run on this device. "
                        + "Files are saved to the location you select.\n\n"
                        + "PDF tools are built on BentoPDF 2.8.12 (AGPL-3.0). "
                        + "OCR is powered by Tesseract. "
                        + "License and corresponding source are included with the distribution.")
                .setPositiveButton("Done", null);
        if (Analytics.get(this).available()) {
            dialog.setNeutralButton("Settings", (ignored, which) -> showSettings());
        }
        dialog.show();
    }

    private void showSettings() {
        Analytics analytics = Analytics.get(this);
        new AlertDialog.Builder(this).setTitle("Settings")
                .setMultiChoiceItems(new String[]{"Share anonymous analytics"},
                        new boolean[]{analytics.enabled()},
                        (dialog, which, checked) -> analytics.setEnabled(checked))
                .setPositiveButton("Done", null).show();
    }

    void recordWebAnalytics(LocalWeb sender, Analytics.Event event) {
        if (sender == web && !isFinishing()) Analytics.get(this).record(event, toolPath);
    }

    private int dp(float value) { return Ui.dp(this, value); }
}
