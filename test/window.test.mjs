import { inClaimWindow, dayKeyBeijing, nextWindowAt, currentWindowStartAt, shouldRunClaimTick } from "../lib/claims.mjs"
import assert from "node:assert/strict"
import { test } from "node:test"
const cfg = { claimHour: 21, claimWindowHours: 6 }
const Z = (d, h, m = 0) => Date.UTC(2026, 10, d, h, m)
const eq = (a, b, label) => test(label, () => assert.equal(a, b))
eq(inClaimWindow({}, Z(13, 12, 59)), false, "默认配置 20:59BJ 窗口前")
eq(inClaimWindow({}, Z(13, 13, 0)), true, "默认配置 21:00BJ 开窗（第一批）")
eq(inClaimWindow({}, Z(13, 16, 0)), true, "默认配置次日 00:00BJ 仍在窗口（第二批）")
eq(inClaimWindow({}, Z(13, 18, 59)), true, "默认配置 02:59BJ（跨午夜仍在窗口）")
eq(inClaimWindow({}, Z(13, 19, 0)), false, "默认配置 03:00BJ 窗口结束")
eq(inClaimWindow(cfg, Z(13, 20, 0)), false, "04:00BJ 窗口外")
eq(inClaimWindow(cfg, Z(12, 16, 30)), true, "Nov12 16:30Z=Nov13 00:30BJ 在 Nov12 21:00 的窗口内")
eq(dayKeyBeijing(Z(12, 16, 30)), "2026-11-13", "dayKey 00:30BJ Nov13")
test("领取窗口结束边界对每个分钟精确闭合", () => {
  for (let hour = 0; hour < 24; hour++) for (let minute = 0; minute < 60; minute++) {
    const start = Date.UTC(2026, 10, 13, hour - 8, minute), settings = { claimHour: hour, claimMinute: minute, claimWindowHours: 15 }
    assert.equal(inClaimWindow(settings, start), true, `${hour}:${minute} start`)
    assert.equal(inClaimWindow(settings, start + 15 * 3600_000 - 1), true, `${hour}:${minute} before end`)
    assert.equal(inClaimWindow(settings, start + 15 * 3600_000), false, `${hour}:${minute} end`)
  }
})

// claimMinute：窗口自 claimHour:claimMinute 起（与 nextWindowAt 口径一致）
const cfg30 = { claimHour: 21, claimMinute: 30, claimWindowHours: 6 }
eq(inClaimWindow(cfg30, Z(13, 13, 29)), false, "21:29BJ 未开窗（claimMinute=30）")
eq(inClaimWindow(cfg30, Z(13, 13, 30)), true, "21:30BJ 开窗（claimMinute=30）")
eq(inClaimWindow(cfg30, Z(13, 19, 29)), true, "03:29BJ 仍在窗口")
eq(inClaimWindow(cfg30, Z(13, 19, 30)), false, "03:30BJ 窗口结束")
eq(nextWindowAt(cfg30, Z(12, 9, 0)), Z(12, 13, 30), "17:00BJ 下窗=今天 21:30")
eq(nextWindowAt(cfg30, Z(12, 14, 0)), Z(13, 13, 30), "22:00BJ 下窗=明天 21:30")
eq(nextWindowAt(cfg, Z(12, 19, 0)), Z(13, 13, 0), "Nov13 03:00BJ 下窗=Nov13 21:00")

const midnight = { claimHour: 0, claimMinute: 0, claimWindowHours: 2 }
eq(inClaimWindow(midnight, Z(13, 16, 0)), true, "午夜 0 点按配置开窗，不回退到 21 点")
eq(inClaimWindow(midnight, Z(13, 18, 0)), false, "午夜窗口到 02:00 结束")
eq(nextWindowAt(midnight, Z(13, 15, 59)), Z(13, 16, 0), "午夜窗口的下一次时间为 00:00")

test("currentWindowStartAt 与 shouldRunClaimTick 在开窗与 00:00 跨日整点立即触发", () => {
  const settings = { claimEnabled: true, claimHour: 21, claimMinute: 0, claimWindowHours: 6, claimIntervalMin: 10 }
  const open21 = Z(13, 13, 0) // 21:00BJ
  assert.equal(currentWindowStartAt(settings, open21 - 1), null)
  assert.equal(currentWindowStartAt(settings, open21), open21)
  assert.equal(currentWindowStartAt(settings, Z(13, 16, 5)), open21) // 次日 00:05BJ 仍属于当晚 21:00 窗口
  // 20:55 手动跑过一次，21:00:02 刚开窗时必须立即触发，不被 10 分钟间隔阻塞
  assert.equal(shouldRunClaimTick(settings, Z(13, 12, 55), open21 + 2000), true)
  // 21:00:02 跑完后，21:05 不触发，21:10:02 触发
  assert.equal(shouldRunClaimTick(settings, open21 + 2000, Z(13, 13, 5)), false)
  assert.equal(shouldRunClaimTick(settings, open21 + 2000, open21 + 10 * 60_000 + 2000), true)
  // 23:55 跑过一轮，次日 00:00:02 跨日整点立即触发（抢第二批）
  assert.equal(shouldRunClaimTick(settings, Z(13, 15, 55), Z(13, 16, 0) + 2000), true)
  // 00:00:02 跑完后，00:05 不触发，关闭自动领取不触发
  assert.equal(shouldRunClaimTick(settings, Z(13, 16, 0) + 2000, Z(13, 16, 5)), false)
  assert.equal(shouldRunClaimTick({ ...settings, claimEnabled: false }, 0, open21), false)
})
