import { describe, expect, test } from "bun:test"
import { createTaskThroughCoordinator, publishCreateTask } from "../src/bridge.js"
import { createTaskTool, describe as describeError, type ToolLocation } from "../src/tool.js"
import { makeCoordinator, rejection } from "./support.js"

const HOME = "/Users/me"
const WORKTREE: ToolLocation = { directory: "/repo/.worktrees/ENG-1", project: { id: "p1", canonical: "/repo" } }

async function setup(location: ToolLocation = WORKTREE) {
  const harness = makeCoordinator()
  await harness.coordinator.load()
  const tool = createTaskTool({
    location,
    home: HOME,
    createTask: async (input) => ({ task: await harness.coordinator.createTask(input) }),
  })
  const run = (input: unknown) => tool.execute(input)
  return { ...harness, tool, run }
}

describe("workflow_create_task", () => {
  test("creates a task in the session's project, like New task", async () => {
    const { coordinator, run } = await setup()
    const result = await run({ issueID: " ENG-7 " })
    const [task] = coordinator.listTasks()
    expect(task).toMatchObject({ projectID: "p1", projectDirectory: "/repo", issueID: "ENG-7", status: "initializing" })
    expect(result.metadata).toEqual({ taskID: task!.id })
    expect(result.content).toContain(task!.id)
  })

  test("reports an issue that already has a task in progress, with that task's ID", async () => {
    const { coordinator, run } = await setup()
    await run({ issueID: "ENG-7" })
    const existing = coordinator.listTasks()[0]!.id
    const error = await rejection(run({ issueID: "ENG-7" }))
    expect(error.message).toContain("ENG-7 already has an active task")
    expect(error.message).toContain(existing)
    expect(coordinator.listTasks()).toHaveLength(1)
  })

  test("reports an issue ID that doesn't match the project's pattern", async () => {
    const { coordinator, run } = await setup()
    await coordinator.saveSettings("p1", { issueIdPattern: "^ENG-\\d+$" })
    const error = await rejection(run({ issueID: "nope" }))
    expect(error.message).toContain('"nope" does not match ^ENG-\\d+$')
    expect(coordinator.listTasks()).toHaveLength(0)
  })

  test("refuses a session in the home directory, which has no project", async () => {
    const { coordinator, run } = await setup({ directory: HOME, project: { id: "global", canonical: HOME } })
    const error = await rejection(run({ issueID: "ENG-7" }))
    expect(error.message).toContain("isn't in a project")
    expect(coordinator.listTasks()).toHaveLength(0)
  })

  test("refuses input without an issue ID", async () => {
    const { run } = await setup()
    expect((await rejection(run({}))).message).toContain("Invalid input")
  })

  test("reports RPC errors, which are plain objects", () => {
    const error = { type: "duplicate", message: "ENG-7 already has an active task", data: { taskID: "p1/ENG-7/1" } }
    expect(describeError(error)).toBe("ENG-7 already has an active task (task p1/ENG-7/1)")
    expect(describeError("boom")).toBe("boom")
  })
})

describe("coordinator bridge", () => {
  test("reaches the published coordinator, and fails clearly when none is running", async () => {
    const input = { projectID: "p1", projectDirectory: "/repo", issueID: "ENG-7" }
    expect((await rejection(createTaskThroughCoordinator(input))).message).toContain("coordinator isn't running")

    const { coordinator } = makeCoordinator()
    await coordinator.load()
    const unpublish = publishCreateTask(async (i) => ({ task: await coordinator.createTask(i) }))
    const { task } = await createTaskThroughCoordinator(input)
    expect(coordinator.getTask(task.id)?.issueID).toBe("ENG-7")

    unpublish()
    expect((await rejection(createTaskThroughCoordinator(input))).message).toContain("coordinator isn't running")
  })

  test("withdrawing an old coordinator leaves its replacement published", async () => {
    const input = { projectID: "p1", projectDirectory: "/repo", issueID: "ENG-7" }
    const replacement = async () => ({ task: { id: "new" } as never })
    const unpublishOld = publishCreateTask(async () => ({ task: { id: "old" } as never }))
    const unpublishNew = publishCreateTask(replacement)
    unpublishOld()
    expect((await createTaskThroughCoordinator(input)).task.id).toBe("new")
    unpublishNew()
  })
})
