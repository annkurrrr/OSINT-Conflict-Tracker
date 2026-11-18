// Main-thread side of the embedding worker: one shared worker, promise API.
//   preloadModel(onProgress) -> Promise<void>   (downloads/initialises the model)
//   embedText(text)          -> Promise<number[384]>
let worker = null
let nextId = 1
const pending = new Map()
const progressListeners = new Set()

function getWorker() {
  if (!worker) {
    worker = new Worker(new URL('./embedder.worker.js', import.meta.url), { type: 'module' })
    worker.onmessage = (event) => {
      const msg = event.data
      if (msg.type === 'progress') {
        progressListeners.forEach((fn) => fn(msg))
        return
      }
      const entry = pending.get(msg.id)
      if (!entry) return
      pending.delete(msg.id)
      if (msg.type === 'error') entry.reject(new Error(msg.message))
      else entry.resolve(msg.vector ?? null)
    }
    worker.onerror = (event) => {
      const err = new Error(event.message || 'The language model worker failed to start.')
      pending.forEach((entry) => entry.reject(err))
      pending.clear()
      worker.terminate()
      worker = null // a later call starts a fresh worker
    }
  }
  return worker
}

function send(type, text) {
  return new Promise((resolve, reject) => {
    const id = nextId++
    pending.set(id, { resolve, reject })
    getWorker().postMessage({ id, type, text })
  })
}

export function onModelProgress(fn) {
  progressListeners.add(fn)
  return () => progressListeners.delete(fn)
}

export const preloadModel = () => send('load').then(() => undefined)

export async function embedText(text) {
  const vector = await send('embed', text)
  if (!Array.isArray(vector) || vector.length !== 384) {
    throw new Error(`Unexpected embedding size: ${vector?.length}`)
  }
  return vector
}
