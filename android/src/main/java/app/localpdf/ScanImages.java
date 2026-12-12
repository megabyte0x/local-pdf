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
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Locale;

final class ScanImages {
    static final int CORNER_COUNT = 4;
    static final int COORDINATES_PER_CORNER = 2;
    static final int COORDINATE_COUNT = CORNER_COUNT * COORDINATES_PER_CORNER;
    static final int PAGE_MAX_SIDE_PX = 2200;
    static final int FILTER_COLOR = 0;
    static final int FILTER_BINARY = 2;
    static final int COPY_BUFFER_BYTES = 64 * 1024;
    private static final int PAGE_MIN_SIDE_PX = 16;
    private static final int DETECTION_MAX_SIDE_PX = 200;
    private static final int DETECTION_MIN_LUMA = 95;
    private static final double DETECTION_MIN_AREA_FRACTION = .14;
    private static final int DETECTION_MAX_BORDER_PIXELS = 10;
    private static final int LUMA_LEVELS = 256;
    private static final int FILTER_SAMPLE_STEP_ROWS = 4;
    private static final int PDF_LONG_SIDE_PT = 842;
    private static final int PDF_FIRST_PAGE_OBJECT = 3;
    private static final int PDF_OBJECTS_PER_PAGE = 3;
    private static final long PDF_MAX_XREF_OFFSET_BYTES = 9_999_999_999L;

