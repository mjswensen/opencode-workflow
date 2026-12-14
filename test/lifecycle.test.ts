import { describe, expect, test } from "bun:test"
import { Coordinator } from "../src/coordinator.js"
import { attentionOf } from "../src/gui/labels.js"
import { Lifecycle } from "../src/lifecycle.js"
import { PortError } from "../src/ports.js"
import type { Settings, Task } from "../src/schema.js"
import { Store } from "../src/store.js"
import { FakePorts, MemoryKV, rejection } from "./support.js"

const PROJECT = { projectID: "p1", projectDirectory: "/repo" }
const WT = "/wt/ENG-1"

async function setup(settings: Settings = {}, options: { initializing?: boolean } = {}) {
  const ports = new FakePorts()
  let lifecycle: Lifecycle | undefined
  const kv = new MemoryKV()
  const coordinator = new Coordinator({
    store: new Store(kv),
    onTaskUpdated: (task, previous) => lifecycle?.notify(task, previous),
  })
  const unpaused: Task[] = []
  lifecycle = new Lifecycle(coordinator, ports, {
    isInitializing: () => options.initializing ?? false,
    onUnpaused: (task) => void unpaused.push(task),
  })
  await coordinator.saveSettings("p1", settings)
  ports.worktrees.add(WT)
  const created = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
  await coordinator.updateTask(created.id, (t) => ({
    ...t,
    status: "implementing",
    worktreeDirectory: WT,
    branch: "ms/ENG-1",
    sessions: [{ id: "ses_impl", kind: "implement", createdAt: 1 }],
  }))
  ports.sessions.push({ id: "ses_impl", directory: WT, title: "ENG-1 · Implement", metadata: {} })
  await lifecycle.idle()
  ports.scripts.length = 0

  const id = created.id
  const current = () => coordinator.getTask(id)!
  /** Simulates what the poller writes, then lets reactions finish. */
  const move = async (patch: Partial<Task>) => {
    await coordinator.updateTask(id, (t) => ({ ...t, ...patch }))
    await lifecycle!.idle()
  }
  const prAt = (headSha: string) => ({ number: 12, url: "https://github.com/o/r/pull/12", headSha })
  return { ports, coordinator, lifecycle, id, current, move, prAt, kv, unpaused }
}

describe("hooks", () => {
  test("the Awaiting review hook runs once per head SHA, with the task's details in its environment", async () => {
    const { ports, move, prAt } = await setup({ hooks: { awaiting_review: "gh pr edit $PR_NUMBER --add-label review" } })

    await move({ status: "refining", subStatus: "awaiting_ci", pr: prAt("sha1") })
    await move({ subStatus: "awaiting_review" })
    expect(ports.scripts).toEqual([
      {
        command: "gh pr edit $PR_NUMBER --add-label review",
        cwd: WT,
        env: {
          ISSUE_ID: "ENG-1",
          PR_NUMBER: "12",
          PR_URL: "https://github.com/o/r/pull/12",
          BRANCH: "ms/ENG-1",
          TASK_STATUS: "refining",
          TASK_HOOK: "awaiting_review",
          WORKTREE_DIR: WT,
          PROJECT_DIR: "/repo",
        },
      },
    ])

    // Same commit back through CI: no second run.
    await move({ subStatus: "awaiting_ci" })
    await move({ subStatus: "awaiting_review" })
    expect(ports.scripts).toHaveLength(1)

    // A new push that comes back to Awaiting review runs it again.
    await move({ subStatus: "awaiting_ci", pr: prAt("sha2") })
    await move({ subStatus: "awaiting_review" })
    expect(ports.scripts).toHaveLength(2)
  })

  test("status hooks run on entry, and sub-status hooks run alongside them", async () => {
    const { ports, move, prAt } = await setup({ hooks: { draft: "echo draft", refining: "echo refining", awaiting_ci: "echo ci" } })
    await move({ status: "draft", pr: prAt("sha1") })
    await move({ status: "refining", subStatus: "awaiting_ci" })
    expect(ports.scripts.map((s) => s.command)).toEqual(["echo draft", "echo refining", "echo ci"])
  })

  test("hooks before a PR exists run on every entry", async () => {
    const { ports, move } = await setup({ hooks: { implementing: "echo hi" } })
    await move({ status: "draft" })
    await move({ status: "implementing" })
    await move({ status: "draft" })
    await move({ status: "implementing" })
    expect(ports.scripts).toHaveLength(2)
    expect(ports.scripts[0]?.env.PR_NUMBER).toBe("")
  })

  test("a failing hook adds a warning and leaves the status alone", async () => {
    const { ports, move, current, prAt } = await setup({ hooks: { awaiting_review: "exit 1" } })
    ports.scriptResult = { exitCode: 4, stderr: "line1\nHTTP 403: forbidden\n" }
    await move({ status: "refining", subStatus: "awaiting_review", pr: prAt("sha1") })
    expect(current()).toMatchObject({
      status: "refining",
      subStatus: "awaiting_review",
      warnings: ["The awaiting_review hook failed (exit 4): line1 HTTP 403: forbidden"],
    })
  })

  test("rerunHook runs the current hook again regardless of SHA", async () => {
    const { ports, move, lifecycle, id, prAt } = await setup({ hooks: { awaiting_review: "label" } })
    await move({ status: "refining", subStatus: "awaiting_review", pr: prAt("sha1") })
    await lifecycle.rerunHook(id)
    expect(ports.scripts).toHaveLength(2)
    expect((await rejection(lifecycle.rerunHook(id, "draft"))).type).toBe("invalid_state")
  })
})

