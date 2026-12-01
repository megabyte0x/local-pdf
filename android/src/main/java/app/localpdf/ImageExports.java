package app.localpdf;

import android.content.ClipData;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.webkit.WebResourceResponse;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

final class ImageExports {
    private static final String IMAGE_PATH = "/android-images/";
    private static final long CACHE_LIMIT = 512L * 1024 * 1024;
    private static final long CACHE_TTL = 24L * 60 * 60 * 1000;
    private final ContentResolver resolver;
    private final SharedPreferences saved;
    private final File directory;
    private final Map<String, Image> staged = new HashMap<>();
    private long bytes;
    private boolean closed;

    static final class Image {
        final String id;
        final String name;
        final String mime;
        final Uri media;
        final long date;
        boolean retained;
        int saves;

        Image(String id, String name, String mime, Uri media, long date) {
            this.id = id;
            this.name = name;
            this.mime = mime;
            this.media = media;
            this.date = date;
        }
    }

    ImageExports(Context context) {
        resolver = context.getContentResolver();
        saved = context.getSharedPreferences("converted_images", Context.MODE_PRIVATE);
        directory = ImageShareProvider.directory(context);
    }

    static void expire(Context context, File activeExport) {
        expireFiles(ImageShareProvider.directory(context), context.getCacheDir(), activeExport,
                System.currentTimeMillis());
    }

    static void expireFiles(File imageDirectory, File cacheDirectory, File activeExport, long now) {
        long cutoff = now - CACHE_TTL;
        File[] files = listFiles(imageDirectory);
        if (files != null) {
            for (File file : files) {
                if (ImageShareProvider.validId(file.getName()) && file.lastModified() < cutoff) file.delete();
            }
        }

        String activePath = activeExport == null ? null : activeExport.getAbsolutePath();
        File[] exports = listFiles(cacheDirectory);
        if (exports == null) return;
        for (File file : exports) {
            long modified = file.lastModified();
            if (file.isFile() && file.getName().startsWith("web-export-") && file.getName().endsWith(".tmp")
                    && modified > 0 && modified < cutoff && !file.getAbsolutePath().equals(activePath)) {
                file.delete();
            }
        }
    }

    private static File[] listFiles(File directory) {
        if (directory == null) return null;
        try { return directory.listFiles(); }
        catch (SecurityException ignored) { return null; }
    }

    synchronized String stage(File file, String name, String mime) {
        long length = file.length();
        if (closed || length == 0 || bytes + length > CACHE_LIMIT || !isImageMime(mime)) return null;
        String id = UUID.randomUUID().toString();
        if (!directory.isDirectory() && !directory.mkdirs() && !directory.isDirectory()) return null;
        if (!file.renameTo(new File(directory, id))) return null;
        staged.put(id, new Image(id, name, mime, null, System.currentTimeMillis()));
        bytes += length;
        return id;
    }

    synchronized void clear() {
        for (Image image : staged.values()) deleteUnused(image);
        staged.clear();
        bytes = 0;
    }

    synchronized void close() {
        closed = true;
        clear();
    }

    synchronized void retain(List<Image> images) {
        for (Image image : images) {
            if (image.media == null) {
                image.retained = true;
                new File(directory, image.id).setLastModified(System.currentTimeMillis());
            }
        }
    }

    synchronized void retainForSave(List<Image> images) {
        for (Image image : images) image.saves++;
    }

    synchronized void releaseAfterSave(List<Image> images) {
        for (Image image : images) {
            image.saves--;
            if (!staged.containsKey(image.id)) deleteUnused(image);
        }
    }

    private void deleteUnused(Image image) {
        if (image.media == null && !image.retained && image.saves == 0) new File(directory, image.id).delete();
    }

    List<Image> select(String keys, boolean fromGallery) {
        List<Image> selected = new ArrayList<>();
        try {
            JSONArray ids = new JSONArray(keys);
            for (int i = 0; i < ids.length(); i++) {
                String id = ids.getString(i);
                Image image = fromGallery ? savedImage(id) : getStaged(id);
                if (image == null) return new ArrayList<>();
                selected.add(image);
            }
        } catch (JSONException ignored) {
            selected.clear();
        }
        return selected;
    }

    private synchronized Image getStaged(String id) { return staged.get(id); }

    private static boolean isImageMime(String mime) {
        return "image/jpeg".equals(mime) || "image/png".equals(mime) || "image/webp".equals(mime);
    }

