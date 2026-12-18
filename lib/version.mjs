// ZCode 客户端版本号：本地目录 + 远端（官方发行 manifest 优先，回退 GitHub / mirror）取较大者。
// 活动投递会按 X-ZCode-App-Version 过滤；官方源码仓库同步可能滞后于线上发行，
// 因此优先从官方 Electron 更新 manifest 读取实时版本，失败时回退到源码 package.json。
import { readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const MANIFEST_URL = "https://zcode.z.ai/api/v1/releases/electron/manifest?platform=windows-x86_64&channel=1"
const VERSION_PATH = "https://raw.githubusercontent.com/zai-org/ZCode/main/package.json"
const MIRRORS = ["https://gh-proxy.com/", "https://gh.ddlc.top/"]

export const VERSION_SOURCES = ["local", "github", "mirror"]

export const normalizeVersion = (v) => {
  const s = String(v ?? "").trim().replace(/^v/i, "")
  return /^\d+\.\d+\.\d+$/.test(s) ? s : ""
}

export const parseManifestVersion = (text) => {
  const m = /^\s*version:\s*["']?v?(\d+\.\d+\.\d+)["']?\s*$/m.exec(String(text ?? ""))
  return m ? normalizeVersion(m[1]) : ""
}

export const compareVersions = (a, b) => {
  const pa = (normalizeVersion(a) || "0.0.0").split(".").map(Number)
  const pb = (normalizeVersion(b) || "0.0.0").split(".").map(Number)
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] || 0) - (pb[i] || 0)
    if (d) return d
  }
  return 0
}

const detectLocal = () => {
  try {
    const root = join(homedir(), ".zcode", "v2", "runtime", "provider")
    for (const plat of readdirSync(root)) {
      const versions = readdirSync(join(root, plat))
        .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      if (versions.length) return versions[versions.length - 1]
    }
  } catch {}
  return process.env.ZCODE_EGRESS_APP_VERSION || "4.2.1"
}

let remote = { version: "", via: "", error: "", at: 0 }
export const noteRemoteVersion = ({ version, via = "", error = "" } = {}) => {
  const v = normalizeVersion(version)
  remote = {
    version: v && compareVersions(v, remote.version) >= 0 ? v : remote.version,
    via: via || remote.via,
    error,
    at: Date.now(),
  }
  versionCache = { at: 0, value: "" }
}
export const remoteVersionInfo = () => ({ ...remote })

let versionCache = { at: 0, value: "" }
export const appVersion = () => {
  if (!versionCache.value || Date.now() - versionCache.at > 5_000) {
    const local = detectLocal()
    versionCache = { at: Date.now(), value: compareVersions(remote.version, local) > 0 ? remote.version : local }
  }
  return versionCache.value
}

export const fetchLatestVersion = async ({ source = "github", timeoutMs = 8000 } = {}) => {
  const errors = []
  try {
    const res = await fetch(MANIFEST_URL, {
      headers: { Accept: "application/x-yaml,text/yaml,text/plain,*/*", "User-Agent": "magpie-zcode-egress" },
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const version = parseManifestVersion(await res.text())
    if (!version) throw new Error("官方发行 manifest 没有有效版本号")
    return { version, via: "zcode.z.ai" }
  } catch (e) {
    errors.push(`zcode.z.ai: ${String(e?.message ?? e).slice(0, 60)}`)
  }
  const bases = source === "mirror" ? MIRRORS : [""]
  for (const base of bases) {
    const url = base ? base + VERSION_PATH : VERSION_PATH
    try {
      const res = await fetch(url, {
        headers: { Accept: "application/json", "User-Agent": "magpie-zcode-egress" },
        signal: AbortSignal.timeout(timeoutMs),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.json().catch(() => null)
      const version = normalizeVersion(body?.version)
      if (!version) throw new Error("官方 package.json 没有有效版本号")
      return { version, via: base ? new URL(base).host : "raw.githubusercontent.com" }
    } catch (e) {
      errors.push(`${base ? new URL(base).host : "raw.githubusercontent.com"}: ${String(e?.message ?? e).slice(0, 60)}`)
    }
  }
  throw new Error(errors.join(" | "))
}

export const ensureFreshRemoteVersion = async ({ source = "github", maxAgeMs = 30 * 60_000, timeoutMs = 6000 } = {}) => {
  if (source === "local") return appVersion()
  if (remote.at && !remote.error && Date.now() - remote.at < maxAgeMs) return appVersion()
  try {
    const result = await fetchLatestVersion({ source, timeoutMs })
    noteRemoteVersion(result)
  } catch (e) {
    noteRemoteVersion({ error: String(e?.message ?? e).slice(0, 120) })
  }
  return appVersion()
}
