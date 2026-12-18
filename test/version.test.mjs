import assert from "node:assert/strict"
import { test } from "node:test"
import { compareVersions, fetchLatestVersion, normalizeVersion, parseManifestVersion } from "../lib/version.mjs"

test("版本比较支持前导 v 和不同位数", () => {
  assert.equal(normalizeVersion("v4.2.1"), "4.2.1")
  assert.equal(normalizeVersion("4.2"), "")
  assert.equal(parseManifestVersion("version: 4.2.1\npath: https://cdn.example/a.exe\n"), "4.2.1")
  assert.equal(compareVersions("4.2.1", "4.2.0"), 1)
  assert.equal(compareVersions("4.2.0", "3.18.2"), 1)
  assert.equal(compareVersions("4.2.1", "4.2.1"), 0)
})

test("优先从 ZCode 官方发行更新 manifest 读取实时最新版本", async () => {
  const originalFetch = globalThis.fetch
  const requestedUrls = []
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url))
    return { ok: true, text: async () => "version: 4.2.1\nreleaseName: Release v4.2.1\n" }
  }
  try {
    assert.deepEqual(await fetchLatestVersion({ source: "github" }), {
      version: "4.2.1",
      via: "zcode.z.ai",
    })
    assert.equal(requestedUrls.length, 1)
    assert.equal(requestedUrls[0], "https://zcode.z.ai/api/v1/releases/electron/manifest?platform=windows-x86_64&channel=1")
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("官方发行 manifest 不可用时回退到官方源码 package.json", async () => {
  const originalFetch = globalThis.fetch
  const requestedUrls = []
  globalThis.fetch = async (url) => {
    requestedUrls.push(String(url))
    if (String(url).includes("zcode.z.ai")) return { ok: false, status: 503 }
    return { ok: true, json: async () => ({ version: "4.2.0" }) }
  }
  try {
    assert.deepEqual(await fetchLatestVersion({ source: "github" }), {
      version: "4.2.0",
      via: "raw.githubusercontent.com",
    })
    assert.equal(requestedUrls[1], "https://raw.githubusercontent.com/zai-org/ZCode/main/package.json")
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("拒绝官方版本文件中的无效版本", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    if (String(url).includes("zcode.z.ai")) return { ok: true, text: async () => "version: next\n" }
    return { ok: true, json: async () => ({ version: "next" }) }
  }
  try {
    await assert.rejects(fetchLatestVersion({ source: "github" }), /没有有效版本号/)
  } finally {
    globalThis.fetch = originalFetch
  }
})
