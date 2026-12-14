import { describe, expect, test } from "bun:test"
import { Engine } from "../src/engine.js"
import { PortError } from "../src/ports.js"
import type { Settings } from "../src/schema.js"
import { interpolate } from "../src/template.js"
import { FakePorts, makeCoordinator, rejection } from "./support.js"

const PROJECT = { projectID: "p1", projectDirectory: "/repo" }

async function setup(settings: Settings = {}, kv?: Parameters<typeof makeCoordinator>[0]) {
  const harness = makeCoordinator(kv)
  const ports = new FakePorts()
  const engine = new Engine(harness.coordinator, ports)
  await harness.coordinator.saveSettings(PROJECT.projectID, settings)
  const begin = async (issueID = "ENG-1") => {
    const task = await harness.coordinator.createTask({ ...PROJECT, issueID })
    await engine.start(task.id)
    return harness.coordinator.getTask(task.id)!
  }
  return { ...harness, ports, engine, begin }
}

describe("interpolate", () => {
  test("fills known variables, blanks missing ones and keeps unknown ones", () => {
    expect(interpolate("{{issueId}}/{{ branch }} {{prNumber}} {{other}}", { issueId: "ENG-1", branch: "b" })).toBe(
      "ENG-1/b  {{other}}",
    )
  })
})

describe("happy path", () => {
  test("creates the worktree, branch and session, then sends the prompt", async () => {
    const { begin, ports } = await setup({
      baseRef: "origin/main",
      branchTemplate: "ms/{{issueId}}",
      implementationPrompt: "Implement {{issueId}} on {{branch}}",
      agent: "build",
    })
    const task = await begin()

    expect(ports.calls).toEqual(["create ENG-1 from origin/main", "branch ms/ENG-1"])
    expect(task).toMatchObject({
      status: "implementing",
      worktreeDirectory: "/wt/ENG-1",
      branch: "ms/ENG-1",
      sessions: [{ id: "ses_1", kind: "implement" }],
    })
    expect(ports.sessions[0]).toMatchObject({
      directory: "/wt/ENG-1",
      title: "ENG-1 · Implement",
      metadata: { workflowTask: task.id, kind: "implement" },
      agent: "build",
    })
    expect(ports.prompts).toEqual([{ sessionID: "ses_1", text: "Implement ENG-1 on ms/ENG-1" }])
  })

  test("empty settings skip the branch and the prompt but still create the session", async () => {
    const { begin, ports } = await setup({ branchTemplate: "  ", implementationPrompt: "" })
    const task = await begin()
    expect(ports.calls).toEqual(["create ENG-1"])
    expect(task.status).toBe("implementing")
    expect(task.branch).toBeUndefined()
    expect(ports.sessions).toHaveLength(1)
    expect(ports.prompts).toEqual([])
  })

  test("a prompt failure is a warning, not a failure", async () => {
    const { begin, ports } = await setup({ implementationPrompt: "go" })
    ports.failPrompt = new PortError("busy")
    const task = await begin()
    expect(task.status).toBe("implementing")
    expect(task.warnings).toEqual(["The implementation prompt could not be sent: busy"])
  })

  test("concurrent starts run the task once", async () => {
    const { coordinator, engine, ports } = await setup()
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    await Promise.all([engine.start(task.id), engine.start(task.id)])
    expect(ports.calls).toEqual(["create ENG-1"])
    expect(ports.sessions).toHaveLength(1)
  })
})

