import { describe, expect, test } from "bun:test"
import { choosePr, evaluate } from "../src/evaluate.js"
import type { Exec } from "../src/exec.js"
import { type Context, checkState, ciState, makeGitHub, parsePullRequests, unfinishedChecks } from "../src/github.js"
import { pr } from "./support.js"

describe("evaluate", () => {
  test("no PR means still implementing", () => {
    expect(evaluate(undefined)).toEqual({ status: "implementing", feedback: [] })
  })

  test("merged and closed are terminal regardless of anything else", () => {
    expect(evaluate(pr({ state: "MERGED", ci: "failing" })).status).toBe("complete")
    expect(evaluate(pr({ state: "CLOSED", isDraft: true })).status).toBe("closed")
  })

  test("a draft stays Draft even with failing CI or threads", () => {
    expect(evaluate(pr({ isDraft: true, ci: "failing", unresolvedThreads: 3 }))).toEqual({
      status: "draft",
      feedback: [],
    })
  })

  test("pending CI means awaiting CI, even with threads or conflicts already in", () => {
    expect(evaluate(pr({ ci: "pending", unresolvedThreads: 2, mergeable: "CONFLICTING" }))).toMatchObject({
      status: "refining",
      subStatus: "awaiting_ci",
    })
  })

  test("settled CI with problems means responding to feedback, with reasons", () => {
    const result = evaluate(
      pr({
        ci: "failing",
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
        "Failing checks: lint",
        "Merge conflicts with the base branch",
        "1 unresolved review thread",
        "Changes requested",
      ],
    })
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

  const run = (
    databaseId: number,
    name: string,
    conclusion: string | null,
    workflow = "CI",
    status = conclusion ? "COMPLETED" : "IN_PROGRESS",
  ): Context => ({
    __typename: "CheckRun",
    databaseId,
    name,
    status,
    conclusion,
    checkSuite: { app: { slug: "github-actions" }, workflowRun: { workflow: { name: workflow } } },
  })

  const response = (
    contexts: Context[],
    { state = "OPEN", hasNextPage = false }: { state?: string; hasNextPage?: boolean } = {},
  ) => ({
    data: {
      repository: {
        pullRequests: {
          nodes: [
            {
              number: 9,
              url: "u",
              title: "Show the PR title on task cards",
              state,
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
                      id: "C_1",
                      statusCheckRollup: {
                        contexts: { pageInfo: { hasNextPage, endCursor: "MTAw" }, nodes: contexts },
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

  test("parses a GraphQL response", () => {
    const [snapshot] = parsePullRequests(
      response([
        run(1, "lint", "FAILURE"),
        run(3, "build", "SUCCESS"),
        { __typename: "StatusContext", context: "deploy", state: "ERROR" },
      ]),
    )
    expect(snapshot).toMatchObject({
      number: 9,
      title: "Show the PR title on task cards",
      headSha: "sha",
      createdAt: Date.parse("2026-12-04T00:00:00Z"),
      reviewStates: ["APPROVED"],
      unresolvedThreads: 1,
      ci: "failing",
      checks: [
        { name: "lint", state: "failing" },
        { name: "build", state: "passing" },
        { name: "deploy", state: "failing" },
      ],
    })
  })

  test("a check still running makes CI pending, even if another has already failed", () => {
    expect(ciState([{ state: "failing" }, { state: "pending" }])).toBe("pending")
    expect(ciState([{ state: "passing" }, { state: "failing" }])).toBe("failing")
    expect(ciState([{ state: "passing" }])).toBe("passing")
    expect(ciState([])).toBe("passing")
    const [snapshot] = parsePullRequests(response([run(1, "lint", "FAILURE"), run(2, "unit", null)]))
    expect(snapshot?.ci).toBe("pending")
  })

  test("only the newest run of a check counts, so a run cancelled for a newer one isn't a failure", () => {
    // The order GitHub lists runs in isn't guaranteed; the newer run has the higher databaseId.
    const [snapshot] = parsePullRequests(
      response([
        run(20, "secret_scan.gitleaks", "SUCCESS", "Secret Scan"),
        run(10, "secret_scan.gitleaks", "CANCELLED", "Secret Scan"),
      ]),
    )
    expect(snapshot).toMatchObject({ ci: "passing", checks: [{ name: "secret_scan.gitleaks", state: "passing" }] })
    expect(evaluate({ ...snapshot!, unresolvedThreads: 0 }).status).toBe("ready_to_merge")
  })

  test("a re-run that is still going makes the check pending again", () => {
    const [snapshot] = parsePullRequests(response([run(1, "e2e", "FAILURE"), run(2, "e2e", null)]))
    expect(snapshot?.ci).toBe("pending")
  })

  test("checks with the same name in different workflows are kept apart", () => {
    const [snapshot] = parsePullRequests(
      response([run(1, "test", "FAILURE", "Backend"), run(2, "test", "SUCCESS", "Frontend")]),
    )
    expect(snapshot).toMatchObject({ ci: "failing", checks: [{ state: "failing" }, { state: "passing" }] })
  })

  test("checks beyond the first page are merged in and de-duplicated with it", () => {
    const first = response([run(1, "lint", "CANCELLED")], { hasNextPage: true })
    expect(unfinishedChecks(first)).toEqual([{ number: 9, commitID: "C_1", after: "MTAw" }])
    const [snapshot] = parsePullRequests(first, new Map([[9, [run(5, "lint", "SUCCESS"), run(6, "e2e", "TIMED_OUT")]]]))
    expect(snapshot).toMatchObject({
      ci: "failing",
      checks: [
        { name: "lint", state: "passing" },
        { name: "e2e", state: "failing" },
      ],
    })
  })

  test("fetches every remaining page of checks before deciding", async () => {
    const pages: Record<string, { nodes: Context[]; next?: string }> = {
      MTAw: { nodes: [run(5, "lint", "SUCCESS")], next: "MjAw" },
      MjAw: { nodes: [run(6, "e2e", null)] },
    }
    const cursors: string[] = []
    const exec: Exec = async ({ command, env }) => {
      const reply = (data: unknown) => ({ exitCode: 0, stdout: JSON.stringify(data), stderr: "", timedOut: false })
      if (command.startsWith("gh repo view")) return reply({ owner: { login: "o" }, name: "r" })
      if (env?.WORKFLOW_ID) {
        const page = pages[env.WORKFLOW_AFTER!]!
        cursors.push(env.WORKFLOW_AFTER!)
        return reply({
          data: {
            node: {
              statusCheckRollup: {
                contexts: {
                  pageInfo: { hasNextPage: Boolean(page.next), endCursor: page.next ?? null },
                  nodes: page.nodes,
                },
              },
            },
          },
        })
      }
      return reply(response([run(1, "lint", "CANCELLED")], { hasNextPage: true }))
    }
    const [snapshot] = await makeGitHub(exec).pullRequests("/w", "b")
    expect(cursors).toEqual(["MTAw", "MjAw"])
    expect(snapshot?.ci).toBe("pending")
  })

  test("marks a PR ready with gh, in the worktree, passing the number through the environment", async () => {
    const calls: { command: string; cwd?: string; env?: Record<string, string> }[] = []
    const exec: Exec = async ({ command, cwd, env }) => {
      calls.push({ command, cwd, env })
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false }
    }
    await makeGitHub(exec).markReady("/w", 7)
    expect(calls).toEqual([{ command: `gh pr ready "$WORKFLOW_PR"`, cwd: "/w", env: { WORKFLOW_PR: "7" } }])
  })

  test("a failed gh command reports its stderr", async () => {
    const exec: Exec = async () => ({ exitCode: 1, stdout: "", stderr: "pull request #7 is not a draft\n", timedOut: false })
    await expect(makeGitHub(exec).markReady("/w", 7)).rejects.toThrow("pull request #7 is not a draft")
  })

  test("only open PRs page through their checks", () => {
    expect(unfinishedChecks(response([], { hasNextPage: false }))).toEqual([])
    expect(unfinishedChecks(response([], { state: "MERGED", hasNextPage: true }))).toEqual([])
  })

  test("a PR with no checks has none pending or failing", () => {
    const [snapshot] = parsePullRequests({
      data: { repository: { pullRequests: { nodes: [{ number: 1, state: "OPEN", commits: { nodes: [] } }] } } },
    })
    expect(snapshot).toMatchObject({ title: "", ci: "passing", checks: [] })
  })

  test("rejects unexpected responses", () => {
    expect(() => parsePullRequests({ errors: [{ message: "Bad credentials" }] })).toThrow("Unexpected response")
  })
})
