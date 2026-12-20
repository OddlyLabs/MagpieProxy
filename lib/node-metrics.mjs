import { createHash } from "node:crypto"
import { readFileSync, statSync } from "node:fs"
import { isIP } from "node:net"
import { join } from "node:path"
import { dataDir } from "./store.mjs"
import { writeJsonAtomic } from "./files.mjs"

export const NODE_TEST_TARGET = "https://zcode.z.ai/api/v1/zcode-plan/anthropic/v1/messages"
export const NODE_TEST_TTL = 60 * 60_000
const path = () => join(dataDir(), "node-tests.json")
let nodeTestsCache = { key: null, value: null }
const canonicalJson = (value) => {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return "[" + value.map((item) => item === undefined ? "null" : canonicalJson(item)).join(",") + "]"
  const keys = Object.keys(value).sort()
  let out = "{", first = true
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i], v = value[key]
    if (v === undefined) continue
    if (!first) out += ","
    first = false
    out += JSON.stringify(key) + ":" + canonicalJson(v)
  }
  return out + "}"
}
export const nodeFingerprint = (node) => createHash("sha256").update(canonicalJson(node)).digest("hex").slice(0, 24)
export const loadNodeTests = () => {
  const file = path()
  let stat
  try { stat = statSync(file) } catch { return {} }
  const key = `${file}|${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
  if (nodeTestsCache.key === key) return nodeTestsCache.value
  let value
  try { value = JSON.parse(readFileSync(file, "utf8")).nodes || {} } catch { return {} }
  nodeTestsCache = { key, value }
  return value
}
const milliseconds = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.round(value * 1000) : null

// Store measurements, never proxy credentials or invented fallback latencies.
export function recordNodeTests(proxies, results, { source = "manual", checkedAt = Date.now() } = {}) {
  const definitions = new Map(proxies.map((node) => [node.name, node])), records = Object.assign(Object.create(null), loadNodeTests())
  const fpCache = new Map()
  const fpOf = (name) => {
    let fp = fpCache.get(name)
    if (fp === undefined) {
      const proxy = definitions.get(name)
      fp = proxy ? nodeFingerprint(proxy) : null
      fpCache.set(name, fp)
    }
    return fp
  }
  for (const result of results) {
    const proxy = definitions.get(result.node)
    if (!proxy) continue
    const code = /^\d{3}$/.test(result.code || "") ? result.code : null
    const tlsMs = milliseconds(result.tls), totalMs = milliseconds(result.total)
    const ip = isIP(String(result.ip || "")) ? result.ip : null
    records[result.node] = {
      fingerprint: fpOf(result.node), checkedAt, source, target: NODE_TEST_TARGET,
      ip, code, tlsMs, totalMs,
      status: code === "405" ? "blocked" : code && code !== "000" ? "reachable" : tlsMs !== null ? "tls-only" : ip ? "ip-only" : "failed",
    }
  }
  const retained = Object.entries(records).filter(([name, record]) => definitions.has(name) && record.fingerprint === fpOf(name))
    .sort((a, b) => b[1].checkedAt - a[1].checkedAt).slice(0, 5000)
  const nodes = Object.fromEntries(retained)
  writeJsonAtomic(path(), { version: 1, nodes }, { compact: true })
  nodeTestsCache = { key: null, value: null }
  return nodes
}

export function nodeInsights(nodes, records = loadNodeTests()) {
  return nodes.map((node) => {
    const record = records[node.name]
    return { ...node, test: record?.fingerprint === node.fingerprint ? record : null }
  })
}
