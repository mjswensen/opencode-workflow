import { describe, expect, test } from "bun:test"
import { fromForm, toForm } from "../src/gui/settings-form.js"
import { Settings } from "../src/schema.js"

describe("settings form", () => {
  test("round-trips settings", () => {
    const settings: Settings = {
      implementationPrompt: "Implement {{issueId}}",
      branchTemplate: "ms/{{issueId}}",
      model: { providerID: "anthropic", id: "claude-opus-5-5" },
      pollIntervalSeconds: 90,
      autoStartCommand: "gh issue list --label agent-ready --json number --jq '.[].number'",
      openStartedSessions: true,
      hooks: { awaiting_review: "gh pr edit $PR_NUMBER --add-label ready" },
    }
    expect(JSON.parse(JSON.stringify(fromForm(toForm(settings))))).toEqual(settings)
  })

  test("empty or blank fields mean unset, and the result passes the schema", () => {
    const form = { ...toForm({}), baseRef: "  ", hooks: { draft: " ", closed: "echo bye" } }
    const settings = fromForm(form)
    expect(JSON.parse(JSON.stringify(settings))).toEqual({ hooks: { closed: "echo bye" } })
    expect(Settings.safeParse(settings).success).toBe(true)
  })

  test("opening started sessions is off unless turned on", () => {
    expect(toForm({}).openStartedSessions).toBe(false)
    expect(fromForm({ ...toForm({}), openStartedSessions: false }).openStartedSessions).toBeUndefined()
  })

  test("model ids may contain slashes", () => {
    expect(fromForm({ ...toForm({}), model: "openrouter/anthropic/claude" }).model).toEqual({
      providerID: "openrouter",
      id: "anthropic/claude",
    })
  })

  test("rejects malformed numbers and models", () => {
    expect(() => fromForm({ ...toForm({}), pollIntervalSeconds: "1.5" })).toThrow("whole number")
    expect(() => fromForm({ ...toForm({}), model: "claude" })).toThrow("provider/model")
  })
})
