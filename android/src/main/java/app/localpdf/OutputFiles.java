package app.localpdf;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.widget.Toast;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.util.concurrent.Executor;

final class OutputFiles {
    static void choose(Activity activity, int request, String filename, String mime) {
        Intent intent = new Intent(Intent.ACTION_CREATE_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.putExtra(Intent.EXTRA_LOCAL_ONLY, true);
        intent.setType(mime);
        intent.putExtra(Intent.EXTRA_TITLE, filename);
        activity.startActivityForResult(intent, request);
    }

    static void write(Activity activity, Executor executor, File file, Uri uri, Runnable finished) {
        executor.execute(() -> {
            String message = "Saved to the selected folder";
            try (FileInputStream input = new FileInputStream(file);
                 OutputStream output = activity.getContentResolver().openOutputStream(uri, "wt")) {
                if (output == null) throw new IOException("No output stream");
                byte[] buffer = new byte[65536];
                int count;
                while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
            } catch (IOException | RuntimeException error) {
                message = "Couldn’t save the file. Try a different folder.";
            } finally {
                file.delete();
            }
            String result = message;
            activity.runOnUiThread(() -> {
                Toast.makeText(activity, result, Toast.LENGTH_LONG).show();
                finished.run();
            });
        });
    }

    private OutputFiles() {}
}
