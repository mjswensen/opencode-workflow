import { type Coordinator, CoordinatorError } from "./coordinator.js"
import type { Ports } from "./ports.js"
import { ENDED_STATUSES, type HookKey, PAUSABLE_STATUSES, type Settings, type Task } from "./schema.js"
import { interpolate } from "./template.js"

const MAX_WARNINGS = 20
const DEFAULT_SCRIPT_TIMEOUT_SECONDS = 600

const isEnded = (task: Task) => ENDED_STATUSES.includes(task.status)
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Hooks a task entered between two versions of it: its status, and its Refining sub-status. */
export function enteredKeys(task: Task, previous: Task | undefined): HookKey[] {
  const keys: HookKey[] = []
  const statusChanged = task.status !== previous?.status
  if (statusChanged) keys.push(task.status)
  if (task.subStatus && (statusChanged || task.subStatus !== previous?.subStatus)) keys.push(task.subStatus)
  return keys
}

/**
 * Reacts to task changes: runs on-enter hooks, starts feedback sessions, and cleans up ended
 * tasks. Reactions run outside the coordinator's write queue, one at a time per task, and every
 * step records its progress on the task so a restart can pick up where it left off.
 */
export class Lifecycle {
  private readonly chains = new Map<string, Promise<void>>()

  constructor(
    private readonly coordinator: Coordinator,
    private readonly ports: Ports,
    private readonly options: {
      log?: (message: string) => void
      /** Whether the engine is still running the task's Initializing steps. */
      isInitializing?: (taskID: string) => boolean
      /** Called after a task is unpaused, to continue Initializing or poll the PR at once. */
      onUnpaused?: (task: Task) => void
    } = {},
  ) {}

  /** Wire to the coordinator's `onTaskUpdated`. Never blocks the caller. */
  notify(task: Task, previous: Task | undefined) {
    this.enqueue(task.id, () => this.react(task.id, previous))
  }

  /** After a restart: finish cleanups and feedback sessions that were cut off. */
  resume() {
    for (const task of this.coordinator.listTasks()) this.enqueue(task.id, () => this.react(task.id, task))
  }

  /** Resolves once every queued reaction has run. */
  async idle() {
    while (this.chains.size) await Promise.all(this.chains.values())
  }

  async abandon(taskID: string) {
    const task = this.require(taskID)
    if (isEnded(task)) throw invalidState(`The task has already ended (${task.status})`, task)
    if (task.status === "initializing" && this.options.isInitializing?.(taskID)) {
      throw invalidState("The task is still initializing; abandon it once that finishes or fails", task)
    }
    // Unpaused in the same write, so cleanup runs.
    return this.coordinator.updateTask(taskID, (t) => ({ ...t, status: "abandoned", subStatus: undefined, paused: undefined }))
  }

  /**
   * Stops the task's automation until it's unpaused. A hook or feedback session already running finishes; nothing
   * new starts after it. Pausing a paused task changes nothing.
   */
  async pause(taskID: string) {
    const task = this.require(taskID)
    if (!PAUSABLE_STATUSES.includes(task.status)) throw invalidState(`A ${task.status} task can't be paused`, task)
    return this.coordinator.updateTask(taskID, (t) => (t.paused ? t : { ...t, paused: { at: Date.now() } }))
  }

  /**
   * Starts the task's automation again and calls `onUnpaused`, which continues Initializing or polls the PR at once.
   * Clearing the flag notifies this class like any change, so a feedback session still owed for the head commit
   * starts then. Unpausing a task that isn't paused changes nothing.
   */
  async unpause(taskID: string) {
    const task = this.require(taskID)
    if (!task.paused) return task
    const updated = await this.coordinator.updateTask(taskID, (t) => ({ ...t, paused: undefined }))
    this.options.onUnpaused?.(updated)
    return updated
  }

  /** Starts a feedback session now, even if one already exists for the PR's head commit. */
  async startFeedbackSession(taskID: string) {
    const task = this.require(taskID)
    refuseWhilePaused(task)
    if (isEnded(task) || !task.pr || !task.worktreeDirectory) {
      throw invalidState("A feedback session needs an open task with a PR", task)
    }
    await this.serialized(taskID, () => this.createFeedbackSession(taskID))
    return this.require(taskID)
  }

