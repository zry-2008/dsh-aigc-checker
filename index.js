/**
 * Host half of the AI-style checker.
 *
 * The scoring panel runs fully in the browser. The Host side only makes sure
 * the zhv3 ONNX detection server is alive: it probes 127.0.0.1:8899 and, when
 * the port is silent, spawns `model_server.cjs` with a working Node runtime.
 * If the server cannot start, the panel degrades to the statistical score
 * and says so; nothing crashes.
 */
import { spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'

const PORT = 8899
const SERVER_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'model_server.cjs')

/** A runtime node executable, if DSH exposes one. */
const DSH_RUNTIME_NODE = process.env.DSH_RUNTIME_NODE

/** Electron's own binary as a Node runtime: always present on the host machine. */
const ELECTRON_EXECUTABLE = process.execPath

/** Node executables that ship inside the user-level dsh runtime directories. */
function runtimeNodeCandidates() {
  const base = path.join(os.homedir(), '.dsh', 'dsh-runtimes')
  let names = []
  try {
    names = readdirSync(base)
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    const candidate = path.join(base, name, 'dependencies', 'node', 'bin', 'node.exe')
    if (existsSync(candidate)) out.push(candidate)
  }
  return out
}

/**
 * Ordered fallback chain for a Node interpreter that can load
 * onnxruntime-node's N-API binaries:
 *  1. `AIGC_NODE` environment override,
 *  2. the node binary DSH hands to plugins,
 *  3. node executables inside user-level dsh runtimes,
 *  4. Electron itself with ELECTRON_RUN_AS_NODE (N-API stays ABI-stable),
 *  5. `node` on PATH.
 */
function resolveNode() {
  const candidates = [
    process.env.AIGC_NODE,
    DSH_RUNTIME_NODE,
    ...runtimeNodeCandidates(),
    ELECTRON_EXECUTABLE,
    'node',
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (candidate === ELECTRON_EXECUTABLE) return { bin: candidate, electronAsNode: true }
    if (candidate === 'node') return { bin: candidate, electronAsNode: false }
    if (existsSync(candidate)) return { bin: candidate, electronAsNode: false }
  }
  return null
}

function spawnServer(node) {
  const args = [SERVER_SCRIPT, String(PORT)]
  if (node.electronAsNode) {
    return spawn(node.bin, args, {
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
  }
  return spawn(node.bin, args, { stdio: 'ignore', windowsHide: true })
}

function health() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:' + PORT + '/health', { timeout: 1500 }, (res) => {
      res.resume()
      resolve(true)
    })
    req.on('error', () => resolve(false))
    req.on('timeout', () => { req.destroy(); resolve(false) })
  })
}

export function apply() {
  let child = null
  let disposed = false

  ;(async () => {
    const up = await health()
    if (up || disposed) return
    const node = resolveNode()
    if (!node) return
    child = spawnServer(node)
    child.on('error', () => { child = null })
    child.on('exit', () => { if (!disposed) child = null })
  })()

  return () => {
    disposed = true
    if (child) child.kill()
  }
}