describe("feedback sessions", () => {
  const feedbackSettings: Settings = {
    feedbackPrompt: "Fix PR #{{prNumber}} for {{issueId}}:\n{{feedback}}",
    agent: "build",
  }

  test("are created once per head SHA, with the feedback in the prompt", async () => {
    const { ports, move, current, prAt } = await setup(feedbackSettings)
    await move({
      status: "refining",
      subStatus: "responding_to_feedback",
      pr: prAt("sha1"),
      feedback: ["Failing checks: lint", "2 unresolved review threads"],
    })
    expect(ports.sessions.at(-1)).toMatchObject({
      directory: WT,
      title: "ENG-1 · Feedback",
      metadata: { kind: "feedback" },
      agent: "build",
    })
    expect(ports.prompts).toEqual([
      { sessionID: "ses_2", text: "Fix PR #12 for ENG-1:\n- Failing checks: lint\n- 2 unresolved review threads" },
    ])
    expect(current()).toMatchObject({ lastFeedbackSha: "sha1" })
    expect(current().sessions.at(-1)).toMatchObject({ id: "ses_2", kind: "feedback", headSha: "sha1" })

    // Still the same commit after CI reruns: no new session.
    await move({ subStatus: "awaiting_ci" })
    await move({ subStatus: "responding_to_feedback" })
    expect(ports.sessions).toHaveLength(2)

    // A new push that still has feedback gets a new session.
    await move({ subStatus: "awaiting_ci", pr: prAt("sha2") })
    await move({ subStatus: "responding_to_feedback" })
    expect(ports.sessions).toHaveLength(3)
  })

  test("an empty feedback prompt still creates the session", async () => {
    const { ports, move, prAt } = await setup()
    await move({ status: "refining", subStatus: "responding_to_feedback", pr: prAt("sha1") })
    expect(ports.sessions).toHaveLength(2)
    expect(ports.prompts).toEqual([])
  })

  test("a failure to create one is a warning and isn't retried for the same commit", async () => {
    const { ports, move, current, prAt } = await setup()
    ports.failSession = new PortError("location unavailable")
    await move({ status: "refining", subStatus: "responding_to_feedback", pr: prAt("sha1") })
    await move({ feedback: ["Changes requested"] })
    expect(current().warnings).toEqual(["A feedback session could not be created: location unavailable"])
    expect(current().lastFeedbackSha).toBe("sha1")
  })

  test("can be started by hand without a new push", async () => {
    const { ports, move, lifecycle, id, prAt } = await setup()
    await move({ status: "refining", subStatus: "responding_to_feedback", pr: prAt("sha1") })
    await lifecycle.startFeedbackSession(id)
    expect(ports.sessions.filter((s) => s.title.endsWith("Feedback"))).toHaveLength(2)
  })

  test("can't be started by hand without a PR", async () => {
    const { lifecycle, id } = await setup()
    expect((await rejection(lifecycle.startFeedbackSession(id))).type).toBe("invalid_state")
  })
})

