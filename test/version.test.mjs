import assert from "node:assert/strict"
import { test } from "node:test"
import { compareVersions, fetchLatestVersion, normalizeVersion } from "../lib/version.mjs"

test("版本比较支持前导 v 和不同位数", () => {
  assert.equal(normalizeVersion("v4.2.0"), "4.2.0")
  assert.equal(normalizeVersion("4.2"), "")
  assert.equal(compareVersions("4.2.0", "3.18.2"), 1)
  assert.equal(compareVersions("4.2.0", "4.2.0"), 0)
})

test("从官方源码 package.json 读取最新客户端版本", async () => {
  const originalFetch = globalThis.fetch
  let requestedUrl = ""
  globalThis.fetch = async (url) => {
    requestedUrl = String(url)
    return { ok: true, json: async () => ({ version: "4.2.0" }) }
  }
  try {
    assert.deepEqual(await fetchLatestVersion({ source: "github" }), {
      version: "4.2.0",
      via: "raw.githubusercontent.com",
    })
    assert.equal(requestedUrl, "https://raw.githubusercontent.com/zai-org/ZCode/main/package.json")
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("拒绝官方版本文件中的无效版本", async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ version: "next" }) })
  try {
    await assert.rejects(fetchLatestVersion({ source: "github" }), /没有有效版本号/)
  } finally {
    globalThis.fetch = originalFetch
  }
})
