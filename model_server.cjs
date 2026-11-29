// model_server.cjs — standalone zhv3 AIGC detection server for the aigc-checker plugin.
// Usage: node model_server.cjs [port]   (default 8899)
// Endpoints:
//   GET  /health          -> { ok, loaded, stage, progress? }
//   POST /detect          -> body { text } -> { ai, human, ms, windows, maxAi, maxStart, maxEnd, segs, error? }
//   POST /download-model  -> starts downloading the ONNX model when it is missing
//
// Model location resolution:
//   1. AIGC_MODEL_DIR env var (explicit override; also the download target),
//   2. <plugin dir>/models/zhv3 (bundled development layout),
//   3. ~/.dsh/aigc-checker/models/zhv3 (user-wide cache; the download target
//      for published installs so the plugin package itself stays untouched).
// Download source: AIGC_DOWNLOAD_BASE env var (a GitHub Release directory URL,
// e.g. https://github.com/user/repo/releases/download/v1.0.0), else the
// default placeholder. Files fetched: model.onnx, model.onnx.data.
// Long texts are covered by sliding windows (WIN=508 tokens, <=12 windows),
// so the whole document is scored, not just the first 512 tokens.
const http = require('http')
const https = require('https')
const fs = require('fs')
const path = require('path')
const os = require('os')
const ort = require('onnxruntime-node')

const PORT = Number(process.argv[2] || 8899)
const WIN = 508
const MAX_WIN = 12
const DEFAULT_DOWNLOAD_BASE = 'https://github.com/zry-2008/dsh-aigc-checker/releases/download/v1.0.0'

function bundledModelDir() {
  return path.join(__dirname, 'models', 'zhv3')
}

function userModelDir() {
  return path.join(os.homedir(), '.dsh', 'aigc-checker', 'models', 'zhv3')
}

function resolveModelDir() {
  if (process.env.AIGC_MODEL_DIR) return process.env.AIGC_MODEL_DIR
  if (fs.existsSync(path.join(bundledModelDir(), 'model.onnx'))) return bundledModelDir()
  return userModelDir()
}

function downloadTargetDir() {
  return process.env.AIGC_MODEL_DIR || userModelDir()
}

// ---- tokenizer (BERT wordpiece, chinese char-level, with char offsets) ----
let vocab = null
let cls = 0, sep = 0, unk = 0

function loadVocab(dir) {
  const vocabLines = fs.readFileSync(path.join(dir, 'vocab.txt'), 'utf8').split('\n').map(s => s.trim()).filter(Boolean)
  vocab = new Map()
  vocabLines.forEach((w, i) => vocab.set(w, i))
  cls = vocab.get('[CLS]'); sep = vocab.get('[SEP]'); unk = vocab.get('[UNK]')
}

function tokenize(text) {
  const tokens = [], offsets = []
  const re = /[\u4e00-\u9fff]|[a-zA-Z]+|[0-9]+|[^\s]/g
  let m
  while ((m = re.exec(text))) {
    const raw = m[0], off = m.index
    if (/^[\u4e00-\u9fff]$/.test(raw)) { tokens.push(vocab.has(raw) ? raw : '[UNK]'); offsets.push(off); continue }
    if (/^[0-9]+$/.test(raw)) { tokens.push(vocab.has(raw) ? raw : '[UNK]'); offsets.push(off); continue }
    const word = raw.toLowerCase()
    if (vocab.has(word)) { tokens.push(word); offsets.push(off); continue }
    const subs = []
    let start = 0, failed = false
    while (start < word.length) {
      let end = word.length, found = null
      while (end > start) {
        const sub = (subs.length ? '##' : '') + word.slice(start, end)
        if (vocab.has(sub)) { found = sub; break }
        end--
      }
      if (!found) { failed = true; break }
      subs.push(found)
      start = end
    }
    if (failed) { tokens.push('[UNK]'); offsets.push(off) }
    else { for (const s of subs) { tokens.push(s); offsets.push(off) } }
  }
  return { tokens, offsets }
}

function encodeWindow(tokens, start, end) {
  const inputIds = [cls]
  for (let i = start; i < end; i++) inputIds.push(vocab.get(tokens[i]) ?? unk)
  inputIds.push(sep)
  const attn = new Array(inputIds.length).fill(1)
  while (inputIds.length < 512) { inputIds.push(0); attn.push(0) }
  return { inputIds, attn }
}

function windowPlan(n) {
  if (n <= WIN) return null
  const stride = Math.max(Math.floor(WIN / 2), Math.ceil((n - WIN) / (MAX_WIN - 1)))
  const starts = []
  for (let i = 0; i + WIN <= n; i += stride) starts.push(i)
  if (!starts.length || starts[starts.length - 1] + WIN < n) starts.push(Math.max(0, n - WIN))
  return starts
}

// ---- model lifecycle: lazy load + download-on-demand ----
const state = { stage: 'idle', file: '', received: 0, total: 0, error: '', dir: '' }
let session = null
let loading = null

function modelReady() {
  return fs.existsSync(path.join(resolveModelDir(), 'model.onnx'))
}

async function getSession() {
  if (session) return session
  if (loading) return loading
  loading = (async () => {
    const dir = resolveModelDir()
    state.dir = dir
    if (!modelReady()) {
      const err = new Error('model-not-ready')
      throw err
    }
    console.error('[model_server] loading zhv3 onnx from ' + dir + ' ...')
    loadVocab(dir)
    session = await ort.InferenceSession.create(path.join(dir, 'model.onnx'))
    console.error('[model_server] loaded')
    return session
  })().catch((e) => {
    loading = null
    throw e
  })
  return loading
}