describe("ad-hoc sessions", () => {
  test("are linked to the task without changing its state or sending a prompt", async () => {
    const { ports, move, current, lifecycle, id, prAt } = await setup({
      agent: "build",
      feedbackPrompt: "Fix it",
      hooks: { refining: "echo r", responding_to_feedback: "echo f" },
    })
    await move({ status: "refining", subStatus: "responding_to_feedback", pr: prAt("sha1") })
    await move({ stalledFeedback: { sessionID: "ses_2", headSha: "sha1", at: 5 } })
    const before = current()
    const { scripts, prompts } = structuredClone({ scripts: ports.scripts, prompts: ports.prompts })

    const { sessionID } = await lifecycle.startAdhocSession(id)
    await lifecycle.idle()

    expect(ports.sessions.at(-1)).toMatchObject({ id: sessionID, directory: WT, title: "ENG-1 · Ask", agent: "build" })
    const { adhocSessions, updatedAt, ...after } = current()
    const { updatedAt: _, ...rest } = before
    expect(adhocSessions).toEqual([{ id: sessionID, createdAt: expect.any(Number) }])
    expect(after).toEqual(rest)
    expect(attentionOf(current())).toBe("feedback_stalled")
    expect(ports.scripts).toEqual(scripts)
    expect(ports.prompts).toEqual(prompts)
  })

  test("are archived when the task ends, even if the worktree's sessions can't be listed", async () => {
    const { ports, move, lifecycle, id } = await setup()
    const { sessionID } = await lifecycle.startAdhocSession(id)
    ports.listOpenSessions = async () => {
      throw new PortError("unavailable")
    }
    await move({ status: "closed" })
    expect([...ports.archived].sort()).toEqual(["ses_impl", sessionID].sort())
  })

  test("a failure to create one is reported and leaves the task unchanged", async () => {
    const { ports, current, lifecycle, id } = await setup()
    const before = current()
    ports.failSession = new PortError("location unavailable")
    expect((await rejection(lifecycle.startAdhocSession(id))).message).toBe("location unavailable")
    expect(current()).toEqual(before)
  })

  test("need an open task with a worktree", async () => {
    const ended = await setup()
    await ended.move({ status: "complete" })
    expect((await rejection(ended.lifecycle.startAdhocSession(ended.id))).type).toBe("invalid_state")

    const bare = await setup()
    await bare.move({ worktreeDirectory: undefined })
    expect((await rejection(bare.lifecycle.startAdhocSession(bare.id))).type).toBe("invalid_state")
  })

  test("aren't created if the task ends while the request waits for a hook", async () => {
    const { ports, coordinator, lifecycle, id } = await setup({ hooks: { draft: "sleep" } })
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    ports.runScript = async () => {
      started.resolve()
      await finish.promise
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false }
    }
    await coordinator.updateTask(id, (t) => ({ ...t, status: "draft" }))
    await started.promise
    const request = rejection(lifecycle.startAdhocSession(id))
    await coordinator.updateTask(id, (t) => ({ ...t, status: "closed" }))
    finish.resolve()
    expect((await request).type).toBe("invalid_state")
    await lifecycle.idle()
    expect(ports.sessions).toHaveLength(1)
  })
})

