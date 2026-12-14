import { type Coordinator, CoordinatorError } from "./coordinator.js"
import { tail } from "./exec.js"
import { DEFAULT_POLL_SECONDS } from "./poller.js"
import type { Ports } from "./ports.js"
import { type AutoStartStatus, DEFAULT_ISSUE_ID_PATTERN, type Settings, type Task } from "./schema.js"

const TICK_MS = 5_000
const DEFAULT_SCRIPT_TIMEOUT_SECONDS = 600
const OUTPUT_TAIL_CHARS = 4 * 1024

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * Splits the auto-start command's output into issue IDs. Blank lines and surrounding whitespace are ignored, and each
 * ID is kept once, in the order printed. IDs that don't match `pattern` are returned apart.
 */
export function parseIssueIDs(stdout: string, pattern: string): { valid: string[]; invalid: string[] } {
  const regex = new RegExp(pattern)
  const valid = new Set<string>()
  const invalid = new Set<string>()
  for (const line of stdout.split(/\r?\n/)) {
    const id = line.trim()
    if (!id) continue
    ;(regex.test(id) ? valid : invalid).add(id)
  }
  return { valid: [...valid], invalid: [...invalid] }
}

/**
 * Runs each project's auto-start command on the project's poll interval, and creates a task for each printed issue
 * that has never had one in the project. A failing command or an invalid ID is reported in `status` and never stops
 * the loop.
 */
export class AutoStarter {
  private readonly lastRun = new Map<string, number>()
  private readonly statuses = new Map<string, AutoStartStatus>()
  private timer: ReturnType<typeof setInterval> | undefined
  private ticking: Promise<void> | undefined

  constructor(
    private readonly coordinator: Coordinator,
    private readonly ports: Pick<Ports, "runScript" | "directoryExists">,
    private readonly options: {
      now?: () => number
      log?: (message: string) => void
      /** Called for each task auto-start creates, e.g. to start Initializing. */
      onCreated?: (task: Task) => void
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

  /** The latest run for a project, or undefined when auto-start is off or hasn't run yet. */
  status(projectID: string): AutoStartStatus | undefined {
    return this.statuses.get(projectID)
  }

  /** Runs every project that is due. Overlapping calls share the tick in progress. */
  tick(): Promise<void> {
    this.ticking ??= this.runDue()
      .catch((error) => this.options.log?.(`auto-start stopped unexpectedly: ${message(error)}`))
      .finally(() => (this.ticking = undefined))
    return this.ticking
  }

  private now() {
    return (this.options.now ?? Date.now)()
  }

  private async runDue() {
    for (const { projectID, settings } of await this.coordinator.listSettings()) {
      if (!settings.autoStartCommand?.trim()) {
        this.statuses.delete(projectID)
        this.lastRun.delete(projectID)
        continue
      }
      const seconds = settings.pollIntervalSeconds ?? DEFAULT_POLL_SECONDS
      const last = this.lastRun.get(projectID)
      if (last !== undefined && this.now() - last < seconds * 1000) continue
      this.lastRun.set(projectID, this.now())
      await this.run(projectID, settings)
    }
  }

  private async run(projectID: string, settings: Settings) {
    const command = settings.autoStartCommand!.trim()
    const directory = this.projectDirectory(projectID, settings)
    if (!directory) {
      return this.report(projectID, {
        error: { message: "The project's folder isn't known yet. Save these settings again to record it." },
      })
    }

    let stdout: string
    try {
      const result = await this.ports.runScript({
        command,
        cwd: directory,
        env: { PROJECT_DIR: directory },
        timeoutMs: (settings.scriptTimeoutSeconds ?? DEFAULT_SCRIPT_TIMEOUT_SECONDS) * 1000,
        truncate: false,
      })
      if (result.timedOut || result.exitCode !== 0) {
        const output = tail([result.stderr.trim(), result.stdout.trim()].filter(Boolean).join("\n"), OUTPUT_TAIL_CHARS)
        return this.report(projectID, {
          error: {
            message: result.timedOut
              ? "The auto-start command timed out"
              : `The auto-start command failed (exit ${result.exitCode})`,
            ...(output ? { output } : {}),
          },
        })
      }
      stdout = result.stdout
    } catch (error) {
      return this.report(projectID, { error: { message: `The auto-start command could not run: ${message(error)}` } })
    }

    const { valid, invalid } = parseIssueIDs(stdout, settings.issueIdPattern || DEFAULT_ISSUE_ID_PATTERN)
    const known = new Set(this.coordinator.listTasks({ projectID }).map((t) => t.issueID))
    for (const issueID of valid) {
      if (known.has(issueID)) continue
      try {
        const task = await this.coordinator.createTask({ projectID, projectDirectory: directory, issueID }, { autoStarted: true })
        this.options.log?.(`auto-started ${task.id}`)
        this.options.onCreated?.(task)
      } catch (error) {
        // Removed from the board after an earlier auto-start, or created by hand meanwhile: nothing to do.
        if (error instanceof CoordinatorError && (error.type === "already_started" || error.type === "duplicate")) continue
        throw error
      }
    }
    const previous = new Set(this.statuses.get(projectID)?.invalidIDs)
    for (const id of invalid) if (!previous.has(id)) this.options.log?.(`auto-start skipped invalid issue ID "${id}" in ${projectID}`)
    this.report(projectID, { invalidIDs: invalid })
  }

  /** The directory saved with the settings, or else that of one of the project's tasks. */
  private projectDirectory(projectID: string, settings: Settings) {
    const candidates = [settings.projectDirectory, ...this.coordinator.listTasks({ projectID }).map((t) => t.projectDirectory)]
    return candidates.find((d): d is string => !!d && this.ports.directoryExists(d))
  }

  private report(projectID: string, result: Partial<AutoStartStatus>) {
    if (result.error) this.options.log?.(`auto-start in ${projectID}: ${result.error.message}`)
    this.statuses.set(projectID, {
      at: this.now(),
      ...(result.error ? { error: result.error } : {}),
      // A failed run says nothing about the IDs, so keep the last list.
      invalidIDs: result.invalidIDs ?? this.statuses.get(projectID)?.invalidIDs ?? [],
    })
  }
}
