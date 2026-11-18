// Makes sure the all-MiniLM-L6-v2 files for semantic search are in
// public/models/Xenova/all-MiniLM-L6-v2/ before a build. They are not in git
// (23 MB), so on a fresh checkout (for example a Vercel build) this downloads
// them, pinned to one exact Hugging Face revision, and checks every file's
// SHA-256. The checksums are those of the files the stored report vectors
// were made with (etl/embed_reports.py), so the browser's query vectors match.
// Runs automatically before `npm run build` (the "prebuild" script).
// Source: https://huggingface.co/Xenova/all-MiniLM-L6-v2 (Apache-2.0)
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REVISION = '751bff37182d3f1213fa05d7196b954e230abad9'
const FILES = {
  'config.json': '7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7',
  'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
  'special_tokens_map.json': 'b6d346be366a7d1d48332dbc9fdf3bf8960b5d879522b7799ddba59e76237ee3',
  'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
}
const DEST = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models', 'Xenova', 'all-MiniLM-L6-v2')
const sha256 = (buf) => createHash('sha256').update(buf).digest('hex')

async function current(path) {
  try {
    return sha256(await readFile(path))
  } catch {
    return null
  }
}

let fetched = 0
for (const [name, expected] of Object.entries(FILES)) {
  const path = join(DEST, name)
  if ((await current(path)) === expected) continue
  const url = `https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/${REVISION}/${name}`
  let buf
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url)
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      buf = Buffer.from(await res.arrayBuffer())
      break
    } catch (err) {
      if (attempt >= 3) throw new Error(`Could not download ${name}: ${err.message}`)
      await new Promise((r) => setTimeout(r, 2000 * attempt))
    }
  }
  const got = sha256(buf)
  if (got !== expected) throw new Error(`Checksum mismatch for ${name}: expected ${expected}, got ${got}`)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(`${path}.part`, buf)
  await rename(`${path}.part`, path)
  fetched++
  console.log(`model: downloaded ${name} (${(buf.length / 1e6).toFixed(1)} MB)`)
}
console.log(fetched ? `model: ${fetched} file(s) downloaded and verified` : 'model: all files present and verified')
