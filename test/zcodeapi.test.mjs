import assert from "node:assert/strict"
import { test } from "node:test"
import { touchPlans } from "../lib/zcodeapi.mjs"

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

test("忽略没有有效领取动作的投递", () => {
  assert.deepEqual(touchPlans([
    { campaign_id: "campaign", action: { type: "open_url", args: { url: "https://example.com" } } },
    null,
  ]), [])
})
