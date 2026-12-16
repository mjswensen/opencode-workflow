import { describe, expect, test } from "bun:test"
import { inboxItems, targetOf } from "../src/gui/inbox.js"
import { type Asking, nextStep, sessionLabel } from "../src/gui/labels.js"
import type { Task } from "../src/schema.js"

const pr = { number: 7, url: "https://github.com/o/r/pull/7", headSha: "sha1", title: "Add the thing" }
const implement = { id: "ses_impl", kind: "implement" as const, createdAt: 1 }
const feedback = (id: string, headSha = "sha1") => ({ id, kind: "feedback" as const, headSha, createdAt: 2 })

let next = 0
function task(patch: Partial<Task>): Task {
  next++
  return {
    id: `p/ENG-${next}/1`,
    projectID: "p",
    projectDirectory: "/repo",
    issueID: `ENG-${next}`,
    status: "implementing",
    sessions: [implement],
    warnings: [],
    createdAt: 1,
    updatedAt: 100,
    ...patch,
  }
}

const entry = (t: Task) => ({ key: t.id, task: t })
const asking = (sessionID: string, since: number, kind: Asking["kind"] = "question"): Asking => ({ sessionID, kind, since })

describe("inboxItems", () => {
  test("lists only tasks that need the user, most blocking group first, oldest first within a group", () => {
    const merge = task({ status: "ready_to_merge", pr, statusSince: 10 })
    const draft = task({ status: "draft", pr, statusSince: 20 })
    const feedbackNew = task({ status: "refining", subStatus: "responding_to_feedback", pr, statusSince: 50 })
    const stalled = task({
      status: "refining",
      subStatus: "responding_to_feedback",
      pr,
      statusSince: 5,
      sessions: [implement, feedback("ses_f")],
      stalledFeedback: { sessionID: "ses_f", headSha: "sha1", at: 40 },
    })
    const failedOld = task({ status: "failed", statusSince: 30 })
    const failedNew = task({ status: "failed", statusSince: 35 })
    const askingTask = task({ status: "implementing", statusSince: 1 })
    const working = task({ status: "implementing" })
    const awaitingCi = task({ status: "refining", subStatus: "awaiting_ci", pr })
    const done = task({ status: "complete", pr })

    const entries = [merge, draft, feedbackNew, stalled, failedNew, failedOld, askingTask, working, awaitingCi, done].map(entry)
    const items = inboxItems(entries, (e) => (e.task === askingTask ? asking("ses_impl", 99) : undefined))

    expect(items.map((i) => [i.entry.task.issueID, i.reason])).toEqual([
      [askingTask.issueID, "asking"],
      [failedOld.issueID, "failed"],
      [failedNew.issueID, "failed"],
      // Feedback and stopped feedback share a group, by when each started needing the user.
      [stalled.issueID, "feedback_stalled"],
      [feedbackNew.issueID, "feedback"],
      [draft.issueID, "review_draft"],
      [merge.issueID, "merge"],
    ])
  })

  test("asking wins over the status", () => {
    const failed = task({ status: "failed" })
    const [item] = inboxItems([entry(failed)], () => asking("ses_impl", 1))
    expect(item?.reason).toBe("asking")
  })

  test("tasks stored before statusSince was tracked fall back to their last update", () => {
    const older = task({ status: "draft", pr, updatedAt: 10 })
    const newer = task({ status: "draft", pr, statusSince: 20 })
    expect(inboxItems([entry(newer), entry(older)]).map((i) => i.entry.task)).toEqual([older, newer])
  })

  test("is empty when nothing needs the user", () => {
    expect(inboxItems([entry(task({ status: "implementing" })), entry(task({ status: "complete" }))])).toEqual([])
  })
})

describe("targetOf", () => {
  test("opens the session that's asking", () => {
    const t = task({ status: "draft", pr, sessions: [implement, feedback("ses_f")] })
    expect(targetOf(t, "asking", asking("ses_impl", 1))).toEqual({ kind: "session", id: "ses_impl" })
  })

  test("opens the latest feedback session, preferring the one for the current head", () => {
    const t = task({
      status: "refining",
      subStatus: "responding_to_feedback",
      pr,
      sessions: [implement, feedback("ses_a"), feedback("ses_b", "old")],
    })
    // The latest feedback session (ses_b) was started for an older commit, so none is current: open the latest anyway.
    expect(targetOf(t, "feedback")).toEqual({ kind: "session", id: "ses_b" })
    const current = { ...t, sessions: [implement, feedback("ses_b", "old"), feedback("ses_c")] }
    expect(targetOf(current, "feedback_stalled")).toEqual({ kind: "session", id: "ses_c" })
  })

  test("falls back to the PR before any feedback session exists", () => {
    const t = task({ status: "refining", subStatus: "responding_to_feedback", pr })
    expect(targetOf(t, "feedback")).toEqual({ kind: "pr", url: pr.url, session: "ses_impl" })
  })

  test("opens the PR for drafts and ready-to-merge tasks, in the pane of the latest session", () => {
    expect(targetOf(task({ status: "draft", pr }), "review_draft")).toEqual({ kind: "pr", url: pr.url, session: "ses_impl" })
    const withFeedback = task({ status: "ready_to_merge", pr, sessions: [implement, feedback("ses_f")] })
    expect(targetOf(withFeedback, "merge")).toEqual({ kind: "pr", url: pr.url, session: "ses_f" })
  })

  test("a failed task opens its latest session, else its PR, else the board", () => {
    expect(targetOf(task({ status: "failed" }), "failed")).toEqual({ kind: "session", id: "ses_impl" })
    expect(targetOf(task({ status: "failed", sessions: [], pr }), "failed")).toEqual({ kind: "pr", url: pr.url, session: undefined })
    expect(targetOf(task({ status: "failed", sessions: [] }), "failed")).toEqual({ kind: "board" })
  })
})

describe("nextStep", () => {
  const t = task({ sessions: [implement, feedback("ses_f")] })

  test("names the session that's asking, and what it asks for", () => {
    expect(nextStep("asking", t, asking("ses_f", 1))).toBe("Answer the question in the Feedback 1 session")
    expect(nextStep("asking", t, asking("ses_impl", 1, "permission"))).toBe(
      "Approve or deny the permission request in the Implement session",
    )
  })

  test("uses the shared wording for every other reason", () => {
    expect(nextStep("review_draft", t)).toBe("Review the draft PR and mark it ready")
    expect(nextStep("merge", t)).toBe("Merge the PR")
    expect(nextStep("failed", t)).toBe("Fix the problem, then retry")
  })

  test("labels sessions as the card's buttons do", () => {
    expect(sessionLabel(t, "ses_impl")).toBe("Implement")
    expect(sessionLabel(t, "ses_f")).toBe("Feedback 1")
  })
})