describe("cleanup", () => {
  test("on Complete: archives every session in the worktree, runs the hook, then removes the worktree", async () => {
    const { ports, move, current, prAt } = await setup({ hooks: { complete: "echo bye" } })
    ports.manualSessions.push({ id: "ses_manual", directory: WT }, { id: "ses_elsewhere", directory: "/other" })
    let worktreeAtHookTime: boolean | undefined
    const run = ports.runScript.bind(ports)
    ports.runScript = async (options) => {
      worktreeAtHookTime = ports.worktrees.has(WT)
      expect(ports.archived.has("ses_impl")).toBe(true)
      return run(options)
    }

    await move({ status: "complete", pr: prAt("sha1") })

    expect([...ports.archived].sort()).toEqual(["ses_impl", "ses_manual"])
    expect(ports.scripts.map((s) => s.command)).toEqual(["echo bye"])
    expect(worktreeAtHookTime).toBe(true)
    expect(ports.calls).toEqual([`remove ${WT}`])
    expect(current().cleanup).toEqual({ archived: true, hookRun: true, worktree: "removed" })
  })

  test("a dirty worktree is kept with a warning", async () => {
    const { ports, move, current } = await setup()
    ports.failRemove = new PortError("contains modified or untracked files, use --force to delete it")
    await move({ status: "closed" })
    expect(current().cleanup?.worktree).toBe("kept")
    expect(current().warnings).toEqual([
      `Kept the worktree ${WT}: contains modified or untracked files, use --force to delete it`,
    ])
  })

  test("resumes after a restart from the step it reached", async () => {
    const { ports, kv, prAt, id } = await setup({ hooks: { complete: "echo bye" } })
    // A task that ended and archived its sessions before the restart.
    const stored = kv.data.get(`task/${id}`) as Task
    kv.data.set(`task/${id}`, { ...stored, status: "complete", pr: prAt("s"), cleanup: { archived: true } })

    const coordinator = new Coordinator({ store: new Store(kv) })
    await coordinator.load()
    const lifecycle = new Lifecycle(coordinator, ports)
    lifecycle.resume()
    await lifecycle.idle()

    expect(ports.archived.size).toBe(0)
    expect(ports.scripts.map((s) => s.command)).toEqual(["echo bye"])
    expect(coordinator.getTask(id)?.cleanup).toEqual({ archived: true, hookRun: true, worktree: "removed" })
  })
})

describe("abandon", () => {
  test("ends the task and cleans up, including a failed setup's leftover worktree", async () => {
    const { ports, coordinator, lifecycle, id, current } = await setup({ hooks: { abandoned: "echo abandoned" } })
    ports.worktrees.add("/wt/ENG-1-2")
    await coordinator.updateTask(id, (t) => ({
      ...t,
      status: "failed",
      error: { step: "branch", message: "x", at: 1, leftoverWorktree: { directory: "/wt/ENG-1-2", confirmed: true } },
    }))
    await lifecycle.abandon(id)
    await lifecycle.idle()
    expect(current().status).toBe("abandoned")
    expect(ports.calls).toEqual([`remove ${WT}`, "remove /wt/ENG-1-2"])
    expect(ports.scripts.map((s) => s.command)).toEqual(["echo abandoned"])
  })

  test("is refused for ended tasks and while initializing", async () => {
    const ended = await setup()
    await ended.move({ status: "complete" })
    expect((await rejection(ended.lifecycle.abandon(ended.id))).type).toBe("invalid_state")

    const busy = await setup({}, { initializing: true })
    await busy.move({ status: "initializing" })
    expect((await rejection(busy.lifecycle.abandon(busy.id))).type).toBe("invalid_state")
  })
})

