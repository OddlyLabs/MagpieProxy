import assert from "node:assert/strict"
import { test } from "node:test"
import { createServer } from "node:http"
import { spawn } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { reloadConfig, spawnMihomo, stopBinary, readKernelPid, pidAlive, ensureKernel } from "../lib/mihomo.mjs"

test("binary reload uses the native configuration path, including Chinese and spaces", async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), "出口 内核-")), paths = []
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  writeFileSync(join(baseDir, "backend.json"), '{"backend":"binary"}')
  const server = createServer((req, res) => {
    let body = ""; req.on("data", (chunk) => { body += chunk }); req.on("end", () => { paths.push(JSON.parse(body).path); res.writeHead(204); res.end() })
  })
  const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)))
  t.after(() => { server.closeAllConnections(); server.close() })
  for (const name of ["zcode-egress", "zcode-probe"]) assert.equal(await reloadConfig(`http://127.0.0.1:${port}`, name, "/root/.config/mihomo/config.yaml", { baseDir }), true)
  assert.deepEqual(paths, [join(baseDir, "config", "config.yaml"), join(baseDir, "probe-config", "config.yaml")])
})
test("missing kernel is a caught startup error and does not publish a bogus PID", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "egress-no-kernel-")); mkdirSync(join(root, "config"))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  await assert.rejects(spawnMihomo(root, "egress"), /ENOENT/)
  assert.equal(existsSync(join(root, "egress.pid")), false)
})

// 重复拉起内核是「重启后连不上」的根因：pid 文件里的进程还活着就不能再 spawn 一个。
test("pidAlive / readKernelPid 认得出活着的和写坏的 pid", async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), "egress-pid-"))
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
  t.after(() => { try { child.kill("SIGKILL") } catch {} rmSync(baseDir, { recursive: true, force: true }) })
  writeFileSync(join(baseDir, "egress.pid"), String(child.pid))
  assert.equal(readKernelPid(baseDir, "egress"), child.pid)
  assert.equal(pidAlive(child.pid), true)
  assert.equal(pidAlive(0), false)
  assert.equal(pidAlive(2147480000), false)
  writeFileSync(join(baseDir, "probe.pid"), "not-a-pid")
  assert.equal(readKernelPid(baseDir, "probe"), null)
})

test("stopBinary 真的把内核结束掉，否则新内核会撞端口", async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), "egress-stop-"))
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" })
  t.after(() => { try { child.kill("SIGKILL") } catch {} rmSync(baseDir, { recursive: true, force: true }) })
  writeFileSync(join(baseDir, "egress.pid"), String(child.pid))
  assert.equal(await stopBinary("egress", baseDir), true)
  assert.equal(pidAlive(child.pid), false)
  assert.equal(existsSync(join(baseDir, "egress.pid")), false)
  // 重复调用不报错：pid 已经没了
  assert.equal(await stopBinary("egress", baseDir), true)
})

// 2026-12「重启后连不上」回归：内核只是慢，不能再拉起第二个。
test("内核进程活着、API 只是慢：等它起来，不 spawn 第二个", async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), "egress-slow-"))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  writeFileSync(join(baseDir, "egress.pid"), String(process.pid))
  let spawned = 0, waits = 0
  await ensureKernel(baseDir, "egress", "127.0.0.1:19093", () => {}, {
    pidAlive: () => true,
    readPid: () => process.pid,
    spawn: async () => { spawned++; return 1 },
    stop: async () => {},
    // 前两次探测超时（慢），第三次应答
    waitApi: async () => (++waits >= 3),
  })
  assert.equal(spawned, 0, "慢启动不等于没启动，不能重复拉起")
})

// 并发启动（后台重启 + 任务 + 面板重连同时来）只能有一个 spawn。
test("两个调用同时 ensureKernel，只拉起一个内核", async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), "egress-race-"))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  let spawned = 0, up = false
  // 模拟真实 waitApi：轮询到超时为止（上限压到 3 秒，别让测试跑太久）
  const waitApi = async (_api, ms) => {
    const t0 = Date.now(), limit = Math.min(ms, 3000)
    while (Date.now() - t0 < limit) { if (up) return true; await new Promise((r) => setTimeout(r, 10)) }
    return up
  }
  const io = {
    pidAlive: () => false,
    readPid: () => null,
    waitApi,
    stop: async () => {},
    spawn: async () => { spawned++; setTimeout(() => { up = true }, 300); return 1 },
  }
  await Promise.all([
    ensureKernel(baseDir, "egress", "127.0.0.1:19093", () => {}, io),
    ensureKernel(baseDir, "egress", "127.0.0.1:19093", () => {}, io),
  ])
  assert.equal(spawned, 1, "启动锁保证只 spawn 一次")
})

test("拉起后一直不应答：结束这个进程并报错，不留孤儿", async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), "egress-dead-"))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  let spawned = 0, stopped = 0
  await assert.rejects(ensureKernel(baseDir, "egress", "127.0.0.1:19093", () => {}, {
    pidAlive: () => false,
    readPid: () => null,
    waitApi: async () => false,
    spawn: async () => { spawned++; return 1 },
    stop: async () => { stopped++ },
  }), /启动失败/)
  assert.equal(spawned, 1)
  assert.equal(stopped, 1, "起不来必须清掉，别留成孤儿")
})
