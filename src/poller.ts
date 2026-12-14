import { type Coordinator, CoordinatorError } from "./coordinator.js"
import { choosePr, evaluate } from "./evaluate.js"
import type { GitHub } from "./github.js"
import { refuseWhilePaused } from "./lifecycle.js"
import type { Status, Task } from "./schema.js"

/** Statuses whose PR state the poller follows. */
export const POLLED_STATUSES: ReadonlySet<Status> = new Set(["implementing", "draft", "refining", "ready_to_merge"])

export const DEFAULT_POLL_SECONDS = 60
export const DEFAULT_CI_POLL_SECONDS = 20
const TICK_MS = 5_000

/**
 * One loop for every task. Each tick polls the tasks that are due, one at a time, and writes a
 * task only when something about it changed.
 */
export class Poller {
  private readonly lastPolled = new Map<string, number>()
  private timer: ReturnType<typeof setInterval> | undefined
  private ticking: Promise<void> | undefined

  constructor(
    private readonly coordinator: Coordinator,
    private readonly github: GitHub,
    private readonly options: {
      now?: () => number
      log?: (message: string) => void
      /** Called after a poll changes a task's status, e.g. to run hooks. */
      onStatusChange?: (task: Task, previous: Status) => void | Promise<void>
    } = {},
  ) {}

  start(tickMs = TICK_MS) {
    this.timer ??= setInterval(() => void this.tick(), tickMs)
    void this.tick()
  }

  stop() {
    clearInterval(this.timer)
    this.timer = undefined
  }

  /** Polls every due task. Overlapping calls share the tick in progress. */
  tick(): Promise<void> {
    this.ticking ??= this.pollDue().finally(() => (this.ticking = undefined))
    return this.ticking
  }

  /** Polls one task right away, regardless of its interval. A paused task isn't polled. */
  async pollNow(taskID: string) {
    const task = this.coordinator.getTask(taskID)
    if (task && !task.paused) await this.poll(task)
  }

  /**
   * Marks a Draft task's PR ready for review on GitHub, then polls it at once so the task leaves Draft without waiting
   * for its interval. A failure from GitHub is a `github_failed` error, with gh's message.
   */
  async markReady(taskID: string) {
    const task = this.coordinator.getTask(taskID)
    if (!task) throw new CoordinatorError("not_found", `Unknown task ${taskID}`, { taskID })
    refuseWhilePaused(task)
    if (task.status !== "draft" || !task.pr || !task.worktreeDirectory) {
      throw new CoordinatorError("invalid_state", "Only a Draft task's PR can be marked ready", { status: task.status })
    }
    try {
      await this.github.markReady(task.worktreeDirectory, task.pr.number)
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new CoordinatorError("github_failed", message, { message })
    }
    await this.pollNow(taskID)
    return this.coordinator.getTask(taskID)!
  }

  private now() {
    return (this.options.now ?? Date.now)()
  }

  private async pollDue() {
    const settings = new Map<string, Awaited<ReturnType<Coordinator["getSettings"]>>>()
    for (const task of this.coordinator.listTasks()) {
      if (!POLLED_STATUSES.has(task.status) || task.paused || !task.worktreeDirectory) continue
      if (!settings.has(task.projectID)) settings.set(task.projectID, await this.coordinator.getSettings(task.projectID))
      const s = settings.get(task.projectID)!
      const seconds =
        task.subStatus === "awaiting_ci"
          ? (s.ciPollIntervalSeconds ?? DEFAULT_CI_POLL_SECONDS)
          : (s.pollIntervalSeconds ?? DEFAULT_POLL_SECONDS)
      const last = this.lastPolled.get(task.id)
      if (last !== undefined && this.now() - last < seconds * 1000) continue
      await this.poll(task)
    }
  }

  private async poll(task: Task) {
    this.lastPolled.set(task.id, this.now())
    const directory = task.worktreeDirectory
    if (!directory) return
    let patch: Partial<Task>
    try {
      const branch = await this.github.currentBranch(directory)
      const pr = branch ? choosePr(await this.github.pullRequests(directory, branch), task.createdAt) : undefined
      const result = evaluate(pr)
      patch = {
        branch,
        pr: pr && { number: pr.number, url: pr.url, title: pr.title || undefined, headSha: pr.headSha },
        status: result.status,
        subStatus: result.subStatus,
        feedback: result.feedback.length ? result.feedback : undefined,
        pollError: undefined,
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      this.options.log?.(`polling ${task.id} failed: ${message}`)
      patch = { pollError: message }
    }

    let previous: Status | undefined
    const updated = await this.coordinator.updateTask(task.id, (t) => {
      // The task may have moved on (e.g. abandoned) or been paused while GitHub was answering.
      if (!POLLED_STATUSES.has(t.status) || t.paused) return t
      previous = t.status
      return { ...t, ...patch }
    })
    if (previous && updated.status !== previous) await this.options.onStatusChange?.(updated, previous)
  }
}
