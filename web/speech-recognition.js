import { env, pipeline } from '@huggingface/transformers';

env.allowRemoteModels = false;
env.allowLocalModels = true;
env.useBrowserCache = false;
env.localModelPath = '/models/';
env.backends.onnx.wasm.wasmPaths = '/ort/';
env.backends.onnx.wasm.numThreads = 1;

let recognizer;
export async function transcribe(file, update) {
  if (file.size > 85 * 1024 * 1024) throw new Error('Choose an audio file under 85 MB.');
  const context = new AudioContext();
  let audio;
  try { audio = await context.decodeAudioData(await file.arrayBuffer()); }
  finally { await context.close(); }
  if (audio.duration > 900) throw new Error('Choose a recording under 15 minutes.');
  const resampler = new OfflineAudioContext(1, Math.ceil(audio.duration * 16000), 16000);
  const source = resampler.createBufferSource();
  source.buffer = audio;
  source.connect(resampler.destination);
  source.start();
  const input = (await resampler.startRendering()).getChannelData(0);

  update('Loading the on-device speech model…');
  if (!recognizer) {
    recognizer = pipeline('automatic-speech-recognition', 'whisper-tiny', {
      device: 'wasm', dtype: 'q8', local_files_only: true,
    }).catch(error => { recognizer = undefined; throw error; });
  }
  const model = await recognizer;
  update('Transcribing on this device…');
  const result = await model(input, {
    chunk_length_s: 24, stride_length_s: 4, return_timestamps: true, task: 'transcribe',
  });
  const lines = (result.chunks || []).map((chunk) => {
    const seconds = Math.floor(chunk.timestamp[0]);
    const stamp = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    return `[${stamp}] ${chunk.text.trim()}`;
  });
  const text = lines.join('\n') || result.text.trim();
  if (!text) throw new Error('No speech was recognized in this recording.');
  return text;
}
