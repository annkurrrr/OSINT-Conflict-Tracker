import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  // The semantic-search worker (src/lib/embedder.worker.js) is an ES module
  // that loads transformers.js, which needs code splitting inside the worker.
  worker: { format: 'es' },
  // transformers.js ships its own ONNX runtime loader; pre-bundling it breaks
  // the runtime's file lookups, so Vite serves it as-is.
  optimizeDeps: { exclude: ['@huggingface/transformers'] },
})
