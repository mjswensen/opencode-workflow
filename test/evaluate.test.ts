import { describe, expect, test } from "bun:test"
import { choosePr, evaluate } from "../src/evaluate.js"
import { checkState, parsePullRequests } from "../src/github.js"
import { pr } from "./support.js"

describe("evaluate", () => {
  test("no PR means still implementing", () => {
    expect(evaluate(undefined)).toEqual({ status: "implementing", feedback: [] })
  })

  test("merged and closed are terminal regardless of anything else", () => {
    expect(evaluate(pr({ state: "MERGED", failingChecks: 2 })).status).toBe("complete")
    expect(evaluate(pr({ state: "CLOSED", isDraft: true })).status).toBe("closed")
  })

  test("a draft stays Draft even with failing CI or threads", () => {
    expect(evaluate(pr({ isDraft: true, failingChecks: 1, unresolvedThreads: 3 }))).toEqual({
      status: "draft",
      feedback: [],
    })
  })

  test("any pending check means awaiting CI, even with failures already in", () => {
    expect(evaluate(pr({ pendingChecks: 1, failingChecks: 1 }))).toMatchObject({
      status: "refining",
      subStatus: "awaiting_ci",
    })
  })

  test("settled CI with problems means responding to feedback, with reasons", () => {
    const result = evaluate(
      pr({
        failingChecks: 3,
        checks: [
          { name: "lint", state: "failing" },
          { name: "lint", state: "failing" },
          { name: "unit", state: "passing" },
        ],
        mergeable: "CONFLICTING",
        unresolvedThreads: 1,
        reviewDecision: "CHANGES_REQUESTED",
      }),
    )
    expect(result).toEqual({
      status: "refining",
      subStatus: "responding_to_feedback",
      feedback: [
        "Failing checks: lint and 2 more",
        "Merge conflicts with the base branch",
        "1 unresolved review thread",
        "Changes requested",
      ],
    })
  })

  test("failing checks beyond the named ones are still reported", () => {
    expect(evaluate(pr({ failingChecks: 2 })).feedback).toEqual(["2 failing checks"])
  })

  test("UNKNOWN mergeability is not a conflict", () => {
    expect(evaluate(pr({ mergeable: "UNKNOWN" })).subStatus).toBe("awaiting_review")
  })

  test("green and unapproved means awaiting review", () => {
    expect(evaluate(pr({ reviewDecision: "REVIEW_REQUIRED" }))).toEqual({
      status: "refining",
      subStatus: "awaiting_review",
      feedback: [],
    })
  })

  test("reviewDecision wins when branch protection sets it", () => {
    expect(evaluate(pr({ reviewDecision: "APPROVED" })).status).toBe("ready_to_merge")
    expect(evaluate(pr({ reviewDecision: "REVIEW_REQUIRED", reviewStates: ["APPROVED"] })).subStatus).toBe(
      "awaiting_review",
    )
  })

  test("without review requirements, one approval and no change requests is approved", () => {
    expect(evaluate(pr({ reviewStates: ["APPROVED"] })).status).toBe("ready_to_merge")
    expect(evaluate(pr({ reviewStates: ["APPROVED", "CHANGES_REQUESTED"] }))).toMatchObject({
      subStatus: "responding_to_feedback",
      feedback: ["Changes requested"],
    })
  })
})

describe("choosePr", () => {
  test("prefers an open PR, else the newest one created after the task", () => {
    const merged = pr({ number: 1, state: "MERGED", createdAt: 5_000 })
    const open = pr({ number: 2, state: "OPEN", createdAt: 1 })
    expect(choosePr([merged, open], 3_000)?.number).toBe(2)
    expect(choosePr([merged], 3_000)?.number).toBe(1)
  })

  test("ignores merged or closed PRs from before the task (a reused branch name)", () => {
    expect(choosePr([pr({ state: "MERGED", createdAt: 1_000 })], 3_000)).toBeUndefined()
  })
})

describe("GitHub parsing", () => {
  test("maps check runs and status contexts", () => {
    expect(checkState({ __typename: "CheckRun", name: "a", status: "IN_PROGRESS", conclusion: null })).toBe("pending")
    expect(checkState({ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "SKIPPED" })).toBe("passing")
    expect(checkState({ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "NEUTRAL" })).toBe("passing")
    expect(checkState({ __typename: "CheckRun", name: "a", status: "COMPLETED", conclusion: "TIMED_OUT" })).toBe("failing")
    expect(checkState({ __typename: "StatusContext", context: "ci", state: "EXPECTED" })).toBe("pending")
    expect(checkState({ __typename: "StatusContext", context: "ci", state: "ERROR" })).toBe("failing")
  })

  test("parses a GraphQL response, counting checks by state across all pages", () => {
    const [snapshot] = parsePullRequests({
      data: {
        repository: {
          pullRequests: {
            nodes: [
              {
                number: 9,
                url: "u",
                title: "Show the PR title on task cards",
                state: "OPEN",
                isDraft: false,
                headRefOid: "sha",
                createdAt: "2026-12-04T00:00:00Z",
                mergeable: "MERGEABLE",
                reviewDecision: null,
                latestOpinionatedReviews: { nodes: [{ state: "APPROVED" }, { state: "COMMENTED" }] },
                reviewThreads: { nodes: [{ isResolved: true }, { isResolved: false }] },
                commits: {
                  nodes: [
                    {
                      commit: {
                        statusCheckRollup: {
                          contexts: {
                            checkRunCountsByState: [
                              { state: "IN_PROGRESS", count: 150 },
                              { state: "FAILURE", count: 2 },
                              { state: "SUCCESS", count: 9 },
                            ],
                            statusContextCountsByState: [{ state: "ERROR", count: 1 }],
                            nodes: [{ __typename: "CheckRun", name: "lint", status: "COMPLETED", conclusion: "FAILURE" }],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    })
    expect(snapshot).toMatchObject({
      number: 9,
      title: "Show the PR title on task cards",
      headSha: "sha",
      createdAt: Date.parse("2026-12-04T00:00:00Z"),
      reviewStates: ["APPROVED"],
      unresolvedThreads: 1,
      pendingChecks: 150,
      failingChecks: 3,
      checks: [{ name: "lint", state: "failing" }],
    })
  })

  test("a PR with no checks has none pending or failing", () => {
    const [snapshot] = parsePullRequests({
      data: { repository: { pullRequests: { nodes: [{ number: 1, state: "OPEN", commits: { nodes: [] } }] } } },
    })
    expect(snapshot).toMatchObject({ title: "", pendingChecks: 0, failingChecks: 0, checks: [] })
  })

  test("rejects unexpected responses", () => {
    expect(() => parsePullRequests({ errors: [{ message: "Bad credentials" }] })).toThrow("Unexpected response")
  })
})
