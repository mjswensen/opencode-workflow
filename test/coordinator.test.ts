import { describe, expect, test } from "bun:test"
import { Coordinator, CoordinatorError } from "../src/coordinator.js"
import type { Task } from "../src/schema.js"
import { type KV, Store } from "../src/store.js"

class MemoryKV implements KV {
  readonly data = new Map<string, unknown>()
  async get(key: string) {
    return structuredClone(this.data.get(key))
  }
  async set(key: string, value: unknown) {
    this.data.set(key, structuredClone(value))
  }
  async remove(key: string) {
    this.data.delete(key)
  }
  async scan({ prefix, after, limit = 100 }: { prefix: string; after?: string; limit?: number }) {
    const keys = [...this.data.keys()].filter((k) => k.startsWith(prefix) && (!after || k > after)).sort()
    const page = keys.slice(0, limit)
    return {
      entries: page.map((key) => ({ key, value: structuredClone(this.data.get(key)) })),
      next: keys.length > limit ? page.at(-1) : undefined,
    }
  }
}

function setup(kv = new MemoryKV()) {
  let clock = 1_000
  const events: { task: Task; previousStatus?: string }[] = []
  const coordinator = new Coordinator({
    store: new Store(kv),
    now: () => clock++,
    onTaskUpdated: (task, previousStatus) => void events.push({ task, previousStatus }),
  })
  return { kv, coordinator, events }
}

const input = { projectID: "p1", projectDirectory: "/repo", issueID: "ENG-1" }

async function rejection(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error as CoordinatorError<string, unknown>
  }
  throw new Error("expected rejection")
}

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

  test("fails for unknown tasks", async () => {
    const { coordinator } = setup()
    expect((await rejection(coordinator.updateTask("nope", (t) => t))).type).toBe("not_found")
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
