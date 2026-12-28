// The model for each language. Downloaded once from Hugging Face into the browser's
// cache; the audio itself never leaves the computer.
//
// dtype per device:
//   webgpu    : used when the graphics card supports 16-bit floats (shader-f16)
//   webgpu32  : WebGPU without shader-f16
//   wasm      : no WebGPU at all (CPU only, much slower)
// sizeMB: approximate one-time download per device, for the progress bar.
const TURBO = {
  dtype: {
    webgpu:   { encoder_model: 'fp16', decoder_model_merged: 'q4' },
    webgpu32: { encoder_model: 'q4',   decoder_model_merged: 'q4' },
    wasm:     { encoder_model: 'q8',   decoder_model_merged: 'q8' },
  },
  sizeMB: { webgpu: 1610, webgpu32: 760, wasm: 1085 },
};

export const LANGS = {
  he: { label: 'עברית',   whisper: 'hebrew',  model: { repo: 'ivrit-ai/whisper-large-v3-turbo-onnx', ...TURBO } },
  en: { label: 'English', whisper: 'english', model: { repo: 'onnx-community/whisper-large-v3-turbo', ...TURBO } },
};