describe("failures and retry", () => {
  test("a setup-script failure records stderr and the leftover worktree; retry removes it and reuses the name", async () => {
    const { begin, engine, coordinator, ports } = await setup()
    ports.failCreate = { error: new PortError("Command failed (exit 3)", "npm ERR!\n"), leaveBehind: true }
    const failed = await begin()
    expect(failed).toMatchObject({
      status: "failed",
      error: {
        step: "worktree",
        message: "Command failed (exit 3)",
        output: "npm ERR!\n",
        leftoverWorktree: { directory: "/wt/ENG-1", confirmed: true },
      },
    })
    expect(failed.worktreeDirectory).toBeUndefined()

    ports.failCreate = undefined
    await engine.retry(failed.id)
    await engine.idle()
    expect(ports.calls).toEqual(["create ENG-1", "remove /wt/ENG-1 --force", "create ENG-1"])
    const retried = coordinator.getTask(failed.id)!
    expect(retried).toMatchObject({ status: "implementing", worktreeDirectory: "/wt/ENG-1" })
    expect("error" in retried).toBe(false)
  })

  test("a failure that leaves nothing behind retries without removing anything", async () => {
    const { begin, engine, ports } = await setup()
    ports.failCreate = { error: new PortError("fatal: invalid reference: nope") }
    const failed = await begin()
    expect(failed.error?.leftoverWorktree).toBeUndefined()
    ports.failCreate = undefined
    await engine.retry(failed.id)
    await engine.idle()
    expect(ports.calls).toEqual(["create ENG-1", "create ENG-1"])
  })

  test("a branch failure keeps the worktree and retry only redoes the branch", async () => {
    const { begin, engine, coordinator, ports } = await setup({ branchTemplate: "{{issueId}}" })
    ports.failBranch = new PortError("fatal: a branch named 'ENG-1' already exists")
    const failed = await begin()
    expect(failed).toMatchObject({ status: "failed", worktreeDirectory: "/wt/ENG-1", error: { step: "branch" } })

    ports.failBranch = undefined
    await engine.retry(failed.id)
    await engine.idle()
    expect(ports.calls).toEqual(["create ENG-1", "branch ENG-1", "branch ENG-1"])
    expect(coordinator.getTask(failed.id)).toMatchObject({ status: "implementing", branch: "ENG-1" })
  })

  test("a session failure retries only the session", async () => {
    const { begin, engine, coordinator, ports } = await setup()
    ports.failSession = new PortError("location unavailable")
    const failed = await begin()
    expect(failed.error).toMatchObject({ step: "session" })
    ports.failSession = undefined
    await engine.retry(failed.id)
    await engine.idle()
    expect(ports.calls).toEqual(["create ENG-1"])
    expect(coordinator.getTask(failed.id)?.status).toBe("implementing")
  })

  test("if the leftover can't be removed, the task stays failed with that reason", async () => {
    const { begin, engine, ports } = await setup()
    ports.failCreate = { error: new PortError("setup failed"), leaveBehind: true }
    const failed = await begin()
    ports.failRemove = new PortError("permission denied")
    const task = await engine.retry(failed.id)
    expect(task).toMatchObject({
      status: "failed",
      error: {
        step: "worktree",
        message: "Could not remove the previous worktree /wt/ENG-1: permission denied",
        leftoverWorktree: { directory: "/wt/ENG-1", confirmed: true },
      },
    })
  })

  test("only failed tasks can be retried", async () => {
    const { begin, engine } = await setup()
    const task = await begin()
    expect((await rejection(engine.retry(task.id))).type).toBe("invalid_state")
    expect((await rejection(engine.retry("nope"))).type).toBe("not_found")
  })
})

describe("recover", () => {
  test("resumes tasks whose worktree exists and fails ones interrupted during creation", async () => {
    const { coordinator, engine, ports } = await setup({ branchTemplate: "{{issueId}}" })
    const resumable = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    await coordinator.updateTask(resumable.id, (t) => ({ ...t, worktreeDirectory: "/wt/ENG-1" }))
    ports.worktrees.add("/wt/ENG-1")
    const interrupted = await coordinator.createTask({ ...PROJECT, issueID: "ENG-2" })
    const done = await coordinator.createTask({ ...PROJECT, issueID: "ENG-3" })
    await coordinator.updateTask(done.id, (t) => ({ ...t, status: "implementing" }))

    await engine.recover()
    await engine.idle()

    expect(ports.calls).toEqual(["branch ENG-1"])
    expect(coordinator.getTask(resumable.id)?.status).toBe("implementing")
    expect(coordinator.getTask(interrupted.id)).toMatchObject({ status: "failed", error: { step: "worktree" } })
    expect(coordinator.getTask(done.id)?.status).toBe("implementing")
  })
})