  /**
   * Starts an empty session in the task's worktree for the user. It's only recorded for linking and cleanup; the
   * task's state doesn't change. Queued with the task's other reactions, so it can't slip in behind a cleanup.
   */
  async startAdhocSession(taskID: string) {
    const ready = () => {
      const task = this.require(taskID)
      refuseWhilePaused(task)
      if (isEnded(task) || !task.worktreeDirectory) throw invalidState("A session needs an open task with a worktree", task)
      return { task, directory: task.worktreeDirectory }
    }
    ready()
    return this.serialized(taskID, async () => {
      // The task may have ended while this waited its turn.
      const { task, directory } = ready()
      const settings = await this.coordinator.getSettings(task.projectID)
      const { id } = await this.ports.createSession({
        directory,
        title: `${task.issueID} · Ask`,
        metadata: { workflowTask: task.id, kind: "adhoc" },
        agent: settings.agent || undefined,
        model: settings.model,
      })
      const updated = await this.coordinator.updateTask(taskID, (t) => ({
        ...t,
        adhocSessions: [...(t.adhocSessions ?? []), { id, createdAt: Date.now() }],
      }))
      return { task: updated, sessionID: id }
    })
  }

  /** Runs a hook again regardless of whether it already ran for this head SHA. */
  async rerunHook(taskID: string, key?: HookKey) {
    const task = this.require(taskID)
    refuseWhilePaused(task)
    const hook = key ?? task.subStatus ?? task.status
    const settings = await this.coordinator.getSettings(task.projectID)
    const script = settings.hooks?.[hook]?.trim()
    if (!script) throw invalidState(`No hook is configured for ${hook}`, task)
    await this.serialized(taskID, async () => {
      const latest = this.require(taskID)
      await this.runHook(latest, hook, script, settings)
      await this.recordHookSha(latest, hook)
    })
    return this.require(taskID)
  }

  private enqueue(taskID: string, work: () => Promise<void>) {
    void this.serialized(taskID, work).catch((error) => this.options.log?.(`task ${taskID}: ${message(error)}`))
  }

  private serialized<T>(taskID: string, work: () => Promise<T>): Promise<T> {
    const previous = this.chains.get(taskID) ?? Promise.resolve()
    const run = previous.then(work)
    const settled = run.then(
      () => {},
      () => {},
    )
    this.chains.set(taskID, settled)
    void settled.then(() => {
      if (this.chains.get(taskID) === settled) this.chains.delete(taskID)
    })
    return run
  }

  private async react(taskID: string, previous: Task | undefined) {
    const task = this.coordinator.getTask(taskID)
    if (!task) return
    if (isEnded(task)) return this.cleanup(taskID)
    // Checked again before each step: the task may be paused while a hook runs.
    if (task.paused) return
    const settings = await this.coordinator.getSettings(task.projectID)
    for (const key of enteredKeys(task, previous)) {
      const latest = this.coordinator.getTask(taskID)
      const script = settings.hooks?.[key]?.trim()
      if (!latest || latest.paused || !script) continue
      const sha = latest.pr?.headSha
      if (sha && latest.hookShas?.[key] === sha) continue // already ran for this commit
      await this.runHook(latest, key, script, settings)
      await this.recordHookSha(latest, key)
    }
    const latest = this.coordinator.getTask(taskID)
    if (
      latest &&
      !latest.paused &&
      latest.status === "refining" &&
      latest.subStatus === "responding_to_feedback" &&
      latest.pr?.headSha &&
      latest.lastFeedbackSha !== latest.pr.headSha
    ) {
      await this.createFeedbackSession(taskID)
    }
  }

  private async createFeedbackSession(taskID: string) {
    const task = this.require(taskID)
    if (!task.worktreeDirectory || !task.pr) return
    const settings = await this.coordinator.getSettings(task.projectID)
    const headSha = task.pr.headSha
    let sessionID: string | undefined
    let warning: string | undefined
    try {
      const session = await this.ports.createSession({
        directory: task.worktreeDirectory,
        title: `${task.issueID} · Feedback`,
        metadata: { workflowTask: task.id, kind: "feedback" },
        agent: settings.agent || undefined,
        model: settings.model,
      })
      sessionID = session.id
      const prompt = settings.feedbackPrompt
        ? interpolate(settings.feedbackPrompt, {
            issueId: task.issueID,
            prNumber: task.pr.number,
            prUrl: task.pr.url,
            branch: task.branch,
            feedback: (task.feedback ?? []).map((item) => `- ${item}`).join("\n"),
          }).trim()
        : ""
      if (prompt) {
        await this.ports.prompt(session.id, prompt).catch((error) => {
          warning = `The feedback prompt could not be sent: ${message(error)}`
        })
      }
    } catch (error) {
      // Recorded against this commit anyway, so a broken setup doesn't retry on every poll.
      warning = `A feedback session could not be created: ${message(error)}`
    }
    await this.coordinator.updateTask(taskID, (t) => ({
      ...t,
      ...(headSha ? { lastFeedbackSha: headSha } : {}),
      sessions: sessionID
        ? [...t.sessions, { id: sessionID, kind: "feedback" as const, createdAt: Date.now(), ...(headSha ? { headSha } : {}) }]
        : t.sessions,
      warnings: warning ? withWarning(t.warnings, warning) : t.warnings,
    }))
  }

