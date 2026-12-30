import { describe, expect, test } from "bun:test"
import { CoordinatorError } from "../src/coordinator.js"
import { MemoryKV, makeCoordinator as setup, rejection } from "./support.js"

const input = { projectID: "p1", projectDirectory: "/repo", issueID: "ENG-1" }

describe("createTask", () => {
  test("creates an initializing task, persists it and emits an update", async () => {
    const { kv, coordinator, events } = setup()
    const task = await coordinator.createTask({ ...input, issueID: "  ENG-1 " })
    expect(task).toMatchObject({ issueID: "ENG-1", status: "initializing", sessions: [], warnings: [] })
    expect(kv.data.get(`task/${task.id}`)).toEqual(task)
    expect(events).toEqual([{ task, previousStatus: undefined }])
  })

  test("rejects IDs that fail the default pattern", async () => {
    const { coordinator } = setup()
    const error = await rejection(coordinator.createTask({ ...input, issueID: "ENG-1; rm -rf ~" }))
    expect(error).toBeInstanceOf(CoordinatorError)
    expect(error.type).toBe("invalid_issue_id")
  })

  test("uses the project's issue ID pattern", async () => {
    const { coordinator } = setup()
    await coordinator.saveSettings("p1", { issueIdPattern: "^ENG-\\d+$" })
    expect((await rejection(coordinator.createTask({ ...input, issueID: "OPS-1" }))).type).toBe("invalid_issue_id")
    await expect(coordinator.createTask(input)).resolves.toMatchObject({ issueID: "ENG-1" })
  })

  test("refuses a duplicate while the issue has an active task", async () => {
    const { coordinator } = setup()
    const first = await coordinator.createTask(input)
    const error = await rejection(coordinator.createTask(input))
    expect(error.type).toBe("duplicate")
    expect(error.data).toEqual({ taskID: first.id })
  })

  test("serializes concurrent creates so only one wins", async () => {
    const { coordinator } = setup()
    const results = await Promise.allSettled([coordinator.createTask(input), coordinator.createTask(input)])
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"])
  })

  test("allows a new task once the earlier one has ended", async () => {
    const { coordinator } = setup()
    const first = await coordinator.createTask(input)
    await coordinator.updateTask(first.id, (task) => ({ ...task, status: "complete" }))
    const second = await coordinator.createTask(input)
    expect(second.id).not.toBe(first.id)
  })

  test("the same issue ID in another project is independent", async () => {
    const { coordinator } = setup()
    await coordinator.createTask(input)
    await expect(coordinator.createTask({ ...input, projectID: "p2" })).resolves.toBeDefined()
  })
})

describe("updateTask", () => {
  test("reports the previous status and keeps the ID", async () => {
    const { coordinator, events } = setup()
    const task = await coordinator.createTask(input)
    const next = await coordinator.updateTask(task.id, (t) => ({ ...t, id: "hijack", status: "implementing" }))
    expect(next.id).toBe(task.id)
    expect(next.updatedAt).toBeGreaterThan(task.updatedAt)
    expect(events.at(-1)).toEqual({ task: next, previousStatus: "initializing" })
  })

  test("drops keys set to undefined, so the task is encodable and matches storage", async () => {
    const { coordinator } = setup()
    const task = await coordinator.createTask(input)
    await coordinator.updateTask(task.id, (t) => ({ ...t, error: { message: "x", at: 1 } }))
    const cleared = await coordinator.updateTask(task.id, (t) => ({ ...t, error: undefined }))
    expect("error" in cleared).toBe(false)
    expect("error" in coordinator.getTask(task.id)!).toBe(false)
  })

  test("records when the task entered its status and sub-status", async () => {
    const { coordinator } = setup()
    const task = await coordinator.createTask(input)
    expect(task.statusSince).toBe(task.createdAt)
    const refining = await coordinator.updateTask(task.id, (t) => ({ ...t, status: "refining", subStatus: "awaiting_ci" }))
    expect(refining.statusSince).toBe(refining.updatedAt)
    const warned = await coordinator.updateTask(task.id, (t) => ({ ...t, warnings: ["w"] }))
    expect(warned.statusSince).toBe(refining.statusSince) // other changes keep it
    const sub = await coordinator.updateTask(task.id, (t) => ({ ...t, subStatus: "responding_to_feedback" }))
    expect(sub.statusSince).toBe(sub.updatedAt)
  })

  test("fails for unknown tasks", async () => {
    const { coordinator } = setup()
    expect((await rejection(coordinator.updateTask("nope", (t) => t))).type).toBe("not_found")
  })
})

describe("setNote", () => {
  test("sets the note on one line, and clears it when empty", async () => {
    const { coordinator } = setup()
    const task = await coordinator.createTask(input)
    const noted = await coordinator.setNote(task.id, "  waiting on\n design  ")
    expect(noted.note).toBe("waiting on design")
    expect(noted.status).toBe(task.status)
    const cleared = await coordinator.setNote(task.id, "   ")
    expect("note" in cleared).toBe(false)
    await coordinator.setNote(task.id, "again")
    expect("note" in (await coordinator.setNote(task.id, undefined))).toBe(false)
  })

  test("keeps at most 256 characters", async () => {
    const { coordinator } = setup()
    const task = await coordinator.createTask(input)
    expect((await coordinator.setNote(task.id, "x".repeat(300))).note).toHaveLength(256)
  })

  test("fails for unknown tasks", async () => {
    const { coordinator } = setup()
    expect((await rejection(coordinator.setNote("nope", "x"))).type).toBe("not_found")
  })
})

