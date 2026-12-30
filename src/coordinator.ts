import { DEFAULT_ISSUE_ID_PATTERN, ENDED_STATUSES, NOTE_MAX_LENGTH, normalizeNote, Settings, type Task } from "./schema.js"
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
  /** Called after every persisted task change, with the task as it was before (undefined when created). */
  onTaskUpdated?: (task: Task, previous: Task | undefined) => void | Promise<void>
  onTaskRemoved?: (taskID: string) => void | Promise<void>
}

/**
 * The single writer of workflow state. All mutations run through `exclusive`, one at a time,
 * and are written through to storage; the in-memory map is the read model.
 */
export class Coordinator {
  private readonly tasks = new Map<string, Task>()
  private queue: Promise<unknown> = Promise.resolve()
  private disposed = false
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

  /**
   * Creates a task for an issue. With `autoStarted`, the issue is refused if it has ever had a task in the project,
   * ended or not, or auto-start has started it before; the issue is then recorded as auto-started.
   */
  createTask(input: { projectID: string; projectDirectory: string; issueID: string }, options: { autoStarted?: boolean } = {}) {
    return this.exclusive(async () => {
      const issueID = input.issueID.trim()
      const settings = await this.deps.store.getSettings(input.projectID)
      const pattern = settings.issueIdPattern || DEFAULT_ISSUE_ID_PATTERN
      if (!issueID || !new RegExp(pattern).test(issueID)) {
        throw new CoordinatorError("invalid_issue_id", `"${issueID}" does not match ${pattern}`, { issueID, pattern })
      }
      const existing = this.listTasks({ projectID: input.projectID }).filter((task) => task.issueID === issueID)
      const active = existing.find((task) => !ENDED_STATUSES.includes(task.status))
      if (active) {
        throw new CoordinatorError("duplicate", `${issueID} already has an active task`, { taskID: active.id })
      }
      if (options.autoStarted) {
        if (existing.length || (await this.deps.store.autoStarted(input.projectID)).includes(issueID)) {
          throw new CoordinatorError("already_started", `${issueID} has already had a task`, { issueID })
        }
        await this.deps.store.addAutoStarted(input.projectID, issueID)
      }
      const now = this.now()
      const task: Task = {
        id: `${input.projectID}/${issueID}/${now}`,
        projectID: input.projectID,
        projectDirectory: input.projectDirectory,
        issueID,
        ...(options.autoStarted ? { autoStarted: true } : {}),
        status: "initializing",
        statusSince: now,
        sessions: [],
        warnings: [],
        createdAt: now,
        updatedAt: now,
      }
      return this.persist(task, undefined)
    })
  }

  /** Applies `change` to the latest copy of a task and persists it. A change that alters nothing is skipped. */
  updateTask(taskID: string, change: (task: Task) => Task) {
    return this.exclusive(async () => {
      const current = this.tasks.get(taskID)
      if (!current) throw new CoordinatorError("not_found", `Unknown task ${taskID}`, { taskID })
      const changed = { ...change(structuredClone(current)), id: current.id, updatedAt: current.updatedAt }
      if (JSON.stringify(changed) === JSON.stringify(current)) return current
      const now = this.now()
      const moved = changed.status !== current.status || changed.subStatus !== current.subStatus
      return this.persist({ ...changed, updatedAt: now, ...(moved ? { statusSince: now } : {}) }, current)
    })
  }

  /** Sets or, when empty, clears the task's note. Line breaks become spaces, so the note stays on one line. */
  setNote(taskID: string, note: string | undefined) {
    const text = normalizeNote(note ?? "").slice(0, NOTE_MAX_LENGTH)
    return this.updateTask(taskID, (task) => ({ ...task, note: text || undefined }))
  }

  /** Forgets a task. Only the record is removed; its worktree and sessions are left alone. */
  deleteTask(taskID: string) {
    return this.exclusive(async () => {
      if (!this.tasks.has(taskID)) throw new CoordinatorError("not_found", `Unknown task ${taskID}`, { taskID })
      await this.deps.store.removeTask(taskID)
      this.tasks.delete(taskID)
      await this.deps.onTaskRemoved?.(taskID)
    })
  }

  getSettings(projectID: string) {
    return this.deps.store.getSettings(projectID)
  }

  /** Every project with stored settings. */
  listSettings() {
    return this.deps.store.listSettings()
  }

  saveSettings(projectID: string, input: unknown) {
    return this.exclusive(async () => {
      const parsed = Settings.safeParse(input)
      if (!parsed.success) {
        throw new CoordinatorError("invalid_settings", parsed.error.message, { message: parsed.error.message })
      }
      const settings = parsed.data
      if (!settings.projectDirectory) {
        // A GUI that doesn't send the directory mustn't make auto-start lose track of the project.
        const previous = (await this.deps.store.getSettings(projectID)).projectDirectory
        if (previous) settings.projectDirectory = previous
      }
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

  /**
   * Moves the workflow's data from one project ID to another. OpenCode does this for its own data when a folder starts
   * resolving to a new project (it archives the old one), but it doesn't know about plugin storage. Tasks keep their
   * IDs and only change `projectID`. Settings move unless both projects have their own, which are then left as they
   * are (`"kept"`) for the user to sort out; auto-start history is merged. Running again finds nothing left to move.
   */
  moveProject(from: string, to: string) {
    return this.exclusive(async () => {
      if (!from || !to || from === to) {
        throw new CoordinatorError("invalid_move", "Pick two different projects", { from, to })
      }
      const store = this.deps.store
      const tasks = this.listTasks({ projectID: from })
      for (const task of tasks) await this.persist({ ...task, projectID: to, updatedAt: this.now() }, task)

      let settings: "moved" | "kept" | "none" = "none"
      const fromSettings = await store.storedSettings(from)
      if (fromSettings) {
        const toSettings = await store.storedSettings(to)
        if (!toSettings || Object.keys(toSettings).length === 0) {
          await store.saveSettings(to, fromSettings)
          await store.removeSettings(from)
          settings = "moved"
        } else if (Object.keys(fromSettings).length === 0) {
          await store.removeSettings(from)
        } else settings = "kept"
      }

      const fromStarted = await store.autoStarted(from)
      if (fromStarted.length) {
        const toStarted = await store.autoStarted(to)
        await store.setAutoStarted(to, [...new Set([...toStarted, ...fromStarted])])
        await store.setAutoStarted(from, [])
      }
      return { tasks: tasks.length, settings, autoStarted: fromStarted.length }
    })
  }

  private async persist(input: Task, previous: Task | undefined) {
    // Drop keys set to `undefined` (e.g. a cleared error): the RPC layer can't encode them,
    // and this keeps the in-memory copy identical to what storage returns after a restart.
    const task = JSON.parse(JSON.stringify(input)) as Task
    await this.deps.store.saveTask(task)
    this.tasks.set(task.id, task)
    await this.deps.onTaskUpdated?.(task, previous)
    return task
  }

  /**
   * Stops accepting writes. Called when the plugin unloads, so work still in flight from this
   * instance can't overwrite state that the next instance has already loaded.
   */
  dispose() {
    this.disposed = true
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const guarded = () => {
      if (this.disposed) throw new CoordinatorError("disposed", "The coordinator has been unloaded", {})
      return work()
    }
    const run = this.queue.then(guarded, guarded)
    this.queue = run.catch(() => {})
    return run
  }
}
