import type { Coordinator } from "./coordinator.js"
import { currentFeedbackSession, respondingToFeedback } from "./feedback.js"
import type { Ports, SessionActivity } from "./ports.js"
import type { Task } from "./schema.js"

const SWEEP_MS = 15_000

/**
 * Flags a task whose current feedback session went idle without pushing a new commit, and clears the flag once the
 * session is busy again, a commit is pushed, or a newer feedback session starts. Session status events make this
 * quick; a periodic sweep catches anything the events missed and recalculates the flag after a restart.
 */
export class FeedbackWatcher {
  private readonly chains = new Map<string, Promise<void>>()
  private timer: ReturnType<typeof setInterval> | undefined

  constructor(
    private readonly coordinator: Coordinator,
    private readonly ports: Pick<Ports, "sessionActivity">,
    private readonly options: { log?: (message: string) => void; now?: () => number } = {},
  ) {}

  private now() {
    return (this.options.now ?? Date.now)()
  }

  start(sweepMs = SWEEP_MS) {
    this.timer ??= setInterval(() => void this.sweep(), sweepMs)
    void this.sweep()
  }

  stop() {
    clearInterval(this.timer)
    this.timer = undefined
  }

  /** Checks every task that is, or was, waiting on a feedback session. */
  sweep() {
    return Promise.all(
      this.coordinator
        .listTasks()
        .filter((t) => respondingToFeedback(t) || t.stalledFeedback)
        .map((t) => this.check(t.id)),
    ).then(() => {})
  }

  /** A task changed: a push, a new feedback session or a status change can start or end the stalled state. */
  taskUpdated(task: Task) {
    if (respondingToFeedback(task) || task.stalledFeedback) void this.check(task.id)
  }

  /** A session's status changed, from an OpenCode event. `activity` is what the event reported. */
  sessionChanged(sessionID: string, activity?: SessionActivity) {
    const task = this.coordinator.listTasks().find((t) => t.sessions.some((s) => s.id === sessionID))
    if (task) return this.check(task.id, { sessionID, activity })
  }

  /** Resolves once every queued check has run. */
  async idle() {
    while (this.chains.size) await Promise.all(this.chains.values())
  }

  /** Recalculates one task's flag. Checks of the same task run one at a time, so a newer reading always wins. */
  check(taskID: string, reported?: { sessionID: string; activity?: SessionActivity }): Promise<void> {
    const previous = this.chains.get(taskID) ?? Promise.resolve()
    const run = previous
      .then(() => this.recalculate(taskID, reported))
      .catch((error) => this.options.log?.(`task ${taskID}: ${error instanceof Error ? error.message : String(error)}`))
    this.chains.set(taskID, run)
    void run.then(() => {
      if (this.chains.get(taskID) === run) this.chains.delete(taskID)
    })
    return run
  }

  private async recalculate(taskID: string, reported?: { sessionID: string; activity?: SessionActivity }) {
    const task = this.coordinator.getTask(taskID)
    if (!task) return
    const session = respondingToFeedback(task) ? currentFeedbackSession(task) : undefined
    let stalled: Task["stalledFeedback"]
    if (session?.headSha) {
      const known = reported?.sessionID === session.id ? reported.activity : undefined
      const activity = known ?? (await this.ports.sessionActivity(session.id))
      // A session that has never finished a turn (e.g. no feedback prompt was sent) hasn't stopped yet.
      if (activity === "idle") stalled = { sessionID: session.id, headSha: session.headSha }
    }
    await this.coordinator.updateTask(taskID, (t) => {
      // The task may have moved on while OpenCode was answering; the next update checks again.
      if (stalled && (!respondingToFeedback(t) || currentFeedbackSession(t)?.id !== stalled.sessionID)) return t
      if (!stalled) return { ...t, stalledFeedback: undefined }
      // Still the same stop: keep when it was first seen.
      const same = t.stalledFeedback?.sessionID === stalled.sessionID && t.stalledFeedback.headSha === stalled.headSha
      return { ...t, stalledFeedback: { ...stalled, at: same ? t.stalledFeedback?.at : this.now() } }
    })
  }
}