describe("recover with a leftover", () => {
  test("claims a lone unclaimed worktree named for the issue; retry removes it without force", async () => {
    const { coordinator, engine, ports } = await setup()
    const other = await coordinator.createTask({ ...PROJECT, issueID: "ENG-10" })
    await coordinator.updateTask(other.id, (t) => ({ ...t, status: "implementing", worktreeDirectory: "/wt/ENG-1" }))
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    // /wt/ENG-1 belongs to another task; /wt/ENG-10 and /wt/ENG-1x are not named for ENG-1.
    for (const dir of ["/wt/ENG-1", "/wt/ENG-1-2", "/wt/ENG-10", "/wt/ENG-1x"]) ports.worktrees.add(dir)

    await engine.recover()
    expect(coordinator.getTask(task.id)?.error?.leftoverWorktree).toEqual({ directory: "/wt/ENG-1-2", confirmed: false })

    await engine.retry(task.id)
    await engine.idle()
    expect(ports.calls).toEqual(["remove /wt/ENG-1-2", "create ENG-1"])
    expect(coordinator.getTask(task.id)).toMatchObject({ status: "implementing", worktreeDirectory: "/wt/ENG-1-2" })
  })

  test("claims nothing when the match is ambiguous", async () => {
    const { coordinator, engine, ports } = await setup()
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    ports.worktrees.add("/wt/ENG-1")
    ports.worktrees.add("/wt/ENG-1-2")
    await engine.recover()
    expect(coordinator.getTask(task.id)?.error?.leftoverWorktree).toBeUndefined()
  })
})

describe("dispose", () => {
  test("a disposed coordinator rejects writes from work still in flight", async () => {
    const { coordinator } = await setup()
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    coordinator.dispose()
    expect((await rejection(coordinator.updateTask(task.id, (t) => t))).type).toBe("disposed")
  })
})

describe("pause", () => {
  test("stops at the next step boundary and continues from there", async () => {
    const { coordinator, engine, ports } = await setup({ branchTemplate: "ms/{{issueId}}", implementationPrompt: "go" })
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    // Paused while the worktree is being created: that step finishes and is recorded, then the engine stops.
    const create = ports.createWorktree.bind(ports)
    ports.createWorktree = async (input) => {
      await coordinator.updateTask(task.id, (t) => ({ ...t, paused: { at: 1 } }))
      return create(input)
    }
    await engine.start(task.id)
    expect(ports.calls).toEqual(["create ENG-1"])
    expect(coordinator.getTask(task.id)).toMatchObject({ status: "initializing", worktreeDirectory: "/wt/ENG-1" })
    expect(engine.isRunning(task.id)).toBe(false)

    await coordinator.updateTask(task.id, (t) => ({ ...t, paused: undefined }))
    await engine.start(task.id)
    expect(ports.calls).toEqual(["create ENG-1", "branch ms/ENG-1"])
    expect(coordinator.getTask(task.id)?.status).toBe("implementing")
    expect(ports.prompts).toHaveLength(1)
  })

  test("a failure while paused unpauses, since Failed waits for Retry", async () => {
    const { coordinator, engine, ports } = await setup()
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    ports.createWorktree = async () => {
      await coordinator.updateTask(task.id, (t) => ({ ...t, paused: { at: 1 } }))
      throw new PortError("boom")
    }
    await engine.start(task.id)
    const failed = coordinator.getTask(task.id)!
    expect(failed.status).toBe("failed")
    expect(failed.paused).toBeUndefined()
  })

  test("recover leaves a paused task with a worktree alone", async () => {
    const { coordinator, engine, ports } = await setup()
    const task = await coordinator.createTask({ ...PROJECT, issueID: "ENG-1" })
    await coordinator.updateTask(task.id, (t) => ({ ...t, worktreeDirectory: "/wt/ENG-1", paused: { at: 1 } }))
    ports.worktrees.add("/wt/ENG-1")
    await engine.recover()
    await engine.idle()
    expect(ports.sessions).toEqual([])
    expect(coordinator.getTask(task.id)).toMatchObject({ status: "initializing", paused: { at: 1 } })
  })
})
