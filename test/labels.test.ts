import { describe, expect, test } from "bun:test"
import { ATTENTION_LABELS, type Attention, attentionOf, projectAvatar, projectFilterOptions } from "../src/gui/labels.js"

describe("projectFilterOptions", () => {
  const projects = [
    { key: "s:api", name: "api", server: "s" },
    { key: "s:web", name: "web", server: "s" },
    { key: "s:docs", name: "docs", server: "s" },
    { key: "b:zeta", name: "zeta", server: "b" },
  ]

  test("lists projects with tasks first, each group by name, with counts", () => {
    expect(projectFilterOptions(projects, ["s:web", "b:zeta", "s:web"])).toEqual([
      { value: "s:web", label: "web (2)" },
      { value: "b:zeta", label: "zeta (1)" },
      { value: "s:api", label: "api" },
      { value: "s:docs", label: "docs" },
    ])
  })

  test("names the server when there are several", () => {
    expect(projectFilterOptions(projects.slice(3), ["b:zeta"], (s) => (s === "b" ? "box" : s))).toEqual([
      { value: "b:zeta", label: "zeta · box (1)" },
    ])
  })
})

describe("projectAvatar", () => {
  test("prefers the user's chosen image, then the discovered one", () => {
    expect(projectAvatar("web", { override: "data:o", url: "data:u", color: "pink" })).toEqual({ kind: "image", src: "data:o" })
    expect(projectAvatar("web", { url: "data:u" })).toEqual({ kind: "image", src: "data:u" })
  })

  test("a chosen color hides the discovered image and colors the initial", () => {
    expect(projectAvatar("web", { url: "data:u", color: "pink" })).toEqual({ kind: "letter", letter: "W", color: "pink" })
  })

  test("maps older color names and falls back to gray", () => {
    expect(projectAvatar("api", { color: "mint" })).toMatchObject({ color: "cyan" })
    expect(projectAvatar("api", { color: "lime" })).toMatchObject({ color: "green" })
    expect(projectAvatar("api", { color: "chartreuse" })).toMatchObject({ color: "gray" })
    expect(projectAvatar("api")).toEqual({ kind: "letter", letter: "A", color: "gray" })
  })
})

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

  test("is undefined while paused, even with an open question", () => {
    const paused = { at: 1 }
    expect(attentionOf({ status: "draft", paused })).toBeUndefined()
    expect(attentionOf({ status: "ready_to_merge", paused })).toBeUndefined()
    expect(attentionOf({ status: "refining", subStatus: "responding_to_feedback", paused })).toBeUndefined()
    expect(attentionOf({ status: "implementing", paused }, true)).toBeUndefined()
  })

  test("an open question or permission prompt overrides the status", () => {
    expect(attentionOf({ status: "implementing" }, true)).toBe("asking")
    expect(attentionOf({ status: "draft" }, true)).toBe("asking")
    expect(attentionOf({ status: "refining", subStatus: "responding_to_feedback" }, true)).toBe("asking")
    expect(attentionOf({ status: "draft" }, false)).toBe("review_draft")
  })

  test("a feedback session that stopped without pushing is its own reason, below an open question", () => {
    const stalled = {
      status: "refining" as const,
      subStatus: "responding_to_feedback" as const,
      pr: { number: 1, url: "u", headSha: "sha1" },
      sessions: [{ id: "ses_1", kind: "feedback" as const, headSha: "sha1", createdAt: 1 }],
      stalledFeedback: { sessionID: "ses_1", headSha: "sha1" },
    }
    expect(attentionOf(stalled)).toBe("feedback_stalled")
    expect(attentionOf(stalled, true)).toBe("asking")
    expect(attentionOf({ ...stalled, pr: { ...stalled.pr, headSha: "sha2" } })).toBe("feedback")
    expect(attentionOf({ ...stalled, stalledFeedback: undefined })).toBe("feedback")
  })

  test("every reason has a next-step label", () => {
    const reasons: Attention[] = ["asking", "failed", "review_draft", "feedback", "feedback_stalled", "merge"]
    for (const reason of reasons) expect(ATTENTION_LABELS[reason]).toBeTruthy()
  })
})
