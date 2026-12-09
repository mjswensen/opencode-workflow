import { Coordinator } from "../src/coordinator.js"
import type { PrSnapshot } from "../src/evaluate.js"
import type { ExecOptions, ExecResult } from "../src/exec.js"
import { PortError, type Ports, type SessionActivity } from "../src/ports.js"
import type { Task } from "../src/schema.js"
import { type KV, Store } from "../src/store.js"

export class MemoryKV implements KV {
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

export function makeCoordinator(kv = new MemoryKV()) {
  let clock = 1_000
  const events: { task: Task; previousStatus?: string }[] = []
  const coordinator = new Coordinator({
    store: new Store(kv),
    now: () => clock++,
    onTaskUpdated: (task, previous) => void events.push({ task, previousStatus: previous?.status }),
  })
  return { kv, coordinator, events }
}

export async function rejection(promise: Promise<unknown>) {
  try {
    await promise
  } catch (error) {
    return error as Error & { type: string; data: unknown }
  }
  throw new Error("expected rejection")
}

export function pr(overrides: Partial<PrSnapshot> = {}): PrSnapshot {
  return {
    number: 7,
    url: "https://github.com/o/r/pull/7",
    title: "Add the thing",
    state: "OPEN",
    isDraft: false,
    headSha: "abc",
    createdAt: 2_000,
    mergeable: "MERGEABLE",
    reviewDecision: null,
    reviewStates: [],
    unresolvedThreads: 0,
    pendingChecks: 0,
    failingChecks: 0,
    checks: [],
    ...overrides,
  }
}

const ROOT = "/wt"

/** In-memory fake of git worktrees and OpenCode sessions. Set the `fail*` fields to inject failures. */
export class FakePorts implements Ports {
  worktrees = new Set<string>(["/repo"])
  branches = new Map<string, string>()
  sessions: { id: string; directory: string; title: string; metadata: Record<string, string>; agent?: string }[] = []
  prompts: { sessionID: string; text: string }[] = []
  calls: string[] = []
  failCreate?: { error: PortError; leaveBehind?: boolean }
  failBranch?: PortError
  failSession?: PortError
  failPrompt?: PortError
  failRemove?: PortError

  async createWorktree({ name, baseRef }: { name: string; baseRef?: string }) {
    this.calls.push(`create ${name}${baseRef ? ` from ${baseRef}` : ""}`)
    let directory = `${ROOT}/${name}`
    for (let n = 2; this.worktrees.has(directory); n++) directory = `${ROOT}/${name}-${n}`
    if (this.failCreate) {
      if (this.failCreate.leaveBehind) this.worktrees.add(directory)
      throw this.failCreate.error
    }
    this.worktrees.add(directory)
    return { directory }
  }
  async removeWorktree({ directory, force }: { directory: string; force: boolean }) {
    this.calls.push(`remove ${directory}${force ? " --force" : ""}`)
    if (this.failRemove) throw this.failRemove
    this.worktrees.delete(directory)
  }
  async listGitWorktrees() {
    return [...this.worktrees]
  }
  async createBranch(directory: string, branch: string) {
    this.calls.push(`branch ${branch}`)
    if (this.failBranch) throw this.failBranch
    this.branches.set(directory, branch)
  }
  directoryExists(directory: string) {
    return this.worktrees.has(directory)
  }
  async createSession(input: { directory: string; title: string; metadata: Record<string, string>; agent?: string }) {
    if (this.failSession) throw this.failSession
    const session = { id: `ses_${this.sessions.length + 1}`, ...input }
    this.sessions.push(session)
    return { id: session.id }
  }
  async prompt(sessionID: string, text: string) {
    if (this.failPrompt) throw this.failPrompt
    this.prompts.push({ sessionID, text })
  }
  archived = new Set<string>()
  /** Sessions started by hand in a worktree, which the plugin didn't create. */
  manualSessions: { id: string; directory: string }[] = []
  async listOpenSessions(directory: string) {
    return [...this.sessions, ...this.manualSessions]
      .filter((s) => s.directory === directory && !this.archived.has(s.id))
      .map((s) => s.id)
  }
  async archiveSession(sessionID: string) {
    this.archived.add(sessionID)
  }
  /** Each session's activity; sessions not listed are busy, as a freshly prompted one is. */
  activity = new Map<string, SessionActivity>()
  failActivity?: PortError
  async sessionActivity(sessionID: string): Promise<SessionActivity> {
    if (this.failActivity) throw this.failActivity
    return this.activity.get(sessionID) ?? "busy"
  }
  scripts: { command: string; cwd: string; env: Record<string, string> }[] = []
  scriptResult: Partial<ExecResult> = {}
  async runScript({ command, cwd, env = {} }: ExecOptions): Promise<ExecResult> {
    this.scripts.push({ command, cwd, env })
    return { exitCode: 0, stdout: "", stderr: "", timedOut: false, ...this.scriptResult }
  }
}
