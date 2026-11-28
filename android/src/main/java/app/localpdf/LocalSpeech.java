package app.localpdf;

import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.speech.tts.UtteranceProgressListener;
import android.speech.tts.Voice;
import java.io.BufferedOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.List;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

final class LocalSpeech {
    private final MainActivity activity;
    private final Executor files;
    private TextToSpeech engine;
    private boolean available, closed, generating;
    private Runnable onReady;
    private final List<File> parts = new ArrayList<>();
    private String exportId;
    private LocalWeb sender;
    private Consumer<String> status;

    LocalSpeech(MainActivity activity, Executor files) {
        this.activity = activity;
        this.files = files;
    }

    void request(LocalWeb page, String text, String language, boolean export, Consumer<String> feedback) {
        String cleaned = text == null ? "" : text.trim();
        if (cleaned.isEmpty()) { feedback.accept("This PDF has no selectable text. Run OCR first."); return; }
        if (cleaned.length() > 150_000) { feedback.accept("This tool supports up to 150,000 characters per export."); return; }
        if (generating) { feedback.accept("An audio export is already running."); return; }
        Runnable process = () -> {
            if (!available || closed) { feedback.accept("An Android text-to-speech engine is unavailable."); return; }
            Locale requested = Locale.forLanguageTag(language == null ? "en" : language);
            Voice voice = engine.getVoices() == null ? null : engine.getVoices().stream()
                    .filter(v -> !v.isNetworkConnectionRequired()
                            && v.getLocale().getLanguage().equals(requested.getLanguage())
                            && (v.getFeatures() == null || !v.getFeatures().contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED)))
                    .max(Comparator.comparingInt(Voice::getQuality)).orElse(null);
            if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) {
                feedback.accept("Install an offline Android voice for this language in your text-to-speech settings.");
                return;
            }
            engine.stop();
            List<String> textParts = split(cleaned);
            if (export) export(page, textParts, feedback);
            else {
                for (String segment : textParts) engine.speak(segment, TextToSpeech.QUEUE_ADD, null, UUID.randomUUID().toString());
                feedback.accept("Reading aloud. Use Stop to end playback.");
            }
        };
        if (engine == null) {
            onReady = process;
            engine = new TextToSpeech(activity, result -> activity.runOnUiThread(() -> {
                available = result == TextToSpeech.SUCCESS;
                Runnable operation = onReady;
                onReady = null;
                if (!closed && operation != null) operation.run();
            }));
        } else if (onReady == null) process.run();
        else feedback.accept("The Android voice is loading.");
    }

    private void export(LocalWeb page, List<String> text, Consumer<String> feedback) {
        generating = true;
        exportId = UUID.randomUUID().toString();
        String id = exportId;
        sender = page;
        status = feedback;
        feedback.accept("Creating audio on this device…");
        engine.setOnUtteranceProgressListener(new UtteranceProgressListener() {
            @Override public void onStart(String utteranceId) {}
            @Override public void onError(String utteranceId) {
                activity.runOnUiThread(() -> {
                    if (id.equals(exportId)) {
                        status.accept("The offline voice couldn’t create this file.");
                        stop();
                    }
                });
            }
            @Override public void onDone(String utteranceId) {
                if (!utteranceId.equals(id + "-" + (text.size() - 1))) return;
                activity.runOnUiThread(() -> complete(id));
            }
        });
        try {
            for (int i = 0; i < text.size(); i++) {
                File destination = File.createTempFile("local-voice-", ".wav", activity.getCacheDir());
                parts.add(destination);
                if (engine.synthesizeToFile(text.get(i), new Bundle(), destination, id + "-" + i) != TextToSpeech.SUCCESS) {
                    throw new IOException("Synthesis could not be queued");
                }
            }
        } catch (IOException error) {
            feedback.accept("Couldn’t start the audio export.");
            stop();
        }
    }

    private void complete(String id) {
        if (!id.equals(exportId)) return;
        List<File> finished = new ArrayList<>(parts);
        parts.clear();
        files.execute(() -> {
            File output = null;
            try {
                output = File.createTempFile("local-speech-", ".wav", activity.getCacheDir());
                combine(finished, output);
                File ready = output;
                activity.runOnUiThread(() -> {
                    if (!id.equals(exportId)) { ready.delete(); return; }
                    status.accept("Audio ready. Choose a folder to save it.");
                    activity.saveWeb(sender, ready, "PDF audio.wav", "audio/wav");
                    generating = false;
                    exportId = null;
                });
            } catch (IOException error) {
                if (output != null) output.delete();
                activity.runOnUiThread(() -> {
                    if (id.equals(exportId)) { status.accept("Couldn’t assemble the audio file."); stop(); }
                });
            } finally { finished.forEach(File::delete); }
        });
    }

    void stop() {
        if (engine != null) engine.stop();
        for (File part : parts) part.delete();
        parts.clear();
        generating = false;
        exportId = null;
    }

    void close() {
        closed = true;
        stop();
        if (engine != null) engine.shutdown();
    }

    private static List<String> split(String text) {
        int max = Math.min(3200, TextToSpeech.getMaxSpeechInputLength());
        ArrayList<String> parts = new ArrayList<>();
        for (int start = 0; start < text.length();) {
            int end = Math.min(text.length(), start + max);
            if (end < text.length()) {
                int boundary = text.lastIndexOf(' ', end);
                if (boundary > start + max / 2) end = boundary;
                if (end > start && Character.isHighSurrogate(text.charAt(end - 1))) end--;
            }
            parts.add(text.substring(start, end).trim());
            start = end;
        }
        return parts;
    }

    private static void combine(List<File> parts, File output) throws IOException {
        if (parts.isEmpty()) throw new IOException("No audio");
        byte[] format = null, buffer = new byte[65536];
        long length = 0;
        try (BufferedOutputStream target = new BufferedOutputStream(new FileOutputStream(output))) {
            for (File part : parts) try (RandomAccessFile input = new RandomAccessFile(part, "r")) {
                if (!tag(input).equals("RIFF")) throw new IOException("Invalid WAV");
                input.skipBytes(4);
                if (!tag(input).equals("WAVE")) throw new IOException("Invalid WAV header");
                boolean foundData = false, foundFormat = false;
                while (input.getFilePointer() + 8 <= input.length()) {
                    String name = tag(input);
                    long size = Integer.toUnsignedLong(Integer.reverseBytes(input.readInt()));
                    long end = input.getFilePointer() + size + (size & 1);
                    if (input.getFilePointer() + size > input.length()) throw new IOException("Incomplete WAV");
                    if (name.equals("fmt ")) {
                        if (size < 16 || size > 1024) throw new IOException("Invalid WAV format");
                        byte[] current = new byte[(int) size];
                        input.readFully(current);
                        foundFormat = true;
                        if (format == null) {
                            format = current;
                            target.write("RIFF".getBytes(StandardCharsets.US_ASCII));
                            target.write(new byte[4]);
                            target.write("WAVEfmt ".getBytes(StandardCharsets.US_ASCII));
                            writeInt(target, format.length);
                            target.write(format);
                            if ((format.length & 1) != 0) target.write(0);
                            target.write("data".getBytes(StandardCharsets.US_ASCII));
                            target.write(new byte[4]);
                        } else if (!Arrays.equals(format, current)) throw new IOException("Audio formats differ");
                    } else if (name.equals("data") && foundFormat) {
                        long remaining = size;
                        while (remaining > 0) {
                            int read = (int) Math.min(remaining, buffer.length);
                            input.readFully(buffer, 0, read);
                            target.write(buffer, 0, read);
                            remaining -= read;
                        }
                        length += size;
                        foundData = true;
                    }
                    input.seek(end);
                }
                if (!foundData) throw new IOException("Missing audio data");
            }
            if ((length & 1) != 0) target.write(0);
        }
        if (length >= 0xfffffff0L || format == null) throw new IOException("Invalid audio size");
        try (RandomAccessFile result = new RandomAccessFile(output, "rw")) {
            result.seek(4);
            result.writeInt(Integer.reverseBytes((int) (result.length() - 8)));
            result.seek(24L + format.length + (format.length & 1));
            result.writeInt(Integer.reverseBytes((int) length));
        }
    }

    private static String tag(RandomAccessFile file) throws IOException {
        byte[] value = new byte[4];
        file.readFully(value);
        return new String(value, StandardCharsets.US_ASCII);
    }

    private static void writeInt(BufferedOutputStream stream, int number) throws IOException {
        for (int i = 0; i < 4; i++) stream.write(number >>> (i * 8) & 255);
    }
}
