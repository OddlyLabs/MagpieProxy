import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { tmpdir } from "node:os"

const root = mkdtempSync(join(tmpdir(), "provider-identities-"))
const magpie = join(root, "magpie")
mkdirSync(magpie, { recursive: true })
const previous = process.env.ZCODE_EGRESS_MAGPIE_DIR
process.env.ZCODE_EGRESS_MAGPIE_DIR = magpie
writeFileSync(join(magpie, "providers.json"), JSON.stringify({ providers: [{
  id: "codex", name: "Codex", accountProxies: {
    "Alice@example.com · Team": "socks5://127.0.0.1:17901",
    "alice@example.com · team": "socks5://127.0.0.1:17902",
  }, accountNames: { "Alice@example.com · Team": "Team" },
}] }))
writeFileSync(join(magpie, "logins.json"), "[]")
const { accountIdentityKey, listProviders } = await import("../lib/providers.mjs")

test.after(() => {
  if (previous === undefined) delete process.env.ZCODE_EGRESS_MAGPIE_DIR
  else process.env.ZCODE_EGRESS_MAGPIE_DIR = previous
  rmSync(root, { recursive: true, force: true })
})

test("team account identifiers differing only by case and whitespace are one account", () => {
  assert.equal(accountIdentityKey(" Alice@example.com · Team "), "alice@example.com · team")
  const provider = listProviders()[0]
  assert.equal(provider.accounts.length, 1)
  assert.equal(provider.accounts[0].id, "alice@example.com · team")
  assert.deepEqual(provider.accounts[0].aliases.sort(), ["Alice@example.com · Team", "alice@example.com · team"])
  assert.equal(provider.proxies[provider.accounts[0].id], "socks5://127.0.0.1:17902")
})