describe("pause", () => {
  const settings: Settings = { hooks: { draft: "echo draft", refining: "echo refining" } }

  test("holds back hooks and feedback sessions, and the status stays put", async () => {
    const { ports, lifecycle, id, current, move, prAt } = await setup(settings)
    const paused = await lifecycle.pause(id)
    expect(paused.paused).toBeDefined()
    expect(paused.status).toBe("implementing")

    // The poller doesn't write paused tasks, but a write that slips in mustn't start anything either.
    await move({ status: "draft", pr: prAt("sha1") })
    await move({ status: "refining", subStatus: "responding_to_feedback" })
    expect(ports.scripts).toEqual([])
    expect(ports.sessions).toHaveLength(1)
    expect(current().lastFeedbackSha).toBeUndefined()
  })

  test("pausing twice changes nothing", async () => {
    const { lifecycle, id } = await setup()
    const first = await lifecycle.pause(id)
    expect(await lifecycle.pause(id)).toEqual(first)
  })

  test("a hook already running finishes, but the hooks after it don't run", async () => {
    const { ports, coordinator, lifecycle, id, move, prAt } = await setup({
      hooks: { refining: "echo refining", responding_to_feedback: "echo feedback" },
    })
    const original = ports.runScript.bind(ports)
    ports.runScript = async (options) => {
      await coordinator.updateTask(id, (t) => ({ ...t, paused: { at: 1 } }))
      return original(options)
    }
    await move({ status: "refining", subStatus: "responding_to_feedback", pr: prAt("sha1") })
    await lifecycle.idle()
    expect(ports.scripts.map((s) => s.command)).toEqual(["echo refining"])
    expect(ports.sessions).toHaveLength(1)
  })

  test("unpausing calls onUnpaused and starts a feedback session still owed for the head commit", async () => {
    const { ports, coordinator, lifecycle, id, current, prAt, unpaused } = await setup()
    await lifecycle.pause(id)
    await coordinator.updateTask(id, (t) => ({
      ...t,
      status: "refining",
      subStatus: "responding_to_feedback",
      pr: prAt("sha1"),
    }))
    await lifecycle.idle()
    expect(ports.sessions).toHaveLength(1)

    const task = await lifecycle.unpause(id)
    await lifecycle.idle()
    expect(task.paused).toBeUndefined()
    expect(unpaused.map((t) => t.id)).toEqual([id])
    expect(ports.sessions).toHaveLength(2)
    expect(current().lastFeedbackSha).toBe("sha1")
  })

  test("unpausing a task that isn't paused changes nothing", async () => {
    const { lifecycle, id, current, unpaused } = await setup()
    expect(await lifecycle.unpause(id)).toEqual(current())
    expect(unpaused).toEqual([])
  })

  test("only works on tasks with automation ahead of them", async () => {
    for (const status of ["failed", "complete", "closed", "abandoned"] as const) {
      const { lifecycle, id, move } = await setup()
      await move({ status })
      expect((await rejection(lifecycle.pause(id))).type).toBe("invalid_state")
    }
    const initializing = await setup({}, { initializing: true })
    await initializing.move({ status: "initializing" })
    expect((await initializing.lifecycle.pause(initializing.id)).paused).toBeDefined()
  })

  test("refuses every manual action except Unpause and Abandon", async () => {
    const { lifecycle, id, move, prAt } = await setup({ hooks: { implementing: "echo hi" } })
    await move({ pr: prAt("sha1") })
    await lifecycle.pause(id)
    for (const action of [
      () => lifecycle.startFeedbackSession(id),
      () => lifecycle.startAdhocSession(id),
      () => lifecycle.rerunHook(id),
    ]) {
      expect((await rejection(action())).type).toBe("invalid_state")
    }
  })

  test("abandoning unpauses the task in the same write, so cleanup runs", async () => {
    const { ports, lifecycle, id, current } = await setup({ hooks: { abandoned: "echo bye" } })
    await lifecycle.pause(id)
    await lifecycle.abandon(id)
    await lifecycle.idle()
    expect(current().status).toBe("abandoned")
    expect(current().paused).toBeUndefined()
    expect(current().cleanup).toEqual({ archived: true, hookRun: true, worktree: "removed" })
    expect(ports.scripts.map((s) => s.command)).toEqual(["echo bye"])
  })

  test("stays paused across a restart", async () => {
    const { ports, coordinator, lifecycle, id, kv, prAt } = await setup()
    await lifecycle.pause(id)
    await coordinator.updateTask(id, (t) => ({
      ...t,
      status: "refining",
      subStatus: "responding_to_feedback",
      pr: prAt("sha1"),
    }))
    await lifecycle.idle()

    const restarted = new Coordinator({ store: new Store(kv) })
    await restarted.load()
    const next = new Lifecycle(restarted, ports)
    next.resume()
    await next.idle()
    expect(restarted.getTask(id)?.paused).toBeDefined()
    expect(ports.sessions).toHaveLength(1)
  })
})
