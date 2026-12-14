import { basename } from "node:path"
import { type Coordinator, CoordinatorError } from "./coordinator.js"
import { PortError, type Ports } from "./ports.js"
import type { FailedStep, Task } from "./schema.js"
import { interpolate } from "./template.js"

/** OpenCode names worktrees `<name>`, or `<name>-2` … `<name>-10` on collision. */
const isNamedFor = (directory: string, issueID: string) => {
  const name = basename(directory)
  return name === issueID || (name.startsWith(`${issueID}-`) && /^\d+$/.test(name.slice(issueID.length + 1)))
}

const describe = (error: unknown) =>
  error instanceof PortError
    ? { message: error.message, ...(error.output ? { output: error.output } : {}) }
    : { message: error instanceof Error ? error.message : String(error) }

/**
 * Drives tasks through Initializing → Implementing. Every step records its result on the task
 * before the next begins, so a restart can resume (or fail cleanly) from storage.
 */
export class Engine {
  private readonly running = new Map<string, Promise<void>>()

  constructor(
    private readonly coordinator: Coordinator,
    private readonly ports: Ports,
    private readonly log: (message: string) => void = () => {},
  ) {}

  /**
   * Runs the task's remaining Initializing steps. Callers normally don't await it; the returned
   * promise never rejects. A second call while a run is in flight returns the same run.
   */
  start(taskID: string): Promise<void> {
    const existing = this.running.get(taskID)
    if (existing) return existing
    const run = this.initialize(taskID)
      .catch((error) => this.log(`task ${taskID} stopped unexpectedly: ${describe(error).message}`))
      .finally(() => this.running.delete(taskID))
    this.running.set(taskID, run)
    return run
  }

  isRunning(taskID: string) {
    return this.running.has(taskID)
  }

  /** Resolves once every in-flight run has finished. */
  async idle() {
    while (this.running.size) await Promise.all(this.running.values())
  }

  /** Called once after the coordinator loads: resumes or fails tasks a restart interrupted. */
  async recover() {
    const tasks = this.coordinator.listTasks()
    const claimed = new Set(
      tasks.flatMap((t) => [t.worktreeDirectory, t.error?.leftoverWorktree?.directory].filter((d) => d !== undefined)),
    )
    for (const task of tasks) {
      if (task.status !== "initializing") continue
      if (task.worktreeDirectory && this.ports.directoryExists(task.worktreeDirectory)) {
        // A paused task waits for Unpause to continue.
        if (!task.paused) void this.start(task.id)
        continue
      }
      // The restart cut off worktree creation, so we never learned its directory. Claim a lone
      // unclaimed worktree named for the issue; it may not be ours, so Retry removes it without force.
      const candidates = (await this.ports.listGitWorktrees(task.projectDirectory).catch(() => [])).filter(
        (dir) => !claimed.has(dir) && isNamedFor(dir, task.issueID),
      )
      const leftover = candidates.length === 1 ? { directory: candidates[0]!, confirmed: false } : undefined
      if (leftover) claimed.add(leftover.directory)
      await this.fail(task.id, "worktree", {
        message: "Interrupted while creating the worktree (OpenCode restarted or reloaded the plugin). Retry to start again.",
        ...(leftover ? { leftoverWorktree: leftover } : {}),
      })
    }
  }

  async retry(taskID: string) {
    const task = this.coordinator.getTask(taskID)
    if (!task) throw new CoordinatorError("not_found", `Unknown task ${taskID}`, { taskID })
    if (task.status !== "failed") {
      throw new CoordinatorError("invalid_state", `Only failed tasks can be retried (status: ${task.status})`, {
        status: task.status,
      })
    }
    const step = task.error?.step ?? "worktree"
    const leftover = task.error?.leftoverWorktree
    if (step === "worktree" && leftover && this.ports.directoryExists(leftover.directory)) {
      // A failed setup script leaves its worktree behind; remove it so the new one gets the same name.
      try {
        await this.ports.removeWorktree({
          projectID: task.projectID,
          projectDirectory: task.projectDirectory,
          directory: leftover.directory,
          force: leftover.confirmed,
        })
      } catch (error) {
        await this.fail(taskID, "worktree", {
          ...describe(error),
          message: `Could not remove the previous worktree ${leftover.directory}: ${describe(error).message}`,
          leftoverWorktree: leftover,
        })
        return this.coordinator.getTask(taskID)!
      }
    }
    const next = await this.coordinator.updateTask(taskID, (t) => ({
      ...t,
      status: "initializing",
      error: undefined,
      ...(step === "worktree" ? { worktreeDirectory: undefined, branch: undefined } : {}),
    }))
    void this.start(taskID)
    return next
  }

