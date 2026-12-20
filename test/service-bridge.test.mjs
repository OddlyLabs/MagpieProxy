import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { test } from "node:test"
import { runInNewContext } from "node:vm"

test("service bridge reuses a tagged snapshot and applies fresh heartbeat timestamps", async () => {
  const source = readFileSync(new URL("../page/service-bridge.js", import.meta.url), "utf8")
  const responses = [
    new Response(JSON.stringify({ ok: true, service: "magpie-zcode-egress", port: 3468, snapshot: { updated: 100, lastPageSeen: 10 } }), { headers: { ETag: 'W/"first"' } }),
    new Response(null, { status: 304, headers: { "X-Snapshot-Updated": "200", "X-Snapshot-Last-Page-Seen": "20" } }),
    new Response(JSON.stringify({ ok: true, service: "magpie-zcode-egress", port: 3468, snapshot: { updated: 300, lastPageSeen: 30 } }), { headers: { ETag: 'W/"next"' } }),
    new Response(null, { status: 304, headers: { "X-Snapshot-Updated": "400", "X-Snapshot-Last-Page-Seen": "40" } }),
  ]
  const requests = []
  const context = {
    document: {
      querySelector: () => ({ content: "synthetic-token" }),
      documentElement: { dataset: {}, style: { setProperty() {} } },
    },
    location: { hash: "", href: "http://127.0.0.1:3468/" },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    fetch: async (url, options) => { requests.push({ url: String(url), headers: options.headers }); return responses.shift() },
    AbortSignal, URL, Math, Response, setTimeout,
  }
  context.window = context
  context.parent = context
  runInNewContext(source, context)

  const first = await context.EgressService.readSnapshot()
  assert.equal(first.snapshot.updated, 100)
  const cached = await context.EgressService.readSnapshot()
  assert.equal(cached.snapshot.updated, 200)
  assert.equal(cached.snapshot.lastPageSeen, 20)
  assert.equal(requests[1].headers["If-None-Match"], 'W/"first"')
  const changed = await context.EgressService.readSnapshot()
  assert.equal(changed.snapshot.updated, 300)
  assert.equal(requests[2].headers["If-None-Match"], 'W/"first"')
  assert.equal((await context.EgressService.readSnapshot()).snapshot.updated, 400)
  assert.equal(requests[3].headers["If-None-Match"], 'W/"next"')
})

test("service bridge surfaces HTTP status on non-JSON errors and ignores stale out-of-order reads", async () => {
  const source = readFileSync(new URL("../page/service-bridge.js", import.meta.url), "utf8")
  const deferred = []
  let mode = "race"
  const context = {
    document: {
      querySelector: () => ({ content: "synthetic-token" }),
      documentElement: { dataset: {}, style: { setProperty() {} } },
    },
    location: { hash: "", href: "http://127.0.0.1:3468/" },
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    fetch: () => {
      if (mode === "html-error") return Promise.resolve(new Response("<html>502 Bad Gateway</html>", { status: 502, headers: { "Content-Type": "text/html" } }))
      return new Promise((resolve) => deferred.push(resolve))
    },
    AbortSignal, URL, Math, Response, setTimeout,
  }
  context.window = context
  context.parent = context
  runInNewContext(source, context)

  const first = context.EgressService.readSnapshot()
  const second = context.EgressService.readSnapshot()
  // 第二个请求先返回（新数据），第一个请求后返回（旧数据）不能覆盖缓存
  deferred[1](new Response(JSON.stringify({ ok: true, service: "magpie-zcode-egress", port: 3468, snapshot: { updated: 999 } }), { headers: { ETag: 'W/"new"' } }))
  assert.equal((await second).snapshot.updated, 999)
  deferred[0](new Response(JSON.stringify({ ok: true, service: "magpie-zcode-egress", port: 3468, snapshot: { updated: 111 } }), { headers: { ETag: 'W/"old"' } }))
  assert.equal((await first).snapshot.updated, 999)

  mode = "html-error"
  await assert.rejects(context.EgressService.readSnapshot(), /HTTP 502/)
})
