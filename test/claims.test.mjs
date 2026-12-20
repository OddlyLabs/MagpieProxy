// claimKey 与 claimRound 单测（名额机制已随一号一 IP 设计移除）：node --test test/claims.test.mjs
import { claimKey, claimRound, heldPlanIds, stableDeviceId } from "../lib/claims.mjs"
import assert from "node:assert/strict"
import { test } from "node:test"

const eq = (a, b, label) => test(label, () => assert.equal(a, b))

eq(claimKey("zcode-v3-start-plan-1112"), "1112|", "基础批次")
eq(claimKey("zcode-v3-start-plan-1112-wk"), "1112|wk", "周末批次")
eq(claimKey("zcode-v3-start-plan-1112-1"), "1112|", "entitlement 尾巴")
eq(claimKey("other-plan"), "other-plan", "未知 id 原样")

test("heldPlanIds 忽略已过期或到期的历史计划", () => {
  const held = heldPlanIds({
    data: {
      server_time: 1000,
      plans: [
        { plan_id: "active-plan", status: "active", ends_at: 2000 },
        { plan_id: "expired-status", status: "expired", ends_at: 2000 },
        { plan_id: "past-end", status: "active", ends_at: 999 },
        { plan_id: "no-end", status: "active" },
      ],
    },
  }, 1_000_000)
  assert.deepEqual([...held].sort(), ["active-plan", "no-end"])
})

test("stableDeviceId 为缺少设备 ID 的账号生成稳定的 UUID", () => {
  const a1 = stableDeviceId("a@example.com")
  const a2 = stableDeviceId("a@example.com")
  const b = stableDeviceId("b@example.com")
  assert.match(a1, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  assert.equal(a1, a2)
  assert.notEqual(a1, b)
})

test("claimRound 先报活再拉取活动、忽略过期计划、支持字符串返回码并回执 confirm", async () => {
  const calls = []
  let savedDaily = null
  const added = []
  const now = Date.UTC(2026, 11, 18, 13, 0, 5) // 2026-12-18 21:00:05 BJ
  const res = await claimRound({
    cfg: { versionSource: "github" },
    deps: {
      now: () => now,
      ensureFreshRemoteVersion: async () => { calls.push("version"); return "4.2.1" },
      appVersion: () => "4.2.1",
      buildRoster: () => [{ email: "u1@example.com", alias: "01", jwt: "tok", device: "", proxy: "socks5://127.0.0.1:17901", port: 17901, subject: "sub-1" }],
      loadDaily: () => ({}),
      saveDaily: (d) => { savedDaily = structuredClone(d) },
      loadRecords: () => added,
      addRecords: (r) => { added.push(...r); return added },
      reportActivation: async (acc) => { calls.push(["activate", acc.device]); return [] },
      balance: async (acc) => {
        calls.push(["balance", acc.device])
        return { http: 200, code: 0, data: { server_time: 1000, plans: [{ plan_id: "zcode-v3-start-plan-1218-wk", status: "expired", ends_at: 900 }] } }
      },
      touch: async (acc) => {
        calls.push(["touch", acc.device])
        return {
          http: 200, code: 0,
          data: {
            deliveries: [{
              campaign_id: "camp-1218",
              resource_position: "popup",
              popup: {
                title: { format: "plaintext", content: "ZCode 周末礼包" },
                buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: "zcode-v3-start-plan-1218-wk" } } }],
              },
            }],
          },
        }
      },
      captchaConfig: async (acc) => { calls.push(["captchaCfg", acc.device]); return { enabled: true, region: "cn", prefix: "p", sceneId: "s" } },
      attestation: async (_cfg, opts) => { calls.push(["attestation", opts.proxy]); return { param: "ok-param", region: "cn" } },
      claim: async (acc, planId, att) => {
        calls.push(["claim", acc.device, planId, att?.param])
        return { http: 200, code: "0", msg: "", message: "", data: { plan: { plan_id: planId } } }
      },
      reportMarketingAction: async (acc, campaignId, action) => {
        calls.push(["confirm", acc.device, campaignId, action])
        return { ok: true, code: 0, msg: "" }
      },
    },
  })

  assert.equal(res.claimed, 1)
  assert.equal(res.failed, 0)
  assert.equal(res.records[0].status, "claimed")
  assert.equal(res.records[0].planName, "ZCode 周末礼包")
  assert.equal(calls[0], "version")
  assert.equal(calls[1][0], "activate")
  assert.equal(calls[2][0], "balance")
  assert.equal(calls[3][0], "touch")
  const dev = calls[1][1]
  assert.ok(calls.slice(1).filter((c) => c[0] !== "attestation").every((c) => c[1] === dev), "同一账号整轮使用一致的 device_mid")
  assert.deepEqual(calls.at(-1), ["confirm", dev, "camp-1218", "confirm"])
  assert.ok(savedDaily["2026-12-18"]["u1@example.com"]["1218|wk"])
})

