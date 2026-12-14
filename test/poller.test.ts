import { describe, expect, test } from "bun:test"
import type { PrSnapshot } from "../src/evaluate.js"
import type { GitHub } from "../src/github.js"
import { Poller } from "../src/poller.js"
import type { Status } from "../src/schema.js"
import { makeCoordinator, pr, rejection } from "./support.js"

class FakeGitHub implements GitHub {
  branches = new Map<string, string>()
  prs = new Map<string, PrSnapshot[]>()
  calls = 0
  fail?: Error
  async currentBranch(directory: string) {
    return this.branches.get(directory)
  }
  async pullRequests(_directory: string, branch: string) {
    this.calls++
    if (this.fail) throw this.fail
    return this.prs.get(branch) ?? []
  }
  readied: { directory: string; prNumber: number }[] = []
  failReady?: Error
  /** Called once markReady succeeds, e.g. to change what the next poll sees. */
  onReady?: () => void
  async markReady(directory: string, prNumber: number) {
    if (this.failReady) throw this.failReady
    this.readied.push({ directory, prNumber })
    this.onReady?.()
  }
}

async function setup() {
  const harness = makeCoordinator()
  const github = new FakeGitHub()
  let clock = 1_000_000
  const changes: { status: Status; previous: Status }[] = []
  const poller = new Poller(harness.coordinator, github, {
    now: () => clock,
    onStatusChange: (task, previous) => void changes.push({ status: task.status, previous }),
  })
  const task = await harness.coordinator.createTask({ projectID: "p1", projectDirectory: "/repo", issueID: "ENG-1" })
  await harness.coordinator.updateTask(task.id, (t) => ({ ...t, status: "implementing", worktreeDirectory: "/wt/ENG-1" }))
  const advance = (seconds: number) => (clock += seconds * 1000)
  const current = () => harness.coordinator.getTask(task.id)!
  return { ...harness, github, poller, task, advance, current, changes }
}