describe("deleteTask", () => {
  test("removes the record from memory and storage", async () => {
    const { kv, coordinator } = setup()
    const task = await coordinator.createTask(input)
    await coordinator.deleteTask(task.id)
    expect(coordinator.getTask(task.id)).toBeUndefined()
    expect(kv.data.has(`task/${task.id}`)).toBe(false)
    expect((await rejection(coordinator.deleteTask(task.id))).type).toBe("not_found")
  })
})

describe("settings", () => {
  test("default to empty and round-trip per project", async () => {
    const { coordinator } = setup()
    expect(await coordinator.getSettings("p1")).toEqual({})
    await coordinator.saveSettings("p1", { implementationPrompt: "Work on {{issueId}}", hooks: { refining: "x" } })
    expect(await coordinator.getSettings("p1")).toEqual({
      implementationPrompt: "Work on {{issueId}}",
      hooks: { refining: "x" },
    })
    expect(await coordinator.getSettings("p2")).toEqual({})
  })

  test("rejects invalid regexes and unknown shapes", async () => {
    const { coordinator } = setup()
    expect((await rejection(coordinator.saveSettings("p1", { issueIdPattern: "(" }))).type).toBe("invalid_settings")
    expect((await rejection(coordinator.saveSettings("p1", { pollIntervalSeconds: 1 }))).type).toBe("invalid_settings")
  })
})

describe("load", () => {
  test("restores tasks from storage and skips corrupt records", async () => {
    const first = setup()
    const task = await first.coordinator.createTask(input)
    first.kv.data.set("task/garbage", { nope: true })

    const second = setup(first.kv)
    await second.coordinator.load()
    expect(second.coordinator.listTasks()).toEqual([task])
  })

  test("pages through more than one scan page", async () => {
    const kv = new MemoryKV()
    const { coordinator } = setup(kv)
    for (let i = 0; i < 150; i++) await coordinator.createTask({ ...input, issueID: `ENG-${i}` })
    const restored = setup(kv)
    await restored.coordinator.load()
    expect(restored.coordinator.listTasks()).toHaveLength(150)
  })
})

describe("moveProject", () => {
  test("moves tasks, settings and auto-start history to the new project", async () => {
    const { kv, coordinator, events } = setup()
    await coordinator.saveSettings("old", { implementationPrompt: "go {{issueId}}", projectDirectory: "/repo" })
    const task = await coordinator.createTask({ ...input, projectID: "old" }, { autoStarted: true })
    events.length = 0

    expect(await coordinator.moveProject("old", "new")).toEqual({ tasks: 1, settings: "moved", autoStarted: 1 })

    const moved = coordinator.getTask(task.id)
    expect(moved).toMatchObject({ id: task.id, projectID: "new", projectDirectory: "/repo" })
    expect(kv.data.get(`task/${task.id}`)).toEqual(moved)
    expect(events.map((e) => e.task.projectID)).toEqual(["new"])
    expect(await coordinator.getSettings("new")).toMatchObject({ implementationPrompt: "go {{issueId}}" })
    expect(kv.data.has("settings/old")).toBe(false)
    expect(kv.data.get("autostarted/new")).toEqual(["ENG-1"])
    expect(kv.data.has("autostarted/old")).toBe(false)
    // Auto-start remembers the issue under the new project, so it isn't started again.
    expect((await rejection(coordinator.createTask({ ...input, projectID: "new" }, { autoStarted: true }))).type).toBe(
      "duplicate",
    )
  })

  test("leaves both projects' settings alone when each has its own, and merges auto-start history", async () => {
    const { kv, coordinator } = setup()
    await coordinator.saveSettings("old", { implementationPrompt: "old" })
    await coordinator.saveSettings("new", { implementationPrompt: "new" })
    kv.data.set("autostarted/old", ["A-1"])
    kv.data.set("autostarted/new", ["A-2"])

    expect(await coordinator.moveProject("old", "new")).toEqual({ tasks: 0, settings: "kept", autoStarted: 1 })
    expect(await coordinator.getSettings("old")).toEqual({ implementationPrompt: "old" })
    expect(await coordinator.getSettings("new")).toEqual({ implementationPrompt: "new" })
    expect(kv.data.get("autostarted/new")).toEqual(["A-2", "A-1"])
  })

  test("does nothing the second time", async () => {
    const { coordinator } = setup()
    await coordinator.saveSettings("old", { implementationPrompt: "x" })
    await coordinator.moveProject("old", "new")
    expect(await coordinator.moveProject("old", "new")).toEqual({ tasks: 0, settings: "none", autoStarted: 0 })
  })

  test("refuses a move onto itself", async () => {
    const { coordinator } = setup()
    expect((await rejection(coordinator.moveProject("p1", "p1"))).type).toBe("invalid_move")
  })
})
