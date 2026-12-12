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
    private static final int COPY_BUFFER_BYTES = 64 * 1024;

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
                copyFile(input, output);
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

    private static void copyFile(FileInputStream input, OutputStream output) throws IOException {
        long sizeBytes = input.getChannel().size();
        assert input.getChannel().position() == 0;
        byte[] buffer = new byte[COPY_BUFFER_BYTES];
        long remainingBytes = sizeBytes;
        while (remainingBytes > 0) {
            int count = input.read(buffer, 0, (int) Math.min(buffer.length, remainingBytes));
            if (count <= 0) throw new IOException("Source file ended before its recorded size");
            output.write(buffer, 0, count);
            remainingBytes -= count;
        }
        if (input.read() != -1) throw new IOException("Source file grew while copying");
        assert input.getChannel().position() == sizeBytes;
    }

    private OutputFiles() {}
}