function downloadFile(url, dest, onProgress) {
  return new Promise((resolve, reject) => {
    const tmp = dest + '.part'
    const mod = url.startsWith('https:') ? https : http
    const req = mod.get(url, { headers: { 'User-Agent': 'aigc-checker/1.0' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume()
        const next = new URL(res.headers.location, url).href
        downloadFile(next, dest, onProgress).then(resolve, reject)
        return
      }
      if (res.statusCode !== 200) {
        res.resume()
        reject(new Error('HTTP ' + res.statusCode))
        return
      }
      const total = Number(res.headers['content-length']) || 0
      let received = 0
      const out = fs.createWriteStream(tmp)
      res.on('data', (c) => { received += c.length; if (onProgress) onProgress(received, total) })
      res.pipe(out)
      out.on('finish', () => out.close(() => { fs.renameSync(tmp, dest); resolve() }))
      out.on('error', reject)
    })
    req.on('error', reject)
  })
}

async function downloadModel() {
  if (state.stage === 'downloading') return
  const dir = downloadTargetDir()
  fs.mkdirSync(dir, { recursive: true })
  const base = (process.env.AIGC_DOWNLOAD_BASE || DEFAULT_DOWNLOAD_BASE).replace(/\/$/, '')
  const files = ['model.onnx', 'model.onnx.data', 'vocab.txt']
  state.stage = 'downloading'
  state.error = ''
  state.dir = dir
  try {
    for (const file of files) {
      state.file = file
      state.received = 0
      state.total = 0
      await downloadFile(base + '/' + file, path.join(dir, file), (received, total) => {
        state.received = received
        state.total = total
      })
    }
    state.stage = 'ready'
    state.file = ''
  } catch (e) {
    state.stage = 'failed'
    state.error = String(e && e.message || e)
    console.error('[model_server] download failed: ' + state.error)
  }
}

async function runWindow(inputIds, attn) {
  const s = await getSession()
  const feeds = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(inputIds, x => BigInt(x)), [1, 512]),
    attention_mask: new ort.Tensor('int64', BigInt64Array.from(attn, x => BigInt(x)), [1, 512]),
    token_type_ids: new ort.Tensor('int64', new BigInt64Array(512), [1, 512]),
  }
  const res = await s.run(feeds)
  const logits = res.logits.data
  const e0 = Math.exp(logits[0]), e1 = Math.exp(logits[1])
  return e1 / (e0 + e1)
}

async function detect(text) {
  await getSession()
  const { tokens, offsets } = tokenize(text)
  const n = tokens.length
  const plan = windowPlan(n)
  const segs = []
  let totalAi = 0, maxAi = -1, maxStart = 0, maxEnd = text.length
  const t0 = Date.now()
  if (!plan) {
    const { inputIds, attn } = encodeWindow(tokens, 0, n)
    const p = await runWindow(inputIds, attn)
    const ai = +(p * 100).toFixed(1)
    segs.push({ start: 0, end: text.length, ai, human: +(100 - ai).toFixed(1) })
    totalAi = ai; maxAi = ai
  } else {
    for (const start of plan) {
      const end = Math.min(start + WIN, n)
      const { inputIds, attn } = encodeWindow(tokens, start, end)
      const p = await runWindow(inputIds, attn)
      const ai = +(p * 100).toFixed(1)
      const charStart = offsets[start] ?? 0
      const charEnd = end < n ? (offsets[end] ?? text.length) : text.length
      segs.push({ start: charStart, end: charEnd, ai, human: +(100 - ai).toFixed(1) })
      totalAi += ai
      if (ai > maxAi) { maxAi = ai; maxStart = charStart; maxEnd = charEnd }
    }
  }
  const ms = Date.now() - t0
  const ai = +(totalAi / segs.length).toFixed(1)
  return { ai, human: +(100 - ai).toFixed(1), ms, windows: segs.length, maxAi, maxStart, maxEnd, segs }
}

function healthPayload() {
  if (session) return { ok: true, loaded: true }
  if (state.stage === 'downloading') {
    const pct = state.total > 0 ? Math.round(state.received / state.total * 100) : null
    return { ok: false, loaded: false, stage: 'downloading', file: state.file, received: state.received, total: state.total, pct }
  }
  if (state.stage === 'failed') return { ok: false, loaded: false, stage: 'failed', error: state.error }
  if (state.stage === 'ready') return { ok: false, loaded: false, stage: 'ready' }
  if (!modelReady()) return { ok: false, loaded: false, stage: 'missing', dir: resolveModelDir() }
  return { ok: false, loaded: false, stage: 'loading' }
}

function send(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(payload))
}

const server = http.createServer(async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
  if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return }
  if (req.method === 'GET' && req.url.startsWith('/health')) {
    send(res, 200, healthPayload())
    return
  }
  if (req.method === 'POST' && req.url.startsWith('/download-model')) {
    if (session) { send(res, 200, { ok: true, already: true }); return }
    if (state.stage !== 'downloading') downloadModel()
    send(res, 200, { ok: true, ...healthPayload() })
    return
  }
  if (req.method === 'POST' && req.url.startsWith('/detect')) {
    let body = ''
    req.on('data', c => { body += c; if (body.length > 2e6) req.destroy() })
    req.on('end', async () => {
      try {
        const { text } = JSON.parse(body)
        if (!text || typeof text !== 'string') throw new Error('missing text')
        const r = await detect(text.slice(0, 50000))
        send(res, 200, r)
      } catch (e) {
        const msg = String(e && e.message || e)
        if (msg === 'model-not-ready') {
          send(res, 200, { error: 'model-not-ready', ...healthPayload() })
        } else {
          send(res, 500, { error: msg })
        }
      }
    })
    return
  }
  res.writeHead(404); res.end('not found')
})

server.listen(PORT, '127.0.0.1', () => {
  console.error('[model_server] listening on 127.0.0.1:' + PORT)
})
