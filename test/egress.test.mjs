// pickCandidates 单测：跨 /24 轮询、排除、耗尽（bun run test/egress.test.mjs）
import { pickCandidates, carryOverProxies } from "../lib/egress.mjs"
import assert from "node:assert/strict"
import { test } from "node:test"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

const eq = (a, b, label) => test(label, () => assert.deepEqual(a, b))
const P = (name, server) => ({ name, server })

const proxies = [
  P("a2", "1.1.1.7"), P("a1", "1.1.1.9"),                      // /24 A：两个节点（桶内排序 a1, a2）
  P("b1", "2.2.2.3"),                                          // /24 B：一个
  P("c1", "3.3.3.3"), P("c2", "3.3.3.4"), P("c3", "3.3.3.5"), // /24 C：三个
]

// 桶按大小降序（C3 → A2 → B1），每轮各取一个
eq(pickCandidates(proxies, 4), ["c1", "a1", "b1", "c2"], "跨 /24 轮询取 4")
eq(pickCandidates(proxies, 100), ["c1", "a1", "b1", "c2", "a2", "c3"], "limit 超额时返回全部（去重后）")
eq(pickCandidates(proxies, 4, new Set(["c1", "a1"])), ["b1", "c2", "a2", "c3"], "排除已用节点")
eq(pickCandidates([], 3), [], "空订阅")
eq(pickCandidates([P("x", "9.9.9.9"), P("x", "9.9.9.8")], 5), ["x"], "重名节点去重")
eq(pickCandidates([P("d1", "example.com"), P("d2", "example.com")], 5), ["d1", "d2"], "域名 server 同桶轮询")

// 订阅被删/被换后重建配置：盘上 config.yaml 里的旧定义要能捡回来，
// 否则 buildEgressConfig 因「缺节点定义」整份拒绝写入，所有端口一起哑掉。
const tmpBase = () => { const dir = mkdtempSync(join(tmpdir(), "egress-carry-")); mkdirSync(join(dir, "config")); return dir }
const writeOld = (dir, list) => writeFileSync(join(dir, "config", "config.yaml"), JSON.stringify({ proxies: list }))

const dir1 = tmpBase()
writeOld(dir1, [P("A", "1.1.1.1"), P("B", "2.2.2.2"), P("Z", "9.9.9.9")])
const r1 = carryOverProxies({ baseDir: dir1 }, [P("A", "1.1.1.1")], ["A", "B", "Gone"])
eq(r1.carried, ["B"], "盘上有定义的旧节点被捡回（不含新订阅已有的 A）")
eq(r1.missing, ["Gone"], "盘上也没有定义的才是真消失")
eq(r1.proxies.map((p) => p.name), ["A", "B"], "捡回的节点并入配置清单")

const dir2 = tmpBase()
const r2 = carryOverProxies({ baseDir: dir2 }, [P("A", "1.1.1.1")], ["A"])
eq(r2.carried, [], "没有盘上配置时不捡任何东西")
eq(r2.missing, [], "全部有定义时 missing 为空")

const dir3 = tmpBase()
writeOld(dir3, [{ name: "B", server: "2.2.2.2", port: 443, type: "trojan", password: "x" }])
const r3 = carryOverProxies({ baseDir: dir3 }, [], ["B"])
eq(r3.proxies[0].password, "x", "捡回的是完整定义，不是只剩名字")
