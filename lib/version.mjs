// ZCode 客户端版本号：本地目录 + 远端（github / mirror）取较大者。
// 活动投递会按 X-ZCode-App-Version 过滤；GitHub tag 可能滞后于客户端发行，
// 因此从官方源码 package.json 读取当前版本，而不是只查 tags。
import { readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const VERSION_PATH = "https://raw.githubusercontent.com/zai-org/ZCode/main/package.json"
const MIRRORS = ["https://gh-proxy.com/", "https://gh.ddlc.top/"]

export const VERSION_SOURCES = ["local", "github", "mirror"]

export const normalizeVersion = (v) => {
  const s = String(v ?? "").trim().replace(/^v/i, "")
  return /^\d+\.\d+\.\d+$/.test(s) ? s : ""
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
  return process.env.ZCODE_EGRESS_APP_VERSION || "4.2.0"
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
  const bases = source === "mirror" ? MIRRORS : [""]
  const errors = []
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
