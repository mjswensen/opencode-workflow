import { existsSync } from "node:fs"
import type { Plugin } from "@opencode/plugin"

type Context = Plugin.Context
import { type Exec, type ExecOptions, type ExecResult, execLoginShell } from "./exec.js"
import type { Settings } from "./schema.js"

/** Everything the engine does to the outside world, so tests can substitute fakes. */
export interface Ports {
  createWorktree(input: { projectID: string; name: string; baseRef?: string }): Promise<{ directory: string }>
  /** Removes a worktree, falling back to git when OpenCode has no record of it. */
  removeWorktree(input: { projectID: string; projectDirectory: string; directory: string; force: boolean }): Promise<void>
  /** Absolute paths of every git worktree of the repository at `projectDirectory`. */
  listGitWorktrees(projectDirectory: string): Promise<string[]>
  createBranch(directory: string, branch: string): Promise<void>
  directoryExists(directory: string): boolean
  createSession(input: {
    directory: string
    title: string
    metadata: Record<string, string>
    agent?: string
    model?: Settings["model"]
  }): Promise<{ id: string }>
  prompt(sessionID: string, text: string): Promise<void>
  /** IDs of unarchived sessions whose location is `directory`. */
  listOpenSessions(directory: string): Promise<string[]>
  archiveSession(sessionID: string): Promise<void>
  /** Whether a session is working, idle after finishing a turn, or has never run one. */
  sessionActivity(sessionID: string): Promise<SessionActivity>
  /** Runs a user hook script through the login shell. */
  runScript(options: ExecOptions): Promise<ExecResult>
}

export type SessionActivity = "busy" | "idle" | "new"

/**
 * Reads a session's activity from its timestamps: `busy` is the start of the latest execution and `idle` the end of
 * the latest completed one, so the session is working while `busy` is newer than `idle`.
 */
export function activityOf(time: { busy?: number; idle?: number }): SessionActivity {
  if (time.idle === undefined) return time.busy === undefined ? "new" : "busy"
  return time.busy !== undefined && time.busy > time.idle ? "busy" : "idle"
}

/** A failure with captured process output, for display on the Failed card. */
export class PortError extends Error {
  constructor(
    message: string,
    readonly output?: string,
  ) {
    super(message)
  }
}

async function git(exec: Exec, cwd: string, command: string, env?: Record<string, string>) {
  const result = await exec({ command, cwd, env, timeoutMs: 60_000 })
  if (result.exitCode !== 0) {
    throw new PortError(result.stderr.trim() || `${command} exited with ${result.exitCode}`, result.stderr)
  }
  return result.stdout
}

/** Normalizes the errors OpenCode returns (tagged objects such as AppProcessError) into PortError. */
function fromOpenCode(error: unknown): PortError {
  const raw = (error ?? {}) as { message?: unknown; stderr?: unknown }
  const message = typeof raw.message === "string" ? raw.message : String(error)
  return new PortError(message, typeof raw.stderr === "string" ? raw.stderr : undefined)
}

export function makePorts(ctx: Context, exec: Exec = execLoginShell): Ports {
  return {
    async createWorktree({ projectID, name, baseRef }) {
      try {
        const created = await ctx.worktree.create({ projectID, name, ...(baseRef ? { branch: baseRef } : {}) })
        return { directory: created.directory }
      } catch (error) {
        throw fromOpenCode(error)
      }
    },
    async removeWorktree({ projectID, projectDirectory, directory, force }) {
      try {
        await ctx.worktree.remove({ projectID, directory, force })
      } catch (error) {
        if (!existsSync(directory)) return
        if ((error as { forceRequired?: unknown }).forceRequired === true && !force) throw fromOpenCode(error)
        // OpenCode refuses worktrees it has no record of (for example after a failed setup script).
        await git(exec, projectDirectory, `git worktree remove ${force ? "--force " : ""}"$WORKFLOW_DIR"`, {
          WORKFLOW_DIR: directory,
        })
      }
    },
    async listGitWorktrees(projectDirectory) {
      const out = await git(exec, projectDirectory, "git worktree list --porcelain")
      return out
        .split("\n")
        .filter((line) => line.startsWith("worktree "))
        .map((line) => line.slice("worktree ".length))
    },
    async createBranch(directory, branch) {
      await git(exec, directory, `git switch -c "$WORKFLOW_BRANCH"`, { WORKFLOW_BRANCH: branch })
    },
    directoryExists: existsSync,
    async createSession({ directory, title, metadata, agent, model }) {
      try {
        const session = await ctx.session.create({
          title,
          location: { directory },
          metadata,
          ...(agent ? { agent } : {}),
          ...(model ? { model } : {}),
        })
        return { id: session.id }
      } catch (error) {
        throw fromOpenCode(error)
      }
    },
    async prompt(sessionID, text) {
      try {
        await ctx.session.prompt({ sessionID, text })
      } catch (error) {
        throw fromOpenCode(error)
      }
    },
    async listOpenSessions(directory) {
      const ids: string[] = []
      try {
        let page = await ctx.session.list({ directory, archived: false, limit: 100 })
        for (;;) {
          ids.push(...page.data.filter((s) => s.location?.directory === directory && !s.time.archived).map((s) => s.id))
          const next = page.cursor.next
          if (!next) break
          page = await ctx.session.list({ cursor: next, limit: 100 } as never)
        }
      } catch (error) {
        throw fromOpenCode(error)
      }
      return ids
    },
    async archiveSession(sessionID) {
      try {
        await ctx.session.update({ sessionID, archived: true })
      } catch (error) {
        throw fromOpenCode(error)
      }
    },
    async sessionActivity(sessionID) {
      try {
        const session = await ctx.session.get({ sessionID })
        return activityOf(session.time)
      } catch (error) {
        throw fromOpenCode(error)
      }
    },
    runScript: (options) => exec(options),
  }
}