describe("Poller", () => {
  test("follows the PR through its life, moving backwards when the PR does", async () => {
    const { github, poller, advance, current, changes } = await setup()

    await poller.tick()
    expect(current()).toMatchObject({ status: "implementing" })
    expect(current().branch).toBeUndefined()

    github.branches.set("/wt/ENG-1", "ms/ENG-1")
    github.prs.set("ms/ENG-1", [pr({ isDraft: true })])
    advance(60)
    await poller.tick()
    expect(current()).toMatchObject({ status: "draft", branch: "ms/ENG-1", pr: { number: 7, headSha: "abc" } })

    github.prs.set("ms/ENG-1", [pr({ ci: "pending" })])
    advance(60)
    await poller.tick()
    expect(current()).toMatchObject({ status: "refining", subStatus: "awaiting_ci" })

    github.prs.set("ms/ENG-1", [pr({ ci: "failing", checks: [{ name: "lint", state: "failing" }] })])
    advance(20)
    await poller.tick()
    expect(current()).toMatchObject({
      status: "refining",
      subStatus: "responding_to_feedback",
      feedback: ["Failing checks: lint"],
    })

    github.prs.set("ms/ENG-1", [pr({ isDraft: true })])
    advance(60)
    await poller.tick()
    expect(current().status).toBe("draft")
    expect(current().subStatus).toBeUndefined()
    expect(current().feedback).toBeUndefined()

    github.prs.set("ms/ENG-1", [pr({ reviewStates: ["APPROVED"] })])
    advance(60)
    await poller.tick()
    expect(current().status).toBe("ready_to_merge")

    github.prs.set("ms/ENG-1", [pr({ state: "MERGED" })])
    advance(60)
    await poller.tick()
    expect(current().status).toBe("complete")

    advance(600)
    const calls = github.calls
    await poller.tick()
    expect(github.calls).toBe(calls) // complete tasks are no longer polled

    expect(changes.map((c) => `${c.previous}->${c.status}`)).toEqual([
      "implementing->draft",
      "draft->refining",
      "refining->draft",
      "draft->ready_to_merge",
      "ready_to_merge->complete",
    ])
  })

  test("keeps the PR title current", async () => {
    const { github, poller, advance, current } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    github.prs.set("b", [pr({ title: "First title" })])
    await poller.tick()
    expect(current().pr?.title).toBe("First title")

    github.prs.set("b", [pr({ title: "Edited title" })])
    advance(60)
    await poller.tick()
    expect(current().pr?.title).toBe("Edited title")
  })

  test("respects the normal and CI intervals", async () => {
    const { coordinator, github, poller, advance } = await setup()
    await coordinator.saveSettings("p1", { pollIntervalSeconds: 120, ciPollIntervalSeconds: 10 })
    github.branches.set("/wt/ENG-1", "b")
    github.prs.set("b", [pr()])

    await poller.tick()
    expect(github.calls).toBe(1)
    advance(100)
    await poller.tick()
    expect(github.calls).toBe(1)
    advance(20)
    await poller.tick()
    expect(github.calls).toBe(2)

    github.prs.set("b", [pr({ ci: "pending" })])
    advance(120)
    await poller.tick() // now awaiting CI
    advance(10)
    await poller.tick()
    expect(github.calls).toBe(4)
  })

  test("doesn't write when nothing changed", async () => {
    const { github, poller, advance, events } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    github.prs.set("b", [pr()])
    await poller.tick()
    const writes = events.length
    advance(60)
    await poller.tick()
    expect(events.length).toBe(writes)
  })

  test("records poll errors without changing status, and clears them on success", async () => {
    const { github, poller, advance, current } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    github.fail = new Error("gh: Bad credentials")
    await poller.tick()
    expect(current()).toMatchObject({ status: "implementing", pollError: "gh: Bad credentials" })

    github.fail = undefined
    github.prs.set("b", [pr({ isDraft: true })])
    advance(60)
    await poller.tick()
    expect(current().status).toBe("draft")
    expect(current().pollError).toBeUndefined()
  })

  test("doesn't overwrite a task that left a polled status while GitHub was answering", async () => {
    const { coordinator, github, poller, task, current } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    github.prs.set("b", [pr({ isDraft: true })])
    const original = github.pullRequests.bind(github)
    github.pullRequests = async (dir, branch) => {
      await coordinator.updateTask(task.id, (t) => ({ ...t, status: "abandoned" }))
      return original(dir, branch)
    }
    await poller.tick()
    expect(current().status).toBe("abandoned")
  })

  test("skips paused tasks, even when asked to poll now", async () => {
    const { coordinator, github, poller, task, current } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    github.prs.set("b", [pr({ isDraft: true })])
    await coordinator.updateTask(task.id, (t) => ({ ...t, paused: { at: 1 } }))
    await poller.tick()
    await poller.pollNow(task.id)
    expect(github.calls).toBe(0)
    expect(current().status).toBe("implementing")
  })

  test("discards the result when the task is paused while GitHub was answering", async () => {
    const { coordinator, github, poller, task, current, changes } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    github.prs.set("b", [pr({ isDraft: true })])
    const original = github.pullRequests.bind(github)
    github.pullRequests = async (dir, branch) => {
      await coordinator.updateTask(task.id, (t) => ({ ...t, paused: { at: 1 } }))
      return original(dir, branch)
    }
    await poller.tick()
    expect(current().status).toBe("implementing")
    expect(changes).toEqual([])
  })

  describe("markReady", () => {
    async function draft() {
      const harness = await setup()
      harness.github.branches.set("/wt/ENG-1", "b")
      harness.github.prs.set("b", [pr({ isDraft: true })])
      await harness.poller.tick()
      expect(harness.current().status).toBe("draft")
      return harness
    }

    test("marks the PR ready and polls at once, so the task leaves Draft", async () => {
      const { github, poller, task, changes } = await draft()
      github.onReady = () => github.prs.set("b", [pr({ ci: "pending" })])
      const updated = await poller.markReady(task.id)
      expect(github.readied).toEqual([{ directory: "/wt/ENG-1", prNumber: 7 }])
      expect(updated).toMatchObject({ status: "refining", subStatus: "awaiting_ci" })
      expect(changes.at(-1)).toEqual({ status: "refining", previous: "draft" })
    })

    test("refuses tasks that aren't Draft, or are paused", async () => {
      const { coordinator, github, poller, task } = await draft()
      await coordinator.updateTask(task.id, (t) => ({ ...t, paused: { at: 1 } }))
      expect((await rejection(poller.markReady(task.id))).type).toBe("invalid_state")
      await coordinator.updateTask(task.id, (t) => ({ ...t, paused: undefined, status: "refining" }))
      expect((await rejection(poller.markReady(task.id))).type).toBe("invalid_state")
      expect((await rejection(poller.markReady("nope"))).type).toBe("not_found")
      expect(github.readied).toEqual([])
    })

    test("reports gh's failure and leaves the task in Draft", async () => {
      const { github, poller, task, current } = await draft()
      github.failReady = new Error("GraphQL: Resource not accessible by integration")
      const error = await rejection(poller.markReady(task.id))
      expect(error.type).toBe("github_failed")
      expect(error.message).toBe("GraphQL: Resource not accessible by integration")
      expect(current().status).toBe("draft")
    })
  })

  test("pollNow ignores the interval", async () => {
    const { github, poller, task } = await setup()
    github.branches.set("/wt/ENG-1", "b")
    await poller.tick()
    await poller.pollNow(task.id)
    expect(github.calls).toBe(2)
  })
})
