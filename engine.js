// Runs the transcription worker and reports what the computer can do.

const params = new URLSearchParams(location.search);

// What this browser can run: WebGPU (fast) or WASM on the CPU (slow).
export async function detectDevice() {
  const forced = params.get('device');
  if (forced === 'wasm' || !('gpu' in navigator)) return { device: 'wasm', f16: false, adapter: null, reason: forced ? 'forced' : 'no-webgpu' };
  try {
    // Some setups refuse one kind of adapter and offer another
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }) || await navigator.gpu.requestAdapter();
    if (!adapter) return { device: 'wasm', f16: false, adapter: null, reason: 'no-adapter' };
    const info = adapter.info || {};
    // A software adapter (SwiftShader, e.g. in virtual machines) is far slower than the CPU path
    if (info.isFallbackAdapter || /swiftshader/i.test(`${info.architecture} ${info.description} ${info.device}`))
      return { device: 'wasm', f16: false, adapter: null, reason: 'software-adapter' };
    return {
      device: 'webgpu',
      f16: adapter.features.has('shader-f16') && params.get('f16') !== '0',
      adapter: { vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description },
      maxBufferMB: Math.round(adapter.limits.maxBufferSize / 1048576),
    };
  } catch (e) {
    return { device: 'wasm', f16: false, adapter: null, reason: 'gpu-error', error: String(e) };
  }
}

const devKey = cap => cap.device === 'wasm' ? 'wasm' : cap.f16 ? 'webgpu' : 'webgpu32';
export const dtypeFor = (model, cap) => model.dtype[devKey(cap)];
export const sizeFor  = (model, cap) => model.sizeMB[devKey(cap)];

// Whether the model's biggest file is already in the browser (transformers.js keeps it there)
const SUFFIX = { fp16: '_fp16', q4: '_q4', q8: '_quantized' };
export async function isDownloaded(model, cap) {
  try {
    if (!await caches.has('transformers-cache')) return false;
    const end = `onnx/encoder_model${SUFFIX[dtypeFor(model, cap).encoder_model]}.onnx`;
    return (await (await caches.open('transformers-cache')).keys()).some(r => r.url.includes(model.repo) && r.url.includes(end));
  } catch { return false; }
}

export class Engine {
  #worker = null; #pending = null; #loaded = null;

  #ensure() {
    if (this.#worker) return this.#worker;
    this.#worker = new Worker(new URL('./asr-worker.js', import.meta.url), { type: 'module' });
    this.#worker.onmessage = ({ data }) => this.#pending?.onMessage(data);
    this.#worker.onerror = e => this.#pending?.reject(new Error(e.message || 'שגיאה ברכיב התמלול'));
    return this.#worker;
  }

  #call(msg, transfer, onEvent, doneType) {
    return new Promise((resolve, reject) => {
      this.#pending = {
        reject: err => { this.#pending = null; reject(err); },
        onMessage: data => {
          if (data.type === doneType) { this.#pending = null; resolve(data); }
          else if (data.type === 'error') { this.#pending = null; reject(new Error(data.error)); }
          else onEvent?.(data);
        },
      };
      this.#ensure().postMessage(msg, transfer || []);
    });
  }

  // Loads (downloading on first use) the model. onEvent gets {type:'downloading', loaded, total}.
  async load(model, cap, onEvent) {
    const dtype = dtypeFor(model, cap);
    const key = JSON.stringify([model.repo, cap.device, dtype]);
    if (this.#loaded === key && this.#worker) return { seconds: 0, cached: true, device: cap.device, dtype };
    const res = await this.#call({ type: 'load', repo: model.repo, device: cap.device, dtype }, null, onEvent, 'loaded');
    this.#loaded = key;
    return res;
  }

  // pcm: Int16Array or Float32Array, mono 16 kHz. It is moved to the worker (not copied).
  transcribe(id, pcm, language, onEvent) {
    return this.#call({ type: 'transcribe', id, pcm, language }, [pcm.buffer], onEvent, 'done');
  }

  // Stops at once: the worker is discarded and the model reloads (from cache) next time.
  abort() {
    if (this.#worker) { this.#worker.terminate(); this.#worker = null; }
    this.#loaded = null;
    this.#pending?.reject(new DOMException('aborted', 'AbortError'));
  }
}
