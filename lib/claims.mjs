// 领取引擎（附带功能）：每晚北京时间 claimHour 点后，按轮次给每个账号探测活动
// 投递并领取赠送 Token。领取完全继承一号一出口：每个账号的请求都走它自己绑定
// 的出口端口（providers.json accountProxies），出口 IP 天然一号一个，无需任何
// 名额管理。
//
// 判定口径与官方插件一致：
//   claimed=0 领取成功 / done=1003 已领过 / 3007 验证码被拒 / 1004 暂不可领 /
//   failed 其它。
import { createHash } from "node:crypto"
import { loadRecords, addRecords, loadDaily, saveDaily } from "./store.mjs"
import { authAccounts, zcodeProvider } from "./accounts.mjs"
import { loadBindings, isMultiExit } from "./bindings.mjs"
import { balance, touch, touchPlans, claim, reportActivation, reportMarketingAction, captchaConfig, jwtSubject, normalizeApiCode } from "./zcodeapi.mjs"
import { attestation } from "./captcha.mjs"
import { appVersion, ensureFreshRemoteVersion } from "./version.mjs"

// 批次键：同一礼包的变体 id 归到一起（-1/-2 是 entitlement 尾巴）
export const claimKey = (planId) => {
  const id = String(planId ?? "")
  const b = /^zcode-v3-start-plan-([0-9]{4})/.exec(id)
  if (b) return `${b[1]}|${/-wk/.test(id) ? "wk" : ""}`
  const b2 = /^zcode-v3-start-plan-([0-9]{4})/.exec(id.replace(/-\d+$/, ""))
  return b2 ? `${b2[1]}|` : id
}

export const dayKeyBeijing = (now = Date.now()) => {
  const d = new Date(now + 8 * 3600_000) // UTC+8
  const p = (n) => String(n).padStart(2, "0")
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`
}

// 北京时间窗口：自 claimHour:claimMinute 起 claimWindowHours 小时（可跨午夜）
const windowSettings = (cfg) => {
  const number = (value, fallback, min, max) => { const n = Number(value ?? fallback); return Number.isInteger(n) && n >= min && n <= max ? n : fallback }
  return { hour: number(cfg.claimHour, 21, 0, 23), minute: number(cfg.claimMinute, 0, 0, 59), hours: number(cfg.claimWindowHours, 6, 1, 24) }
}
export function inClaimWindow(cfg, now = Date.now()) {
  const dayMs = 24 * 3600_000
  const localTime = ((Number(now) + 8 * 3600_000) % dayMs + dayMs) % dayMs
  const { hour, minute, hours } = windowSettings(cfg)
  const start = (hour * 60 + minute) * 60_000
  return ((localTime - start + dayMs) % dayMs) < hours * 3600_000
}

export function currentWindowStartAt(cfg, now = Date.now()) {
  const ts = Number(now)
  if (!inClaimWindow(cfg, ts)) return null
  const dayMs = 24 * 3600_000
  const localTime = ((ts + 8 * 3600_000) % dayMs + dayMs) % dayMs
  const { hour, minute } = windowSettings(cfg)
  const start = (hour * 60 + minute) * 60_000
  return ts - ((localTime - start + dayMs) % dayMs)
}

// 距下一个窗口开窗的时间戳
export function nextWindowAt(cfg, now = Date.now()) {
  const d = new Date(now + 8 * 3600_000)
  const { hour: start, minute: minutes } = windowSettings(cfg)
  const todayStart = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 8 * 3600_000 + (start * 60 + minutes) * 60_000
  if (todayStart > now) return todayStart
  return todayStart + 24 * 3600_000
}

// 后台轮询判定：
//   - 新窗口刚开启时立即触发（即使开窗前刚手动点过一次领取）；
//   - 跨午夜窗口内越过北京时间 00:00 时立即触发（第一时间抢 00:00 第二批）；
//   - 其余情况按 claimIntervalMin 轮询。
export function shouldRunClaimTick(cfg, lastClaimTick, now = Date.now()) {
  if (!cfg?.claimEnabled || !inClaimWindow(cfg, now)) return false
  if (!lastClaimTick) return true
  const winStart = currentWindowStartAt(cfg, now)
  if (winStart !== null && lastClaimTick < winStart) return true
  if (dayKeyBeijing(lastClaimTick) !== dayKeyBeijing(now)) return true
  return now - lastClaimTick >= Math.max(2, Number(cfg.claimIntervalMin) || 10) * 60_000
}

// 当账号缺少持久化 device_mid 时生成稳定的 UUID v4 形态标识，保证同一账号整轮请求设备 ID 一致
export function stableDeviceId(seed) {
  const bytes = createHash("sha256").update(`zcode-device:${seed || "default"}`).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString("hex")
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
}

export function heldPlanIds(bal, now = Date.now()) {
  const held = new Set()
  const serverTime = bal?.data?.server_time
  const nowSec = typeof serverTime === "number" && Number.isFinite(serverTime) && serverTime > 0 ? serverTime : now / 1000
  for (const p of bal?.data?.plans ?? []) {
    const id = typeof p?.plan_id === "string" ? p.plan_id.trim() : ""
    if (!id) continue
    const status = String(p?.status ?? "").trim().toLowerCase()
    const endsAt = Number(p?.ends_at)
    if (status === "expired") continue
    if (Number.isFinite(endsAt) && endsAt > 0 && endsAt <= nowSec) continue
    held.add(id)
  }
  return held
}

// 花名册：magpie 的 zcode 账号 × 它绑定的出口代理。没配出口的号跳过（面板可见）。
// 多出口的账号在 magpie 里配的是分流入口，同一轮领取的几步请求（验证码取证、
// 领取）会从不同 IP 出去；领取必须一号一 IP，所以这里固定走绑定的主出口。
export function buildRoster(cfg) {
  const prov = zcodeProvider()
  const proxyOf = prov.accountProxies ?? {}
  const names = prov.accountNames ?? {}
  const binds = loadBindings()?.bindings?.zcode ?? {}
  const proxyFor = (email) => isMultiExit(binds[email]) ? `socks5://127.0.0.1:${binds[email].port}` : proxyOf[email] ?? ""
  const accounts = authAccounts()
    .map((a) => ({
      ...a,
      proxy: proxyFor(a.email),
      alias: names[a.email] ?? "",
      subject: jwtSubject(a.jwt),
      port: Number(String(proxyFor(a.email)).match(/:(\d+)$/)?.[1]) || null,
    }))
    .sort((x, y) => String(x.alias).localeCompare(String(y.alias), undefined, { numeric: true }))
  return accounts
}

