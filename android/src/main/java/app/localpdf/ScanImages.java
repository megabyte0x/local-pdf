package app.localpdf;

import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ImageDecoder;
import android.graphics.Matrix;
import android.graphics.Paint;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.util.List;
import java.util.Locale;
import java.nio.charset.StandardCharsets;

final class ScanImages {
    static Bitmap decode(File file, int max) throws IOException {
        return ImageDecoder.decodeBitmap(ImageDecoder.createSource(file), (decoder, info, source) -> {
            int w = info.getSize().getWidth(), h = info.getSize().getHeight();
            float ratio = Math.min(1f, (float) max / Math.max(w, h));
            decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
            decoder.setTargetSize(Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio)));
        });
    }

    static float[] fullFrame() { return new float[]{0, 0, 1, 0, 1, 1, 0, 1}; }

    /** Finds a bright, interior document against a darker background at preview resolution. */
    static float[] suggest(Bitmap source) {
        int longSide = Math.max(source.getWidth(), source.getHeight());
        int w = Math.max(1, source.getWidth() * 200 / longSide);
        int h = Math.max(1, source.getHeight() * 200 / longSide);
        Bitmap sample = Bitmap.createScaledBitmap(source, w, h, true);
        int[] pixels = new int[w * h];
        sample.getPixels(pixels, 0, w, 0, 0, w, h);
        if (sample != source) sample.recycle();
        int[] histogram = new int[256];
        for (int i = 0; i < pixels.length; i++) {
            pixels[i] = luma(pixels[i]);
            histogram[pixels[i]]++;
        }
        int threshold = Math.max(95, otsu(histogram, pixels.length));
        int[] queue = new int[pixels.length];
        float[] best = null;
        int bestSize = 0;
        for (int i = 0; i < pixels.length; i++) {
            if (pixels[i] <= threshold) continue;
            int count = 1;
            queue[0] = i;
            pixels[i] = -1;
            int[] corner = {i, i, i, i};
            int border = 0;
            for (int j = 0; j < count; j++) {
                int p = queue[j], x = p % w, y = p / w;
                if (x <= 1 || x >= w - 2 || y <= 1 || y >= h - 2) border++;
                int sum = x + y, diff = x - y;
                if (sum < corner[0] % w + corner[0] / w) corner[0] = p;
                if (diff > corner[1] % w - corner[1] / w) corner[1] = p;
                if (sum > corner[2] % w + corner[2] / w) corner[2] = p;
                if (diff < corner[3] % w - corner[3] / w) corner[3] = p;
                if (x > 0) count = enqueue(pixels, queue, count, p - 1, threshold);
                if (x + 1 < w) count = enqueue(pixels, queue, count, p + 1, threshold);
                if (y > 0) count = enqueue(pixels, queue, count, p - w, threshold);
                if (y + 1 < h) count = enqueue(pixels, queue, count, p + w, threshold);
            }
            if (count <= bestSize || count < w * h * .14 || border > 10) continue;
            float[] candidate = new float[8];
            for (int c = 0; c < 4; c++) {
                candidate[c * 2] = (corner[c] % w + .5f) / w;
                candidate[c * 2 + 1] = (corner[c] / w + .5f) / h;
            }
            if (valid(candidate)) { best = candidate; bestSize = count; }
        }
        return best != null ? best : fullFrame();
    }

    private static int enqueue(int[] data, int[] queue, int size, int i, int threshold) {
        if (data[i] > threshold) {
            queue[size++] = i;
            data[i] = -1;
        }
        return size;
    }

    private static int otsu(int[] hist, int total) {
        long sum = 0, belowSum = 0;
        for (int i = 0; i < hist.length; i++) sum += (long) hist[i] * i;
        int below = 0, threshold = 0;
        double highest = -1;
        for (int i = 0; i < hist.length - 1; i++) {
            below += hist[i];
            belowSum += (long) hist[i] * i;
            if (below == 0 || below == total) continue;
            double d = (double) belowSum / below - (double) (sum - belowSum) / (total - below);
            double variance = (double) below * (total - below) * d * d;
            if (variance > highest) { highest = variance; threshold = i; }
        }
        return threshold;
    }

    static boolean valid(float[] points) {
        for (int i = 0; i < 4; i++) {
            int a = i * 2, b = (a + 2) % 8, c = (a + 4) % 8;
            float cross = (points[b] - points[a]) * (points[c + 1] - points[b + 1])
                    - (points[b + 1] - points[a + 1]) * (points[c] - points[b]);
            if (cross < .004f) return false;
        }
        return true;
    }

    static Bitmap crop(Bitmap image, float[] points, int mode) {
        float[] from = points.clone();
        for (int i = 0; i < from.length; i += 2) {
            from[i] *= image.getWidth();
            from[i + 1] *= image.getHeight();
        }
        int w = Math.max(16, Math.min(2200, (int) Math.max(distance(from, 0, 2), distance(from, 4, 6))));
        int h = Math.max(16, Math.min(2200, (int) Math.max(distance(from, 0, 6), distance(from, 2, 4))));
        Matrix transform = new Matrix();
        if (!transform.setPolyToPoly(from, 0, new float[]{0, 0, w, 0, w, h, 0, h}, 0, 4)) {
            throw new IllegalArgumentException("Could not crop");
        }
        Bitmap result = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(result);
        canvas.drawColor(Color.WHITE);
        canvas.drawBitmap(image, transform, new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG));
        if (mode != 0) {
            int[] row = new int[w];
            int threshold = 128;
            if (mode == 2) {
                int[] histogram = new int[256];
                for (int y = 0; y < h; y += 4) {
                    result.getPixels(row, 0, w, 0, y, w, 1);
                    for (int pixel : row) histogram[luma(pixel)]++;
                }
                threshold = Math.max(80, Math.min(190, otsu(histogram, ((h + 3) / 4) * w)));
            }
            for (int y = 0; y < h; y++) {
                result.getPixels(row, 0, w, 0, y, w, 1);
                for (int x = 0; x < w; x++) {
                    int value = luma(row[x]);
                    if (mode == 2) value = value > threshold ? 255 : 0;
                    row[x] = Color.rgb(value, value, value);
                }
                result.setPixels(row, 0, w, 0, y, w, 1);
            }
        }
        return result;
    }

    static void pdf(List<File> images, File target) throws IOException {
        // Embed the already-compressed JPEG for each page without decoding the entire batch.
        try (BufferedOutputStream output = new BufferedOutputStream(new FileOutputStream(target))) {
            long[] offsets = new long[3 + images.size() * 3];
            long position = write(output, "%PDF-1.4\n");
            offsets[1] = position;
            position += write(output, "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
            offsets[2] = position;
            StringBuilder kids = new StringBuilder();
            for (int i = 0; i < images.size(); i++) kids.append(3 + i * 3).append(" 0 R ");
            position += write(output, "2 0 obj\n<< /Type /Pages /Count " + images.size() + " /Kids [" + kids + "] >>\nendobj\n");
            byte[] buffer = new byte[65536];
            for (int i = 0; i < images.size(); i++) {
                int page = 3 + i * 3;
                File image = images.get(i);
                BitmapFactory.Options bounds = new BitmapFactory.Options();
                bounds.inJustDecodeBounds = true;
                BitmapFactory.decodeFile(image.getPath(), bounds);
                if (bounds.outWidth <= 0 || bounds.outHeight <= 0) throw new IOException("Invalid scan page");
                int longest = Math.max(bounds.outWidth, bounds.outHeight);
                int w = Math.max(1, bounds.outWidth * 842 / longest);
                int h = Math.max(1, bounds.outHeight * 842 / longest);
                offsets[page] = position;
                position += write(output, page + " 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 "
                        + w + " " + h + "] /Resources << /XObject << /Scan " + (page + 1)
                        + " 0 R >> >> /Contents " + (page + 2) + " 0 R >>\nendobj\n");
                offsets[page + 1] = position;
                position += write(output, (page + 1) + " 0 obj\n<< /Type /XObject /Subtype /Image /Width "
                        + bounds.outWidth + " /Height " + bounds.outHeight + " /ColorSpace /DeviceRGB "
                        + "/BitsPerComponent 8 /Filter /DCTDecode /Length " + image.length() + " >>\nstream\n");
                try (FileInputStream input = new FileInputStream(image)) {
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        output.write(buffer, 0, read);
                        position += read;
                    }
                }
                position += write(output, "\nendstream\nendobj\n");
                offsets[page + 2] = position;
                String drawing = "q\n" + w + " 0 0 " + h + " 0 0 cm\n/Scan Do\nQ\n";
                position += write(output, (page + 2) + " 0 obj\n<< /Length " + drawing.length()
                        + " >>\nstream\n" + drawing + "endstream\nendobj\n");
            }
            write(output, "xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
            for (int i = 1; i < offsets.length; i++) {
                write(output, String.format(Locale.ROOT, "%010d 00000 n \n", offsets[i]));
            }
            write(output, "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n"
                    + position + "\n%%EOF\n");
        }
    }

    private static int write(BufferedOutputStream output, String text) throws IOException {
        byte[] encoded = text.getBytes(StandardCharsets.US_ASCII);
        output.write(encoded);
        return encoded.length;
    }

    private static float distance(float[] a, int i, int j) {
        return (float) Math.hypot(a[i] - a[j], a[i + 1] - a[j + 1]);
    }

    private static int luma(int pixel) {
        return (54 * Color.red(pixel) + 183 * Color.green(pixel) + 19 * Color.blue(pixel)) >> 8;
    }

    private ScanImages() {}
}
