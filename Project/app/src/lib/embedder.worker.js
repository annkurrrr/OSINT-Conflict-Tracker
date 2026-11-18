// Web Worker that turns search text into a 384-number vector (Phase 3, W3).
// It runs all-MiniLM-L6-v2 in the browser with transformers.js, loading the
// model files from this app (public/models/Xenova/all-MiniLM-L6-v2), the same
// files etl/embed_reports.py used for the stored report vectors.
// Running in a worker keeps the page responsive while the model loads and runs.
import { pipeline, env } from '@huggingface/transformers'

env.allowRemoteModels = false // never download from the Hugging Face Hub
env.allowLocalModels = true
env.localModelPath = `${import.meta.env.BASE_URL}models/`
// transformers.js points ONNX Runtime at a CDN for its WebAssembly files.
// Clearing that makes ONNX Runtime load them from next to its own module
// (node_modules/onnxruntime-web/dist), which Vite serves in development and
// copies into the build, so nothing is fetched from a CDN.
env.backends.onnx.wasm.wasmPaths = undefined

const MODEL = 'Xenova/all-MiniLM-L6-v2'
let extractorPromise = null

function getExtractor() {
  if (!extractorPromise) {
    extractorPromise = pipeline('feature-extraction', MODEL, {
      dtype: 'q8', // onnx/model_quantized.onnx, as in the Python ETL
      device: 'wasm',
      progress_callback: (p) => {
        if (p.status === 'progress' && p.file?.endsWith('.onnx')) {
          self.postMessage({ type: 'progress', loaded: p.loaded, total: p.total })
        }
      },
    }).catch((err) => {
      extractorPromise = null // allow a retry
      throw err
    })
  }
  return extractorPromise
}

self.onmessage = async (event) => {
  const { id, type, text } = event.data
  try {
    const extractor = await getExtractor()
    if (type === 'load') {
      self.postMessage({ id, type: 'ready' })
      return
    }
    const output = await extractor(text, { pooling: 'mean', normalize: true })
    self.postMessage({ id, type: 'vector', vector: Array.from(output.data) })
  } catch (err) {
    self.postMessage({ id, type: 'error', message: err?.message ?? String(err) })
  }
}