  /** Complete, Closed or Abandoned: archive sessions, run the status hook, then remove the worktree. */
  private async cleanup(taskID: string) {
    let task = this.require(taskID)
    const settings = await this.coordinator.getSettings(task.projectID)

    if (!task.cleanup?.archived) {
      const warnings: string[] = []
      const ids = new Set([...task.sessions, ...(task.adhocSessions ?? [])].map((s) => s.id))
      if (task.worktreeDirectory && this.ports.directoryExists(task.worktreeDirectory)) {
        try {
          for (const id of await this.ports.listOpenSessions(task.worktreeDirectory)) ids.add(id)
        } catch (error) {
          warnings.push(`Could not list the worktree's sessions: ${message(error)}`)
        }
      }
      for (const id of ids) {
        await this.ports.archiveSession(id).catch((error) => warnings.push(`Could not archive ${id}: ${message(error)}`))
      }
      task = await this.coordinator.updateTask(taskID, (t) => ({
        ...t,
        cleanup: { ...t.cleanup, archived: true },
        warnings: warnings.reduce(withWarning, t.warnings),
      }))
    }

    if (!task.cleanup?.hookRun) {
      const script = settings.hooks?.[task.status]?.trim()
      if (script) await this.runHook(task, task.status, script, settings)
      task = await this.coordinator.updateTask(taskID, (t) => ({ ...t, cleanup: { ...t.cleanup, hookRun: true } }))
    }

    if (!task.cleanup?.worktree) {
      const directories = [task.worktreeDirectory, task.error?.leftoverWorktree?.directory].filter(
        (d): d is string => !!d && this.ports.directoryExists(d),
      )
      const kept: string[] = []
      for (const directory of directories) {
        try {
          // Never forced: a worktree with uncommitted work is kept for the user to deal with.
          await this.ports.removeWorktree({
            projectID: task.projectID,
            projectDirectory: task.projectDirectory,
            directory,
            force: false,
          })
        } catch (error) {
          kept.push(`Kept the worktree ${directory}: ${message(error)}`)
        }
      }
      await this.coordinator.updateTask(taskID, (t) => ({
        ...t,
        cleanup: { ...t.cleanup, worktree: kept.length ? "kept" : directories.length ? "removed" : "none" },
        warnings: kept.reduce(withWarning, t.warnings),
      }))
    }
  }

  private async runHook(task: Task, key: HookKey, script: string, settings: Settings) {
    const worktree = task.worktreeDirectory && this.ports.directoryExists(task.worktreeDirectory)
    const cwd = worktree ? task.worktreeDirectory! : task.projectDirectory
    let failure: string | undefined
    try {
      const result = await this.ports.runScript({
        command: script,
        cwd,
        timeoutMs: (settings.scriptTimeoutSeconds ?? DEFAULT_SCRIPT_TIMEOUT_SECONDS) * 1000,
        env: {
          ISSUE_ID: task.issueID,
          PR_NUMBER: task.pr ? String(task.pr.number) : "",
          PR_URL: task.pr?.url ?? "",
          BRANCH: task.branch ?? "",
          TASK_STATUS: task.status,
          TASK_HOOK: key,
          WORKTREE_DIR: worktree ? task.worktreeDirectory! : "",
          PROJECT_DIR: task.projectDirectory,
        },
      })
      if (result.timedOut) failure = `The ${key} hook timed out`
      else if (result.exitCode !== 0) {
        const detail = result.stderr.trim().split("\n").slice(-3).join(" ")
        failure = `The ${key} hook failed (exit ${result.exitCode})${detail ? `: ${detail}` : ""}`
      }
    } catch (error) {
      failure = `The ${key} hook could not run: ${message(error)}`
    }
    this.options.log?.(`task ${task.id}: ${failure ?? `ran the ${key} hook`}`)
    if (failure) {
      const text = failure
      await this.coordinator.updateTask(task.id, (t) => ({ ...t, warnings: withWarning(t.warnings, text) }))
    }
  }

  private async recordHookSha(task: Task, key: HookKey) {
    const sha = task.pr?.headSha
    if (!sha) return
    await this.coordinator.updateTask(task.id, (t) => ({ ...t, hookShas: { ...t.hookShas, [key]: sha } }))
  }

  private require(taskID: string) {
    const task = this.coordinator.getTask(taskID)
    if (!task) throw new CoordinatorError("not_found", `Unknown task ${taskID}`, { taskID })
    return task
  }
}

function invalidState(text: string, task: Task) {
  return new CoordinatorError("invalid_state", text, { status: task.status })
}

/** While paused, only Unpause and Abandon act on a task. */
export function refuseWhilePaused(task: Task) {
  if (task.paused) throw invalidState("The task is paused; unpause it first", task)
}

function withWarning(warnings: string[], warning: string): string[] {
  if (warnings.at(-1) === warning) return warnings
  return [...warnings, warning].slice(-MAX_WARNINGS)
}
