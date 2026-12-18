import assert from "node:assert/strict"
import { test } from "node:test"
import { headersOf, normalizeApiCode, osCategory, touchPlans } from "../lib/zcodeapi.mjs"

test("从最新 marketing/touch 投递提取套餐并归并 campaign_id", () => {
  const offers = touchPlans([{
    campaign_id: "weekend-build",
    resource_position: "popup",
    popup: {
      title: { format: "plaintext", content: "Weekend Build" },
      buttons: [
        { action: { type: "claim_zcode_plan", args: { plan_id: "zcode-v3-start-plan-1234" } } },
        { action: { type: "claim_zcode_plan", args: { plan_id: "zcode-v3-start-plan-1234" } } },
      ],
    },
    zcode_plan: { name: "Weekend Build" },
  }, {
    campaign_id: "second-campaign",
    popup: { buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: "zcode-v3-start-plan-1234" } } }] },
  }])

  assert.deepEqual(offers, [{
    plan_id: "zcode-v3-start-plan-1234",
    name: "Weekend Build",
    campaign_ids: ["weekend-build", "second-campaign"],
  }])
})

test("无 zcode_plan 时回退到弹窗标题作为礼包名", () => {
  const offers = touchPlans([{
    campaign_id: "weekend-1218",
    resource_position: "popup",
    popup: {
      title: { format: "html", content: "<strong>ZCode 周末礼包</strong>" },
      buttons: [{ action: { type: "claim_zcode_plan", args: { plan_id: "zcode-v3-start-plan-1218-wk" } } }],
    },
  }])
  assert.deepEqual(offers, [{
    plan_id: "zcode-v3-start-plan-1218-wk",
    name: "ZCode 周末礼包",
    campaign_ids: ["weekend-1218"],
  }])
})

test("忽略没有有效领取动作的投递", () => {
  assert.deepEqual(touchPlans([
    { campaign_id: "campaign", action: { type: "open_url", args: { url: "https://example.com" } } },
    null,
  ]), [])
})

test("headersOf 与 normalizeApiCode 对齐官方桌面客户端协议", () => {
  const headers = headersOf("jwt-token", "dev-1")
  assert.equal(headers["HTTP-Referer"], "https://zcode.z.ai")
  assert.equal(headers["X-Title"], "Z Code@electron")
  assert.equal(headers["X-Device-Mid"], "dev-1")
  assert.equal(headers["X-Os-Category"], osCategory())
  assert.ok(headers["X-Client-Language"])
  assert.ok(headers["X-Client-Timezone"])
  assert.equal(normalizeApiCode(0), 0)
  assert.equal(normalizeApiCode("0"), 0)
  assert.equal(normalizeApiCode("1003"), 1003)
  assert.equal(normalizeApiCode("ERR"), "ERR")
  assert.equal(normalizeApiCode(undefined), "")
})
