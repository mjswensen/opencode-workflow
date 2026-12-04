import { DEFAULT_ISSUE_ID_PATTERN, ENDED_STATUSES, Settings, type Status, type Task } from "./schema.js"
import type { Store } from "./store.js"

export class CoordinatorError<T extends string, D> extends Error {
  constructor(
    readonly type: T,
    message: string,
    readonly data: D,
  ) {
    super(message)
  }
}

export interface CoordinatorDeps {
  store: Store
  now?: () => number
  /** Called after every persisted task change. */
  onTaskUpdated?: (task: Task, previousStatus: Status | undefined) => void | Promise<void>
}

/**
 * The single writer of workflow state. All mutations run through `exclusive`, one at a time,
 * and are written through to storage; the in-memory map is the read model.
 */
export class Coordinator {
  private readonly tasks = new Map<string, Task>()
  private queue: Promise<unknown> = Promise.resolve()
  private readonly now: () => number

  constructor(private readonly deps: CoordinatorDeps) {
    this.now = deps.now ?? Date.now
  }

  async load() {
    this.tasks.clear()
    for (const task of await this.deps.store.loadTasks()) this.tasks.set(task.id, task)
  }

  listTasks(filter: { projectID?: string } = {}): Task[] {
    return [...this.tasks.values()]
      .filter((task) => !filter.projectID || task.projectID === filter.projectID)
      .sort((a, b) => a.createdAt - b.createdAt)
  }

  getTask(taskID: string): Task | undefined {
    return this.tasks.get(taskID)
  }

  createTask(input: { projectID: string; projectDirectory: string; issueID: string }) {
    return this.exclusive(async () => {
      const issueID = input.issueID.trim()
      const settings = await this.deps.store.getSettings(input.projectID)
      const pattern = settings.issueIdPattern || DEFAULT_ISSUE_ID_PATTERN
      if (!issueID || !new RegExp(pattern).test(issueID)) {
        throw new CoordinatorError("invalid_issue_id", `"${issueID}" does not match ${pattern}`, { issueID, pattern })
      }
      const active = this.listTasks({ projectID: input.projectID }).find(
        (task) => task.issueID === issueID && !ENDED_STATUSES.includes(task.status),
      )
      if (active) {
        throw new CoordinatorError("duplicate", `${issueID} already has an active task`, { taskID: active.id })
      }
      const now = this.now()
      const task: Task = {
        id: `${input.projectID}/${issueID}/${now}`,
        projectID: input.projectID,
        projectDirectory: input.projectDirectory,
        issueID,
        status: "initializing",
        sessions: [],
        warnings: [],
        createdAt: now,
        updatedAt: now,
      }
      await this.persist(task, undefined)
      return task
    })
  }

  /** Applies `change` to the latest copy of a task and persists it. */
  updateTask(taskID: string, change: (task: Task) => Task) {
    return this.exclusive(async () => {
      const current = this.tasks.get(taskID)
      if (!current) throw new CoordinatorError("not_found", `Unknown task ${taskID}`, { taskID })
      const next = { ...change(structuredClone(current)), id: current.id, updatedAt: this.now() }
      await this.persist(next, current.status)
      return next
    })
  }

  getSettings(projectID: string) {
    return this.deps.store.getSettings(projectID)
  }

  saveSettings(projectID: string, input: unknown) {
    return this.exclusive(async () => {
      const parsed = Settings.safeParse(input)
      if (!parsed.success) {
        throw new CoordinatorError("invalid_settings", parsed.error.message, { message: parsed.error.message })
      }
      const settings = parsed.data
      if (settings.issueIdPattern) {
        try {
          new RegExp(settings.issueIdPattern)
        } catch (error) {
          const message = `Invalid issue ID pattern: ${(error as Error).message}`
          throw new CoordinatorError("invalid_settings", message, { message })
        }
      }
      await this.deps.store.saveSettings(projectID, settings)
      return settings
    })
  }

  private async persist(task: Task, previousStatus: Status | undefined) {
    await this.deps.store.saveTask(task)
    this.tasks.set(task.id, task)
    await this.deps.onTaskUpdated?.(task, previousStatus)
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.queue.then(work, work)
    this.queue = run.catch(() => {})
    return run
  }
}
