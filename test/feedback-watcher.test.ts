import { describe, expect, test } from "bun:test"
import { Coordinator } from "../src/coordinator.js"
import { isFeedbackStalled } from "../src/feedback.js"
import { FeedbackWatcher } from "../src/feedback-watcher.js"
import { activityOf } from "../src/ports.js"
import type { Task } from "../src/schema.js"
import { Store } from "../src/store.js"
import { FakePorts, makeCoordinator } from "./support.js"

const prAt = (headSha: string) => ({ number: 12, url: "https://github.com/o/r/pull/12", headSha })
const feedbackSession = (id: string, headSha: string) => ({ id, kind: "feedback" as const, headSha, createdAt: 1 })

async function setup() {
  const harness = makeCoordinator()
  const ports = new FakePorts()
  const watcher = new FeedbackWatcher(harness.coordinator, ports)
  const created = await harness.coordinator.createTask({ projectID: "p1", projectDirectory: "/repo", issueID: "ENG-1" })
  const move = (patch: Partial<Task>) => harness.coordinator.updateTask(created.id, (t) => ({ ...t, ...patch }))
  await move({
    status: "refining",
    subStatus: "responding_to_feedback",
    worktreeDirectory: "/wt/ENG-1",
    pr: prAt("sha1"),
    sessions: [{ id: "ses_impl", kind: "implement", createdAt: 0 }, feedbackSession("ses_1", "sha1")],
  })
  const current = () => harness.coordinator.getTask(created.id)!
  return { ...harness, ports, watcher, move, current, taskID: created.id }
}

describe("FeedbackWatcher", () => {
  test("flags a feedback session that goes idle without pushing", async () => {
    const { watcher, current } = await setup()
    await watcher.sessionChanged("ses_1", "idle")
    expect(current().stalledFeedback).toMatchObject({ sessionID: "ses_1", headSha: "sha1" })
    expect(isFeedbackStalled(current())).toBe(true)
  })

  test("doesn't flag a session that went idle after pushing, and a push clears an existing flag", async () => {
    const { watcher, ports, move, current, taskID } = await setup()
    await watcher.sessionChanged("ses_1", "idle")
    expect(isFeedbackStalled(current())).toBe(true)

    // The session pushed: the poller sees a new head and CI starts.
    await move({ subStatus: "awaiting_ci", pr: prAt("sha2") })
    expect(isFeedbackStalled(current())).toBe(false) // at once, before the watcher runs
    ports.activity.set("ses_1", "idle")
    await watcher.check(taskID)
    expect(current().stalledFeedback).toBeUndefined()

    // CI fails on the pushed commit: the old session was started for sha1, so it doesn't count.
    await move({ subStatus: "responding_to_feedback" })
    await watcher.sessionChanged("ses_1", "idle")
    expect(current().stalledFeedback).toBeUndefined()
  })

  test("keeps when the stop was first seen across rechecks", async () => {
    const { coordinator, ports, current } = await setup()
    let clock = 500
    const watcher = new FeedbackWatcher(coordinator, ports, { now: () => clock })
    await watcher.sessionChanged("ses_1", "idle")
    expect(current().stalledFeedback?.at).toBe(500)
    clock = 900
    ports.activity.set("ses_1", "idle")
    await watcher.sweep()
    expect(current().stalledFeedback?.at).toBe(500)
  })

  test("clears the flag when the session is busy again", async () => {
    const { watcher, current } = await setup()
    await watcher.sessionChanged("ses_1", "idle")
    await watcher.sessionChanged("ses_1", "busy")
    expect(current().stalledFeedback).toBeUndefined()
    expect(isFeedbackStalled(current())).toBe(false)
  })

  test("the sweep catches a session that became busy without an event", async () => {
    const { watcher, ports, current } = await setup()
    await watcher.sessionChanged("ses_1", "idle")
    ports.activity.set("ses_1", "busy")
    await watcher.sweep()
    expect(current().stalledFeedback).toBeUndefined()
  })

  test("only the latest feedback session for the head commit counts", async () => {
    const { watcher, ports, move, current } = await setup()
    await watcher.sessionChanged("ses_1", "idle")
    expect(isFeedbackStalled(current())).toBe(true)

    // The user starts another feedback session for the same commit; it's working.
    await move({ sessions: [...current().sessions, feedbackSession("ses_2", "sha1")] })
    expect(isFeedbackStalled(current())).toBe(false)
    await watcher.sessionChanged("ses_1", "idle") // the older session's events no longer matter
    expect(current().stalledFeedback).toBeUndefined()

    ports.activity.set("ses_2", "idle")
    await watcher.sweep()
    expect(current().stalledFeedback).toMatchObject({ sessionID: "ses_2", headSha: "sha1" })
  })

  test("a session that never ran a turn hasn't stopped", async () => {
    const { watcher, ports, current } = await setup()
    ports.activity.set("ses_1", "new")
    await watcher.sweep()
    expect(current().stalledFeedback).toBeUndefined()
  })

  test("leaves tasks alone that aren't responding to feedback", async () => {
    const { watcher, ports, move, current } = await setup()
    await move({ subStatus: "awaiting_review" })
    ports.activity.set("ses_1", "idle")
    await watcher.sweep()
    expect(current().stalledFeedback).toBeUndefined()
  })

  test("is recalculated after a restart", async () => {
    const { kv, ports, watcher, current, taskID } = await setup()
    // Stopped while the coordinator was down: no event was seen.
    ports.activity.set("ses_1", "idle")
    const restart = async () => {
      const coordinator = new Coordinator({ store: new Store(kv) })
      await coordinator.load()
      const fresh = new FeedbackWatcher(coordinator, ports)
      await fresh.sweep()
      return coordinator.getTask(taskID)!
    }
    expect((await restart()).stalledFeedback).toMatchObject({ sessionID: "ses_1", headSha: "sha1" })

    // And a stored flag is dropped if the user prompted the session again meanwhile.
    await watcher.sessionChanged("ses_1", "idle")
    expect(current().stalledFeedback).toBeDefined()
    ports.activity.set("ses_1", "busy")
    expect((await restart()).stalledFeedback).toBeUndefined()
  })

  test("a failed status read leaves the flag as it was", async () => {
    const { watcher, ports, current } = await setup()
    await watcher.sessionChanged("ses_1", "idle")
    ports.failActivity = new Error("offline") as never
    await watcher.sweep()
    expect(current().stalledFeedback).toMatchObject({ sessionID: "ses_1", headSha: "sha1" })
  })
})

describe("activityOf", () => {
  test("reads busy and idle from the session's timestamps", () => {
    expect(activityOf({})).toBe("new")
    expect(activityOf({ busy: 10 })).toBe("busy")
    expect(activityOf({ busy: 10, idle: 20 })).toBe("idle")
    expect(activityOf({ busy: 30, idle: 20 })).toBe("busy") // a new turn started after the last one ended
  })
})