test("claimRound 支持关闭验证码直领、区分已持有计划与无投递、透出 data.message 与 401 快速失败", async () => {
  const daily = {}
  const records = []
  let attestationCalls = 0
  const res = await claimRound({
    cfg: { versionSource: "local" },
    deps: {
      now: () => Date.UTC(2026, 11, 18, 13, 0, 0),
      ensureFreshRemoteVersion: async () => "4.2.1",
      appVersion: () => "4.2.1",
      buildRoster: () => [
        { email: "nocap@example.com", jwt: "t1", device: "d1", proxy: "socks5://127.0.0.1:17901", port: 17901, subject: "s1" },
        { email: "held@example.com", jwt: "t2", device: "d2", proxy: "socks5://127.0.0.1:17902", port: 17902, subject: "s2" },
        { email: "expired@example.com", jwt: "t3", device: "d3", proxy: "socks5://127.0.0.1:17903", port: 17903, subject: "s3" },
        { email: "busy@example.com", jwt: "t4", device: "d4", proxy: "socks5://127.0.0.1:17904", port: 17904, subject: "s4" },
      ],
      loadDaily: () => daily,
      saveDaily: () => {},
      loadRecords: () => records,
      addRecords: (r) => { records.push(...r); return records },
      reportActivation: async () => [],
      balance: async (acc) => {
        if (acc.device === "d2") return { http: 200, code: 0, data: { server_time: 1000, plans: [{ plan_id: "plan-1", status: "active", ends_at: 9999 }] } }
        if (acc.device === "d3") return { http: 401, code: 401, msg: "unauthorized" }
        return { http: 200, code: 0, data: { server_time: 1000, plans: [] } }
      },
      touch: async () => ({
        http: 200, code: 0,
        data: { deliveries: [{ campaign_id: "c1", popup: { buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: "plan-1" } } }] } }] },
      }),
      captchaConfig: async () => ({ enabled: false, region: "", prefix: "", sceneId: "" }),
      attestation: async () => { attestationCalls++; return { param: "x" } },
      claim: async (acc) => {
        if (acc.device === "d4") return { http: 200, code: "1004", msg: "", message: "本批次已领完" }
        return { http: 200, code: 0, msg: "", message: "", data: { plan: { plan_id: "plan-1" } } }
      },
      reportMarketingAction: async () => ({ ok: true, code: 0, msg: "" }),
    },
  })

  assert.equal(attestationCalls, 0)
  assert.equal(res.claimed, 1)
  assert.equal(res.failed, 2)
  assert.equal(res.records.find((r) => r.email === "held@example.com").status, "settled")
  assert.match(res.records.find((r) => r.email === "held@example.com").reason, /已持有/)
  assert.match(res.records.find((r) => r.email === "expired@example.com").reason, /401/)
  assert.match(res.records.find((r) => r.email === "busy@example.com").reason, /本批次已领完/)
})

test("claimRound 并发请求网络但串行化验证码浏览器并保持记录顺序稳定", async () => {
  let activeAttestation = 0, maxAttestation = 0
  let activeBalance = 0, maxBalance = 0
  const pause = (ms) => new Promise((r) => setTimeout(r, ms))
  const res = await claimRound({
    cfg: { versionSource: "local" },
    deps: {
      concurrency: 3,
      now: () => Date.UTC(2026, 11, 18, 13, 0, 0),
      ensureFreshRemoteVersion: async () => "4.2.1",
      appVersion: () => "4.2.1",
      buildRoster: () => ["a", "b", "c"].map((id, i) => ({ email: `${id}@example.com`, jwt: "t", device: `d${i}`, proxy: `socks5://127.0.0.1:${17901 + i}`, port: 17901 + i, subject: `s${i}` })),
      loadDaily: () => ({}),
      saveDaily: () => {},
      loadRecords: () => [],
      addRecords: (r) => r,
      reportActivation: async () => [],
      balance: async () => {
        activeBalance++; maxBalance = Math.max(maxBalance, activeBalance)
        await pause(25)
        activeBalance--
        return { http: 200, code: 0, data: { server_time: 1000, plans: [] } }
      },
      touch: async () => ({ http: 200, code: 0, data: { deliveries: [{ campaign_id: "c1", popup: { buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: "plan-1" } } }] } }] } }),
      captchaConfig: async () => ({ enabled: true, region: "cn", prefix: "p", sceneId: "s" }),
      attestation: async () => {
        activeAttestation++; maxAttestation = Math.max(maxAttestation, activeAttestation)
        await pause(20)
        activeAttestation--
        return { param: "ok" }
      },
      claim: async () => ({ http: 200, code: 0, data: { plan: { plan_id: "plan-1" } } }),
      reportMarketingAction: async () => ({ ok: true, code: 0, msg: "" }),
    },
  })
  assert.equal(res.claimed, 3)
  assert.ok(maxBalance >= 2, `期望 balance 并发执行，实际最大并发=${maxBalance}`)
  assert.equal(maxAttestation, 1, "验证码浏览器必须串行化")
  assert.deepEqual(res.records.map((r) => r.email), ["a@example.com", "b@example.com", "c@example.com"])
})
