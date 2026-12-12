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
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Executor;
import java.util.function.Consumer;

final class LocalSpeech {
    static final int MAX_TEXT_UTF16_UNITS = 150_000;
    private static final int MAX_SEGMENT_UTF16_UNITS = 3200;
    private static final int WAV_COPY_BUFFER_BYTES = 64 * 1024;
    private static final int WAV_CHUNK_HEADER_BYTES = 8;
    private static final int WAV_MIN_FORMAT_BYTES = 16;
    private static final int WAV_MAX_FORMAT_BYTES = 1024;
    private static final long RIFF_MAX_SIZE_BYTES = 0xffff_ffffL;
    private static final long WAV_MAX_DATA_BYTES = 0xffff_ffefL;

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

    void request(LocalWeb page, String text, String language, boolean export,
            Consumer<String> feedback) {
        String cleaned = text == null ? "" : text.trim();
        if (cleaned.isEmpty()) {
            feedback.accept("This PDF has no selectable text. Run OCR first.");
            return;
        }
        if (cleaned.length() > MAX_TEXT_UTF16_UNITS) {
            feedback.accept("This tool supports up to 150,000 characters per export.");
            return;
        }
        if (generating) { feedback.accept("An audio export is already running."); return; }
        Runnable process = () -> {
            if (!available || closed) {
                feedback.accept("An Android text-to-speech engine is unavailable.");
                return;
            }
            Locale requested = Locale.forLanguageTag(language == null ? "en" : language);
            Voice voice = offlineVoice(requested);
            if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) {
                feedback.accept("Install an offline Android voice for this language "
                        + "in your text-to-speech settings.");
                return;
            }
            engine.stop();
            List<String> textParts = split(cleaned);
            if (export) export(page, textParts, feedback);
            else {
                for (String segment : textParts) engine.speak(segment,
                        TextToSpeech.QUEUE_ADD, null, UUID.randomUUID().toString());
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

    private Voice offlineVoice(Locale requested) {
        Set<Voice> voices = engine.getVoices();
        if (voices == null) return null;
        return voices.stream()
                .filter(voice -> isOfflineVoice(voice, requested))
                .max(Comparator.comparingInt(Voice::getQuality)).orElse(null);
    }

    private static boolean isOfflineVoice(Voice voice, Locale requested) {
        Set<String> features = voice.getFeatures();
        return !voice.isNetworkConnectionRequired()
                && voice.getLocale().getLanguage().equals(requested.getLanguage())
                && (features == null
                        || !features.contains(TextToSpeech.Engine.KEY_FEATURE_NOT_INSTALLED));
    }

    private void export(LocalWeb page, List<String> text, Consumer<String> feedback) {
        assert !generating && exportId == null && parts.isEmpty();
        assert !text.isEmpty();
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
                File destination = File.createTempFile("local-voice-", ".wav",
                        activity.getCacheDir());
                parts.add(destination);
                if (engine.synthesizeToFile(text.get(i), new Bundle(), destination, id + "-" + i)
                        != TextToSpeech.SUCCESS) {
                    throw new IOException("Synthesis could not be queued");
                }
            }
            assert text.size() == parts.size();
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
                    if (id.equals(exportId)) {
                        status.accept("Couldn’t assemble the audio file.");
                        stop();
                    }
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
        assert !text.isEmpty() && text.length() <= MAX_TEXT_UTF16_UNITS;
        int maxUnits = Math.min(MAX_SEGMENT_UTF16_UNITS, TextToSpeech.getMaxSpeechInputLength());
        // Android fixes its input limit above this minimum, which lets a surrogate pair fit.
        assert maxUnits >= 2;
        ArrayList<String> parts = new ArrayList<>();
        for (int start = 0; start < text.length();) {
            int end = Math.min(text.length(), start + maxUnits);
            if (end < text.length()) {
                for (int boundary = end; boundary > start + maxUnits / 2; boundary--) {
                    if (text.charAt(boundary) == ' ') {
                        end = boundary;
                        break;
                    }
                }
                if (Character.isHighSurrogate(text.charAt(end - 1))) end--;
            }
            assert end > start && end - start <= maxUnits;
            parts.add(text.substring(start, end).trim());
            start = end;
        }
        return parts;
    }

    private static void combine(List<File> parts, File output) throws IOException {
        if (parts.isEmpty()) throw new IOException("No audio");
        assert parts.size() <= MAX_TEXT_UTF16_UNITS;
        WavAssembly assembly = new WavAssembly();
        try (BufferedOutputStream target = new BufferedOutputStream(new FileOutputStream(output))) {
            for (File part : parts) {
                try (RandomAccessFile input = new RandomAccessFile(part, "r")) {
                    assembly.append(input, target);
                }
            }
            if ((assembly.dataBytes & 1) != 0) target.write(0);
        }
        assert assembly.format != null;
        try (RandomAccessFile result = new RandomAccessFile(output, "rw")) {
            long riffSizeBytes = result.length() - WAV_CHUNK_HEADER_BYTES;
            assert riffSizeBytes == assembly.riffSizeBytes(assembly.dataBytes);
            result.seek(4);
            result.writeInt(Integer.reverseBytes((int) riffSizeBytes));
            result.seek(assembly.dataSizeOffsetBytes());
            result.writeInt(Integer.reverseBytes((int) assembly.dataBytes));
        }
    }

    private static final class WavAssembly {
        private final byte[] buffer = new byte[WAV_COPY_BUFFER_BYTES];
        private byte[] format;
        private long dataBytes;

        private void append(RandomAccessFile input, BufferedOutputStream target)
                throws IOException {
            assert input.getFilePointer() == 0;
            long inputBytes = input.length();
            if (!tag(input).equals("RIFF")) throw new IOException("Invalid WAV");
            input.skipBytes(4);
            if (!tag(input).equals("WAVE")) throw new IOException("Invalid WAV header");
            boolean foundData = false;
            boolean foundFormat = false;
            while (inputBytes - input.getFilePointer() >= WAV_CHUNK_HEADER_BYTES) {
                String name = tag(input);
                long sizeBytes = Integer.toUnsignedLong(Integer.reverseBytes(input.readInt()));
                long startBytes = input.getFilePointer();
                if (sizeBytes > inputBytes - startBytes) throw new IOException("Incomplete WAV");
                if (name.equals("fmt ")) {
                    readFormat(input, target, sizeBytes);
                    foundFormat = true;
                } else if (name.equals("data") && foundFormat) {
                    copyData(input, target, sizeBytes);
                    foundData = true;
                }
                // A final odd-sized chunk may omit its pad in Android engine output.
                input.seek(startBytes + sizeBytes + (sizeBytes & 1));
            }
            if (!foundData) throw new IOException("Missing audio data");
            assert format != null && riffSizeBytes(dataBytes) <= RIFF_MAX_SIZE_BYTES;
        }

        private void readFormat(RandomAccessFile input, BufferedOutputStream target, long sizeBytes)
                throws IOException {
            if (sizeBytes < WAV_MIN_FORMAT_BYTES || sizeBytes > WAV_MAX_FORMAT_BYTES) {
                throw new IOException("Invalid WAV format");
            }
            byte[] current = new byte[(int) sizeBytes];
            input.readFully(current);
            if (format != null) {
                if (!Arrays.equals(format, current)) throw new IOException("Audio formats differ");
                return;
            }
            format = current;
            target.write("RIFF".getBytes(StandardCharsets.US_ASCII));
            writeInt(target, 0);
            target.write("WAVEfmt ".getBytes(StandardCharsets.US_ASCII));
            writeInt(target, format.length);
            target.write(format);
            if ((format.length & 1) != 0) target.write(0);
            target.write("data".getBytes(StandardCharsets.US_ASCII));
            writeInt(target, 0);
        }

        private void copyData(RandomAccessFile input, BufferedOutputStream target, long sizeBytes)
                throws IOException {
            assert format != null;
            long nextDataBytes = dataBytes + sizeBytes;
            if (nextDataBytes > WAV_MAX_DATA_BYTES
                    || riffSizeBytes(nextDataBytes) > RIFF_MAX_SIZE_BYTES) {
                throw new IOException("Invalid audio size");
            }
            long startBytes = input.getFilePointer();
            for (long remainingBytes = sizeBytes; remainingBytes > 0;) {
                int count = (int) Math.min(remainingBytes, buffer.length);
                input.readFully(buffer, 0, count);
                target.write(buffer, 0, count);
                remainingBytes -= count;
            }
            dataBytes = nextDataBytes;
            assert input.getFilePointer() - startBytes == sizeBytes;
        }

        private long dataSizeOffsetBytes() {
            return 24L + format.length + (format.length & 1);
        }

        private long riffSizeBytes(long audioBytes) {
            return dataSizeOffsetBytes() - 4 + audioBytes + (audioBytes & 1);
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
