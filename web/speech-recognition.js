import { env, pipeline } from '@huggingface/transformers';

const AUDIO_SIZE_BYTES_MAX = 85 * 1024 * 1024;
const AUDIO_DURATION_SECONDS_MAX = 900;
const WHISPER_SAMPLE_RATE_HZ = 16000;
const WHISPER_CHUNK_SECONDS = 24;
const WHISPER_STRIDE_SECONDS = 4;
const SECONDS_PER_MINUTE = 60;

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = false;
env.localModelPath = '/models/';
env.backends.onnx.wasm.wasmPaths = '/ort/';
env.backends.onnx.wasm.numThreads = 1;

let recognizer;

function assert(condition, message) {
    if (!condition) {
        throw new Error(`Assertion failed: ${message}`);
    }
}

async function decodeAndResampleAudio(file) {
    assert(file != null && typeof file.arrayBuffer === 'function', 'audio file is required');
    assert(WHISPER_SAMPLE_RATE_HZ === 16000, 'Whisper requires 16 kHz mono PCM input');
    const context = new AudioContext();
    let audio;
    try {
        audio = await context.decodeAudioData(await file.arrayBuffer());
    } finally {
        await context.close();
    }
    if (audio.duration > AUDIO_DURATION_SECONDS_MAX) {
        throw new Error('Choose a recording under 15 minutes.');
    }
    const frameCount = Math.ceil(audio.duration * WHISPER_SAMPLE_RATE_HZ);
    assert(frameCount > 0, 'decoded audio must contain at least one resampled frame');
    const resampler = new OfflineAudioContext(1, frameCount, WHISPER_SAMPLE_RATE_HZ);
    const source = resampler.createBufferSource();
    source.buffer = audio;
    source.connect(resampler.destination);
    source.start();
    const rendered = await resampler.startRendering();
    const samples = rendered.getChannelData(0);
    assert(samples.length === frameCount, 'resampled mono channel length must match frameCount');
    return samples;
}

async function getRecognizer() {
    assert(env.allowRemoteModels === false, 'remote model fetches must stay disabled offline');
    assert(env.allowLocalModels === true, 'local model loading must stay enabled');
    if (!recognizer) {
        recognizer = pipeline('automatic-speech-recognition', 'whisper-tiny', {
            device: 'wasm',
            dtype: 'q8',
            local_files_only: true,
        }).catch((error) => {
            recognizer = undefined;
            throw error;
        });
    }
    return recognizer;
}

function formatTranscript(result) {
    assert(result != null && typeof result === 'object', 'ASR result object is required');
    const chunks = result.chunks || [];
    const lines = chunks.map((chunk) => {
        const totalSeconds = Math.floor(chunk.timestamp[0]);
        const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE);
        const seconds = String(totalSeconds % SECONDS_PER_MINUTE).padStart(2, '0');
        return `[${minutes}:${seconds}] ${chunk.text.trim()}`;
    });
    assert(lines.length === chunks.length, 'formatted line count must match chunk count');
    return lines.join('\n') || result.text.trim();
}

export async function transcribe(file, update) {
    assert(file != null && Number.isFinite(file.size), 'transcribe requires a File with byte size');
    assert(typeof update === 'function', 'transcribe update callback must be a function');
    assert(
        WHISPER_STRIDE_SECONDS < WHISPER_CHUNK_SECONDS,
        'Whisper stride must be shorter than chunk length',
    );
    if (file.size > AUDIO_SIZE_BYTES_MAX) {
        throw new Error('Choose an audio file under 85 MB.');
    }
    const input = await decodeAndResampleAudio(file);
    update('Loading the on-device speech model…');
    const model = await getRecognizer();
    update('Transcribing on this device…');
    const result = await model(input, {
        chunk_length_s: WHISPER_CHUNK_SECONDS,
        stride_length_s: WHISPER_STRIDE_SECONDS,
        return_timestamps: true,
        task: 'transcribe',
    });
    const text = formatTranscript(result);
    if (!text) {
        throw new Error('No speech was recognized in this recording.');
    }
    return text;
}