  private async initialize(taskID: string) {
    // Pausing stops the run at the next step boundary; a step already under way finishes and records its result.
    const next = () => {
      const latest = this.coordinator.getTask(taskID)
      return latest?.status === "initializing" && !latest.paused ? latest : undefined
    }
    let task = next()
    if (!task) return
    const settings = await this.coordinator.getSettings(task.projectID)

    if (!task.worktreeDirectory) {
      const created = await this.createWorktree(task, settings.baseRef?.trim() || undefined)
      if (!created) return
    }

    const branchName = settings.branchTemplate ? interpolate(settings.branchTemplate, { issueId: task.issueID }).trim() : ""
    if (!(task = next())) return
    if (branchName && !task.branch) {
      try {
        await this.ports.createBranch(task.worktreeDirectory!, branchName)
        await this.coordinator.updateTask(taskID, (t) => ({ ...t, branch: branchName }))
      } catch (error) {
        return this.fail(taskID, "branch", describe(error))
      }
    }

    if (!(task = next())) return
    await this.implement(task, settings)
  }

  private async createWorktree(task: Task, baseRef: string | undefined): Promise<Task | undefined> {
    const before = new Set(await this.ports.listGitWorktrees(task.projectDirectory).catch(() => []))
    try {
      const { directory } = await this.ports.createWorktree({ projectID: task.projectID, name: task.issueID, baseRef })
      return await this.coordinator.updateTask(task.id, (t) => ({ ...t, worktreeDirectory: directory }))
    } catch (error) {
      // OpenCode's error doesn't say where a half-created worktree is; find it so Retry can remove it.
      const after = await this.ports.listGitWorktrees(task.projectDirectory).catch(() => [])
      const leftover = after.find((dir) => !before.has(dir) && isNamedFor(dir, task.issueID))
      await this.fail(task.id, "worktree", {
        ...describe(error),
        ...(leftover ? { leftoverWorktree: { directory: leftover, confirmed: true } } : {}),
      })
      return undefined
    }
  }

  private async implement(task: Task, settings: Awaited<ReturnType<Coordinator["getSettings"]>>) {
    let sessionID: string
    try {
      const session = await this.ports.createSession({
        directory: task.worktreeDirectory!,
        title: `${task.issueID} · Implement`,
        metadata: { workflowTask: task.id, kind: "implement" },
        agent: settings.agent || undefined,
        model: settings.model,
      })
      sessionID = session.id
    } catch (error) {
      return this.fail(task.id, "session", describe(error))
    }
    const updated = await this.coordinator.updateTask(task.id, (t) => ({
      ...t,
      status: "implementing",
      sessions: [...t.sessions, { id: sessionID, kind: "implement", createdAt: Date.now() }],
    }))

    const prompt = settings.implementationPrompt
      ? interpolate(settings.implementationPrompt, { issueId: task.issueID, branch: updated.branch }).trim()
      : ""
    if (!prompt) return
    try {
      await this.ports.prompt(sessionID, prompt)
    } catch (error) {
      await this.coordinator.updateTask(task.id, (t) => ({
        ...t,
        warnings: [...t.warnings, `The implementation prompt could not be sent: ${describe(error).message}`],
      }))
    }
  }

  private async fail(taskID: string, step: FailedStep, error: Omit<NonNullable<Task["error"]>, "step" | "at">) {
    this.log(`task ${taskID} failed at ${step}: ${error.message}`)
    await this.coordinator.updateTask(taskID, (t) => ({
      ...t,
      status: "failed",
      // Failed can't be paused: it waits for Retry.
      paused: undefined,
      error: { step, ...error, at: Date.now() },
    }))
  }
}
