// Models offered in the UI. All are downloaded once from Hugging Face into the
// browser's cache; the audio itself never leaves the computer.
//
// dtype per device:
//   webgpu    : used when the graphics card supports 16-bit floats (shader-f16)
//   webgpu32  : WebGPU without shader-f16
//   wasm      : no WebGPU at all (CPU only, much slower)
// sizeMB: approximate one-time download per device, for the progress bar.
// The ivrit.ai export has no attention outputs, so word timings in the JSON
// are estimated within each segment (see README).
export const MODELS = {
  he: [
    {
      value: 'ivrit-ai/whisper-large-v3-turbo-onnx',
      label: 'ivrit.ai turbo — מומלץ',
      short: 'ivrit.ai turbo',
      dtype: {
        webgpu:   { encoder_model: 'fp16', decoder_model_merged: 'q4' },
        webgpu32: { encoder_model: 'q4',   decoder_model_merged: 'q4' },
        wasm:     { encoder_model: 'q8',   decoder_model_merged: 'q8' },
      },
      sizeMB: { webgpu: 1610, webgpu32: 760, wasm: 1085 },
    },
    {
      value: 'ivrit-ai/whisper-large-v3-turbo-onnx#light',
      repo:  'ivrit-ai/whisper-large-v3-turbo-onnx',
      label: 'ivrit.ai turbo קל — הורדה קטנה, מעט פחות מדויק',
      short: 'ivrit.ai turbo קל',
      dtype: {
        webgpu:   'q4f16',
        webgpu32: 'q4',
        wasm:     'q4',
      },
      sizeMB: { webgpu: 565, webgpu32: 760, wasm: 760 },
    },
  ],
  en: [
    {
      value: 'onnx-community/whisper-large-v3-turbo',
      label: 'large-v3-turbo — recommended',
      short: 'large-v3-turbo',
      dtype: {
        webgpu:   { encoder_model: 'fp16', decoder_model_merged: 'q4' },
        webgpu32: { encoder_model: 'q4',   decoder_model_merged: 'q4' },
        wasm:     { encoder_model: 'q8',   decoder_model_merged: 'q8' },
      },
      sizeMB: { webgpu: 1610, webgpu32: 760, wasm: 1085 },
    },
  ],
};

export function findModel(value) {
  for (const list of Object.values(MODELS)) {
    const m = list.find(x => x.value === value);
    if (m) return { ...m, repo: m.repo || m.value };
  }
  return null;
}