// —— 一轮领取 ——

let touchSeq = 0

export async function claimRound({ cfg = {}, log = () => {}, deps = {} } = {}) {
  const io = {
    now: Date.now,
    buildRoster,
    loadDaily,
    saveDaily,
    loadRecords,
    addRecords,
    balance,
    touch,
    claim,
    reportActivation,
    reportMarketingAction,
    captchaConfig,
    attestation,
    appVersion,
    ensureFreshRemoteVersion,
    ...deps,
  }
  await io.ensureFreshRemoteVersion({ source: cfg.versionSource ?? "github" })
  const currentVersion = io.appVersion()
  const day = dayKeyBeijing(io.now())
  const roster = io.buildRoster(cfg)
  const daily = io.loadDaily()
  const today = (daily[day] ??= {})
  const records = []
  let claimed = 0, done = 0, failed = 0, skipped = 0, captcha = 0

  // 非领取类记录（inactive/skipped）每号每天只记一次，防止窗口内每轮刷屏
  const noteOnce = (bucket, entry) => {
    const slot = (today[entry.email] ??= {})
    if (slot._noted) return
    slot._noted = true
    bucket.push(entry)
  }

  // 网络请求并发（默认 4），验证码浏览器串行化避免同时起多个 Chrome 抢内存。
  const concurrency = Math.max(1, Number(deps.concurrency ?? 4) || 4)
  let attestationTail = Promise.resolve()
  const runAttestation = (fn) => {
    const p = attestationTail.then(fn, fn)
    attestationTail = p.then(() => {}, () => {})
    return p
  }

  const buckets = roster.map(() => [])
  let cursor = 0
  await Promise.all(Array.from({ length: Math.min(concurrency, roster.length) }, async () => {
    while (cursor < roster.length) {
      const idx = cursor++
      const a = roster[idx]
      if (!a.jwt) continue
      const bucket = buckets[idx]
      const entry = { time: new Date(io.now()).toISOString(), account: a.alias ? `${a.alias} (${a.email})` : a.email, email: a.email, port: a.port, plan: "", units: null, status: "failed", reason: "", code: null }
      if (!a.proxy) {
        entry.status = "skipped"; entry.reason = "没有绑定出口（先在出口页分配）"
        noteOnce(bucket, entry); skipped++
        continue
      }
      const device = a.device || stableDeviceId(a.email || a.subject || a.key)
      const account = { proxy: a.proxy, jwt: a.jwt, device, subject: a.subject }
      try {
        const slot = (today[a.email] ??= {})
        // 客户端启动时先上报活跃事件再拉取活动投递，避免服务端因未上报新版本活跃而不投放
        if (slot._activatedVersion !== currentVersion) {
          await io.reportActivation(account)
          slot._activatedVersion = currentVersion
        }
        // 余额：已持有的未过期计划（领取判断）
        const bal = await io.balance(account)
        if (bal?.http === 401) throw new Error("ZCode 登录已过期（balance HTTP 401），请重新登录")
        const held = heldPlanIds(bal, io.now())
        // 活动投递
        const t = await io.touch(account, touchSeq++)
        const touchCode = normalizeApiCode(t?.code)
        if (!t || t.http < 200 || t.http >= 300 || touchCode !== 0) throw new Error(`marketing/touch 异常（HTTP ${t?.http ?? "?"} code ${t?.code ?? "?"}${t?.message || t?.msg ? `：${t.message || t.msg}` : ""}）`)
        const offered = touchPlans(t?.data?.deliveries)
        const wanted = offered.filter((p) => !held.has(p.plan_id))
        const doneKeys = Object.keys(today[a.email] ?? {}).filter((k) => !k.startsWith("_"))
        const pendingPlans = wanted.filter((p) => !doneKeys.includes(claimKey(p.plan_id)))
        if (!pendingPlans.length) {
          entry.status = offered.length || doneKeys.length ? "settled" : "inactive"
          entry.reason = offered.length
            ? "无可领计划（活动计划已持有或今日已领）"
            : `marketing/touch 无活动投递（客户端版本 ${currentVersion}；可能尚未到活动时段或账号未被投放）`
          noteOnce(bucket, entry)
          continue
        }
        // 领取：走账号自己的出口（验证码 attestation 也走同一出口，IP 一致）
        for (const p of pendingPlans) {
          const rec = { ...entry, plan: p.plan_id, planName: p.name }
          try {
            const cfgCaptcha = await io.captchaConfig(account)
            const att = cfgCaptcha?.enabled ? await runAttestation(() => io.attestation(cfgCaptcha, { proxy: a.proxy })) : null
            const r = await io.claim(account, p.plan_id, att)
            const code = normalizeApiCode(r?.code)
            const detail = r?.message || r?.msg || ""
            rec.code = code
            if (r?.http >= 200 && r.http < 300 && (code === 0 || code === 1003)) {
              if (code === 0) { rec.status = "claimed"; claimed++ }
              else { rec.status = "done"; done++ }
              const accountToday = (today[a.email] ??= {})
              accountToday[claimKey(p.plan_id)] = io.now()
              for (const campaignId of p.campaign_ids ?? []) {
                const report = await io.reportMarketingAction(account, campaignId, "confirm")
                if (report && !report.ok) {
                  const warning = `活动 ${campaignId} 回执未确认（code ${report.code || "?"}${report.msg ? `：${report.msg}` : ""}）`
                  rec.reason = [rec.reason, warning].filter(Boolean).join("；")
                }
              }
            }
            else if (code === 3007) { rec.status = "captcha"; captcha++; rec.reason = "人机验证被拒：" + (detail || "3007") }
            else {
              rec.status = "failed"; failed++
              rec.reason = code !== "" && code !== undefined && code !== null
                ? `code ${code}${detail ? ` ${detail}` : ""}`.trim()
                : `HTTP ${r?.http ?? "?"}${detail ? ` ${detail}` : ""}`.trim()
            }
          } catch (e) {
            rec.status = "failed"; failed++; rec.reason = String(e?.message ?? e).slice(0, 180)
          }
          bucket.push(rec)
        }
      } catch (e) {
        entry.status = "failed"; failed++
        entry.reason = String(e?.message ?? e).slice(0, 180)
        bucket.push(entry)
      }
    }
  }))
  for (const bucket of buckets) records.push(...bucket)

  // 台账只留 3 天
  const days = Object.keys(daily).sort()
  while (days.length > 3) delete daily[days.shift()]
  io.saveDaily(daily)

  const all = records.length ? io.addRecords(records) : io.loadRecords()
  log(`领取轮完成：成功 ${claimed}，已领过 ${done}，失败 ${failed}，验证码 ${captcha}，跳过 ${skipped}`)
  return { claimed, done, failed, captcha, skipped, records, recordsAll: all }
}