    static Bitmap decode(File file, int maxSidePx) throws IOException {
        assert file != null;
        assert maxSidePx > 0 : maxSidePx;
        Bitmap image = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file),
                (decoder, info, source) -> {
                    int widthPx = info.getSize().getWidth();
                    int heightPx = info.getSize().getHeight();
                    float ratio = Math.min(1f, (float) maxSidePx / Math.max(widthPx, heightPx));
                    decoder.setAllocator(ImageDecoder.ALLOCATOR_SOFTWARE);
                    decoder.setTargetSize(Math.max(1, Math.round(widthPx * ratio)),
                            Math.max(1, Math.round(heightPx * ratio)));
                });
        assert image.getWidth() <= maxSidePx && image.getHeight() <= maxSidePx;
        return image;
    }

    static float[] fullFrame() {
        return new float[]{0, 0, 1, 0, 1, 1, 0, 1};
    }

    /** Finds a bright, interior document against a darker background at preview resolution. */
    static float[] suggest(Bitmap source) {
        assert !source.isRecycled();
        int longSidePx = Math.max(source.getWidth(), source.getHeight());
        int widthPx = scaledSide(source.getWidth(), longSidePx, DETECTION_MAX_SIDE_PX);
        int heightPx = scaledSide(source.getHeight(), longSidePx, DETECTION_MAX_SIDE_PX);
        Bitmap sample = Bitmap.createScaledBitmap(source, widthPx, heightPx, true);
        int[] pixels = new int[widthPx * heightPx];
        sample.getPixels(pixels, 0, widthPx, 0, 0, widthPx, heightPx);
        if (sample != source) sample.recycle();
        int[] histogram = new int[LUMA_LEVELS];
        for (int i = 0; i < pixels.length; i++) {
            pixels[i] = luma(pixels[i]);
            histogram[pixels[i]]++;
        }
        int threshold = Math.max(DETECTION_MIN_LUMA, otsu(histogram, pixels.length));
        float[] points = detectDocument(pixels, widthPx, heightPx, threshold);
        assert valid(points);
        return points;
    }

    private static float[] detectDocument(int[] pixels, int widthPx, int heightPx, int threshold) {
        assert widthPx > 0 && widthPx <= DETECTION_MAX_SIDE_PX;
        assert heightPx > 0 && heightPx <= DETECTION_MAX_SIDE_PX;
        assert pixels.length == widthPx * heightPx;
        int[] queue = new int[pixels.length];
        int[] corners = new int[CORNER_COUNT];
        float[] best = null;
        int bestSize = 0;
        for (int i = 0; i < pixels.length; i++) {
            if (pixels[i] <= threshold) continue;
            int count = floodFill(pixels, queue, widthPx, heightPx, i, threshold, corners);
            if (count <= bestSize || count < pixels.length * DETECTION_MIN_AREA_FRACTION) {
                continue;
            }
            float[] candidate = new float[COORDINATE_COUNT];
            for (int c = 0; c < CORNER_COUNT; c++) {
                int coordinate = c * COORDINATES_PER_CORNER;
                candidate[coordinate] = (corners[c] % widthPx + .5f) / widthPx;
                candidate[coordinate + 1] = (corners[c] / widthPx + .5f) / heightPx;
            }
            if (valid(candidate)) {
                best = candidate;
                bestSize = count;
            }
        }
        return best != null ? best : fullFrame();
    }

    private static int floodFill(int[] pixels, int[] queue, int widthPx, int heightPx,
            int start, int threshold, int[] corners) {
        assert pixels.length == queue.length;
        assert corners.length == CORNER_COUNT;
        int count = enqueue(pixels, queue, 0, start, threshold);
        for (int i = 0; i < CORNER_COUNT; i++) corners[i] = start;
        int border = 0;
        for (int j = 0; j < count; j++) {
            int p = queue[j];
            int x = p % widthPx;
            int y = p / widthPx;
            if (x <= 1 || x >= widthPx - 2 || y <= 1 || y >= heightPx - 2) border++;
            int sum = x + y;
            int diff = x - y;
            if (sum < corners[0] % widthPx + corners[0] / widthPx) corners[0] = p;
            if (diff > corners[1] % widthPx - corners[1] / widthPx) corners[1] = p;
            if (sum > corners[2] % widthPx + corners[2] / widthPx) corners[2] = p;
            if (diff < corners[3] % widthPx - corners[3] / widthPx) corners[3] = p;
            if (x > 0) count = enqueue(pixels, queue, count, p - 1, threshold);
            if (x + 1 < widthPx) count = enqueue(pixels, queue, count, p + 1, threshold);
            if (y > 0) count = enqueue(pixels, queue, count, p - widthPx, threshold);
            if (y + 1 < heightPx) count = enqueue(pixels, queue, count, p + widthPx, threshold);
        }
        assert count > 0 && count <= pixels.length;
        return border <= DETECTION_MAX_BORDER_PIXELS ? count : 0;
    }

    private static int enqueue(int[] data, int[] queue, int size, int i, int threshold) {
        assert i >= 0 && i < data.length : i;
        if (data[i] > threshold) {
            assert size < queue.length : size;
            queue[size++] = i;
            data[i] = -1;
        }
        return size;
    }

    private static int otsu(int[] hist, int total) {
        assert hist.length == LUMA_LEVELS;
        assert total > 0;
        long sum = 0;
        long belowSum = 0;
        for (int i = 0; i < LUMA_LEVELS; i++) sum += (long) hist[i] * i;
        int below = 0;
        int threshold = 0;
        double highest = -1;
        for (int i = 0; i < hist.length - 1; i++) {
            below += hist[i];
            belowSum += (long) hist[i] * i;
            if (below == 0 || below == total) continue;
            double d = (double) belowSum / below - (double) (sum - belowSum) / (total - below);
            double variance = (double) below * (total - below) * d * d;
            if (variance > highest) {
                highest = variance;
                threshold = i;
            }
        }
        assert threshold >= 0 && threshold < LUMA_LEVELS - 1;
        return threshold;
    }

    static boolean valid(float[] points) {
        if (!normalized(points)) return false;
        for (int a = 0; a < COORDINATE_COUNT; a += COORDINATES_PER_CORNER) {
            int b = (a + COORDINATES_PER_CORNER) % COORDINATE_COUNT;
            int c = (b + COORDINATES_PER_CORNER) % COORDINATE_COUNT;
            float cross = (points[b] - points[a]) * (points[c + 1] - points[b + 1])
                    - (points[b + 1] - points[a + 1]) * (points[c] - points[b]);
            if (cross < .004f) return false;
        }
        return true;
    }

    static boolean normalized(float[] points) {
        if (points == null || points.length != COORDINATE_COUNT) return false;
        for (float point : points) {
            if (!(point >= 0f && point <= 1f)) return false;
        }
        return true;
    }

    static Bitmap crop(Bitmap image, float[] points, int mode) {
        assert !image.isRecycled();
        assert normalized(points);
        assert mode >= FILTER_COLOR && mode <= FILTER_BINARY : mode;
        float[] from = points.clone();
        for (int i = 0; i < COORDINATE_COUNT; i += COORDINATES_PER_CORNER) {
            from[i] *= image.getWidth();
            from[i + 1] *= image.getHeight();
        }
        int widthPx = pageSidePx(Math.max(distance(from, 0, 2), distance(from, 4, 6)));
        int heightPx = pageSidePx(Math.max(distance(from, 0, 6), distance(from, 2, 4)));
        Matrix transform = new Matrix();
        float[] to = {0, 0, widthPx, 0, widthPx, heightPx, 0, heightPx};
        if (!transform.setPolyToPoly(from, 0, to, 0, CORNER_COUNT)) {
            throw new IllegalArgumentException("Could not crop");
        }
        Bitmap result = Bitmap.createBitmap(widthPx, heightPx, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(result);
        canvas.drawColor(Color.WHITE);
        Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG | Paint.FILTER_BITMAP_FLAG);
        canvas.drawBitmap(image, transform, paint);
        if (mode != FILTER_COLOR) applyFilter(result, mode == FILTER_BINARY);
        return result;
    }

    private static void applyFilter(Bitmap image, boolean binary) {
        int widthPx = image.getWidth();
        int heightPx = image.getHeight();
        assert widthPx >= PAGE_MIN_SIDE_PX && widthPx <= PAGE_MAX_SIDE_PX;
        assert heightPx >= PAGE_MIN_SIDE_PX && heightPx <= PAGE_MAX_SIDE_PX;
        int[] row = new int[widthPx];
        int threshold = binary ? binaryThreshold(image, row) : 0;
        for (int y = 0; y < heightPx; y++) {
            image.getPixels(row, 0, widthPx, 0, y, widthPx, 1);
            for (int x = 0; x < widthPx; x++) {
                int value = luma(row[x]);
                if (binary) value = value > threshold ? LUMA_LEVELS - 1 : 0;
                row[x] = Color.rgb(value, value, value);
            }
            image.setPixels(row, 0, widthPx, 0, y, widthPx, 1);
        }
    }

    private static int binaryThreshold(Bitmap image, int[] row) {
        int widthPx = image.getWidth();
        int heightPx = image.getHeight();
        assert row.length == widthPx;
        int[] histogram = new int[LUMA_LEVELS];
        int sampledPixels = 0;
        for (int y = 0; y < heightPx; y += FILTER_SAMPLE_STEP_ROWS) {
            image.getPixels(row, 0, widthPx, 0, y, widthPx, 1);
            for (int pixel : row) histogram[luma(pixel)]++;
            sampledPixels += widthPx;
        }
        assert sampledPixels > 0 && sampledPixels <= widthPx * heightPx;
        return Math.max(80, Math.min(190, otsu(histogram, sampledPixels)));
    }

    static void pdf(List<File> images, File target) throws IOException {
        assert target != null;
        int pageCount = images.size();
        if (pageCount > (Integer.MAX_VALUE - PDF_FIRST_PAGE_OBJECT) / PDF_OBJECTS_PER_PAGE) {
            throw new IOException("Too many scan pages");
        }
        long[] offsets = new long[PDF_FIRST_PAGE_OBJECT + pageCount * PDF_OBJECTS_PER_PAGE];
        // Embed the already-compressed JPEG for each page without decoding the entire batch.
        try (BufferedOutputStream output = new BufferedOutputStream(new FileOutputStream(target))) {
            long positionBytes = writePdfHeader(output, offsets, pageCount);
            byte[] buffer = new byte[COPY_BUFFER_BYTES];
            for (int i = 0; i < pageCount; i++) {
                int page = PDF_FIRST_PAGE_OBJECT + i * PDF_OBJECTS_PER_PAGE;
                positionBytes = writePdfPage(output, images.get(i), buffer, offsets, page,
                        positionBytes);
            }
            writePdfTrailer(output, offsets, positionBytes);
        }
    }

    private static long writePdfHeader(BufferedOutputStream output, long[] offsets, int pageCount)
            throws IOException {
        assert pageCount >= 0;
        assert offsets.length == PDF_FIRST_PAGE_OBJECT + pageCount * PDF_OBJECTS_PER_PAGE;
        long positionBytes = write(output, "%PDF-1.4\n");
        offsets[1] = positionBytes;
        positionBytes += write(output, "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n");
        offsets[2] = positionBytes;
        positionBytes += write(output, "2 0 obj\n<< /Type /Pages /Count " + pageCount + " /Kids [");
        for (int index = 0; index < pageCount; index++) {
            int page = PDF_FIRST_PAGE_OBJECT + index * PDF_OBJECTS_PER_PAGE;
            positionBytes += write(output, page + " 0 R ");
        }
        return positionBytes + write(output, "] >>\nendobj\n");
    }

    private static long writePdfPage(BufferedOutputStream output, File image, byte[] buffer,
            long[] offsets, int page, long positionBytes) throws IOException {
        assert page >= PDF_FIRST_PAGE_OBJECT && page + 2 < offsets.length;
        assert positionBytes > offsets[page - 1];
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeFile(image.getPath(), bounds);
        if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
            throw new IOException("Invalid scan page");
        }
        int longestPx = Math.max(bounds.outWidth, bounds.outHeight);
        int widthPt = scaledSide(bounds.outWidth, longestPx, PDF_LONG_SIDE_PT);
        int heightPt = scaledSide(bounds.outHeight, longestPx, PDF_LONG_SIDE_PT);
        offsets[page] = positionBytes;
        positionBytes += write(output,
                page + " 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 " + widthPt + " "
                + heightPt + "] /Resources << /XObject << /Scan " + (page + 1)
                + " 0 R >> >> /Contents " + (page + 2) + " 0 R >>\nendobj\n");
        offsets[page + 1] = positionBytes;
        long lengthBytes = image.length();
        positionBytes += write(output,
                (page + 1) + " 0 obj\n<< /Type /XObject /Subtype /Image /Width " + bounds.outWidth
                + " /Height " + bounds.outHeight + " /ColorSpace /DeviceRGB "
                + "/BitsPerComponent 8 /Filter /DCTDecode /Length " + lengthBytes
                + " >>\nstream\n");
        if (lengthBytes <= 0 || lengthBytes > PDF_MAX_XREF_OFFSET_BYTES - positionBytes) {
            throw new IOException("Invalid scan page length or PDF too large");
        }
        copyPage(output, image, buffer, lengthBytes);
        positionBytes += lengthBytes;
        positionBytes += write(output, "\nendstream\nendobj\n");
        offsets[page + 2] = positionBytes;
        String drawing = "q\n" + widthPt + " 0 0 " + heightPt + " 0 0 cm\n/Scan Do\nQ\n";
        positionBytes += write(output, (page + 2) + " 0 obj\n<< /Length " + drawing.length()
                + " >>\nstream\n" + drawing + "endstream\nendobj\n");
        if (positionBytes > PDF_MAX_XREF_OFFSET_BYTES) throw new IOException("PDF too large");
        return positionBytes;
    }

    private static void copyPage(BufferedOutputStream output, File image, byte[] buffer,
            long lengthBytes) throws IOException {
        assert buffer.length == COPY_BUFFER_BYTES;
        assert lengthBytes > 0 && lengthBytes <= PDF_MAX_XREF_OFFSET_BYTES;
        try (FileInputStream input = new FileInputStream(image)) {
            for (long remainingBytes = lengthBytes; remainingBytes > 0; ) {
                int chunkBytes = (int) Math.min(buffer.length, remainingBytes);
                int readBytes = input.read(buffer, 0, chunkBytes);
                if (readBytes <= 0) throw new IOException("Truncated scan page");
                output.write(buffer, 0, readBytes);
                remainingBytes -= readBytes;
            }
            if (input.read() != -1) throw new IOException("Scan page grew while reading");
        }
    }

    private static void writePdfTrailer(BufferedOutputStream output, long[] offsets,
            long positionBytes) throws IOException {
        assert positionBytes <= PDF_MAX_XREF_OFFSET_BYTES;
        assert offsets[0] == 0;
        write(output, "xref\n0 " + offsets.length + "\n0000000000 65535 f \n");
        for (int i = 1; i < offsets.length; i++) {
            assert offsets[i] > offsets[i - 1] && offsets[i] < positionBytes;
            write(output, String.format(Locale.ROOT, "%010d 00000 n \n", offsets[i]));
        }
        write(output, "trailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n"
                + positionBytes + "\n%%EOF\n");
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

    private static int scaledSide(int side, int longSide, int targetSide) {
        assert side > 0 && side <= longSide;
        assert targetSide > 0;
        return Math.max(1, (int) ((long) side * targetSide / longSide));
    }

    private static int pageSidePx(float distancePx) {
        return Math.max(PAGE_MIN_SIDE_PX, Math.min(PAGE_MAX_SIDE_PX, (int) distancePx));
    }

    private ScanImages() {}
}
