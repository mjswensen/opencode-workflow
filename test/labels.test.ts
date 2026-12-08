import { describe, expect, test } from "bun:test"
import { attentionOf } from "../src/gui/labels.js"

describe("attentionOf", () => {
  test("names why a task is waiting on the user", () => {
    expect(attentionOf({ status: "failed" })).toBe("failed")
    expect(attentionOf({ status: "draft" })).toBe("review_draft")
    expect(attentionOf({ status: "ready_to_merge" })).toBe("merge")
    expect(attentionOf({ status: "refining", subStatus: "responding_to_feedback" })).toBe("feedback")
  })

  test("is undefined while the work is with the agent, CI or reviewers, and once it has ended", () => {
    expect(attentionOf({ status: "initializing" })).toBeUndefined()
    expect(attentionOf({ status: "implementing" })).toBeUndefined()
    expect(attentionOf({ status: "refining", subStatus: "awaiting_ci" })).toBeUndefined()
    expect(attentionOf({ status: "refining", subStatus: "awaiting_review" })).toBeUndefined()
    for (const status of ["complete", "closed", "abandoned"] as const) expect(attentionOf({ status })).toBeUndefined()
  })

  test("an open question or permission prompt overrides the status", () => {
    expect(attentionOf({ status: "implementing" }, true)).toBe("asking")
    expect(attentionOf({ status: "draft" }, true)).toBe("asking")
    expect(attentionOf({ status: "refining", subStatus: "responding_to_feedback" }, true)).toBe("asking")
    expect(attentionOf({ status: "draft" }, false)).toBe("review_draft")
  })
})