    WebResourceResponse preview(String path) {
        if (!path.startsWith(IMAGE_PATH)) return null;
        String[] parts = path.substring(IMAGE_PATH.length()).split("/", -1);
        if (parts.length != 2) return LocalWeb.empty(404, "Image unavailable");
        Image image = switch (parts[0]) {
            case "converted" -> getStaged(parts[1]);
            case "saved" -> savedImage(parts[1]);
            default -> null;
        };
        if (image != null) {
            try {
                InputStream stream = image.media == null ? new FileInputStream(new File(directory, image.id))
                        : resolver.openInputStream(image.media);
                if (stream != null) {
                    Map<String, String> headers = new HashMap<>();
                    headers.put("Cache-Control", "no-store");
                    headers.put("X-Content-Type-Options", "nosniff");
                    return new WebResourceResponse(image.mime, null, 200, "OK", headers, stream);
                }
            } catch (IOException | RuntimeException ignored) {}
        }
        return LocalWeb.empty(404, "Image unavailable");
    }

    String savedImages() {
        List<Image> images = new ArrayList<>();
        for (String id : saved.getAll().keySet()) {
            Image image = savedImage(id);
            if (image == null) continue;
            try (Cursor cursor = resolver.query(image.media, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    String displayName = cursor.getString(0);
                    images.add(new Image(image.id, displayName == null ? image.name : displayName,
                            image.mime, image.media, image.date));
                }
            } catch (RuntimeException ignored) {}
        }
        images.sort(Comparator.comparingLong((Image image) -> image.date).reversed());
        JSONArray result = new JSONArray();
        for (Image image : images) {
            try {
                result.put(new JSONObject().put("id", image.id).put("name", image.name));
            } catch (JSONException ignored) {}
        }
        return result.toString();
    }

    private Image savedImage(String id) {
        if (!ImageShareProvider.validId(id)) return null;
        String value = saved.getString(id, null);
        if (value == null) return null;
        try {
            JSONObject parsed = new JSONObject(value);
            return new Image(id, parsed.getString("name"), parsed.getString("mime"),
                    Uri.parse(parsed.getString("uri")), parsed.getLong("date"));
        } catch (JSONException ignored) {
            return null;
        }
    }

    void save(Image image) throws IOException, JSONException {
        boolean scoped = Build.VERSION.SDK_INT >= 29;
        ContentValues values = new ContentValues();
        values.put(MediaStore.Images.Media.DISPLAY_NAME, image.name);
        values.put(MediaStore.Images.Media.MIME_TYPE, image.mime);
        if (scoped) {
            values.put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Local PDF");
            values.put(MediaStore.Images.Media.IS_PENDING, 1);
        }
        Uri target = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
        if (target == null) throw new IOException("Gallery unavailable");
        try {
            try (OutputStream output = resolver.openOutputStream(target, "w")) {
                if (output == null) throw new IOException("Gallery unavailable");
                Files.copy(new File(directory, image.id).toPath(), output);
            }
            if (scoped) {
                ContentValues published = new ContentValues();
                published.put(MediaStore.Images.Media.IS_PENDING, 0);
                if (resolver.update(target, published, null, null) != 1) throw new IOException("Gallery unavailable");
            }
            String record = new JSONObject().put("uri", target.toString()).put("name", image.name)
                    .put("mime", image.mime).put("date", System.currentTimeMillis()).toString();
            saved.edit().putString(UUID.randomUUID().toString(), record).apply();
        } catch (IOException | JSONException | RuntimeException error) {
            try { resolver.delete(target, null, null); } catch (RuntimeException ignored) {}
            throw error;
        }
    }

    Intent share(List<Image> images) {
        ArrayList<Uri> uris = new ArrayList<>();
        for (Image image : images) uris.add(image.media == null ? ImageShareProvider.uri(image) : image.media);
        boolean single = uris.size() == 1;
        String type = images.get(0).mime;
        for (Image image : images) {
            if (!type.equals(image.mime)) {
                type = "image/*";
                break;
            }
        }
        ClipData clip = ClipData.newRawUri("Images", uris.get(0));
        for (int i = 1; i < uris.size(); i++) clip.addItem(new ClipData.Item(uris.get(i)));
        Intent share = new Intent(single ? Intent.ACTION_SEND : Intent.ACTION_SEND_MULTIPLE).setType(type);
        if (single) share.putExtra(Intent.EXTRA_STREAM, uris.get(0));
        else share.putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris);
        share.setClipData(clip);
        share.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        return Intent.createChooser(share, null);
    }
}
