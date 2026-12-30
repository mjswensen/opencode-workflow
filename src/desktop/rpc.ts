import type { AutoStartStatus, HookKey, Settings, Task } from "../schema.js"

/** The coordinator's RPC id (`Workflow` in `src/rpc.ts`). */
export const RPC_ID = "opencode-workflow"

/** A failed call: a typed RPC error (`type`, such as `not_found`) or a transport failure (no `type`). */
export class RpcFailure extends Error {
  constructor(
    message: string,
    readonly type?: string,
    readonly status?: number,
  ) {
    super(message)
  }
}

/** A typed RPC error rather than a transport failure. A server without the plugin answers with one. */
export const isRpcError = (error: unknown): error is RpcFailure => error instanceof RpcFailure && !!error.type

type Empty = Record<string, never>
type TaskRef = { taskID: string }
type TaskResult = { task: Task }

/** The coordinator's methods, as `src/rpc.ts` defines them. */
export interface WorkflowMethods {
  ensureRunning: [Empty, { directory: string; pid: number; version: string; protocolVersion: number; instanceID: string }]
  listTasks: [{ projectID?: string }, { tasks: Task[] }]
  createTask: [{ projectID: string; projectDirectory: string; issueID: string }, TaskResult]
  retryTask: [TaskRef, TaskResult]
  abandonTask: [TaskRef, TaskResult]
  pauseTask: [TaskRef, TaskResult]
  unpauseTask: [TaskRef, TaskResult]
  startFeedbackSession: [TaskRef, TaskResult]
  startAdhocSession: [TaskRef, TaskResult & { sessionID: string }]
  rerunHook: [TaskRef & { hook?: HookKey }, TaskResult]
  refreshTask: [TaskRef, TaskResult]
  markPrReady: [TaskRef, TaskResult]
  setNote: [TaskRef & { note?: string }, TaskResult]
  deleteTask: [TaskRef, Empty]
  getSettings: [{ projectID: string }, { settings: Settings }]
  saveSettings: [{ projectID: string; settings: Settings & { projectDirectory?: string } }, { settings: Settings }]
  getAutoStartStatus: [{ projectID: string }, { status?: AutoStartStatus }]
  adoptProject: [
    { from: string; to: string },
    { tasks: number; settings: "moved" | "kept" | "none"; autoStarted: number },
  ]
}

export type Rpc = <M extends keyof WorkflowMethods>(
  method: M,
  input: WorkflowMethods[M][0],
) => Promise<WorkflowMethods[M][1]>

/**
 * A client for one server's coordinator. Calls go without a location: the coordinator pins itself to the home
 * directory. A server answers `{ output }`, or an `RpcError` (`{ type, message }`) with a 4xx status.
 */
export function rpcClient(Server: ServerService, server: string): Rpc {
  return async (method, input) => {
    const res = await Server.RequestAsync("POST", `/api/rpc/${RPC_ID}/${method}`, { input }, { server })
    const json = res.json
    if (res.ok && json && typeof json === "object" && "output" in json) return json.output
    if (json && typeof json === "object" && typeof json.type === "string" && typeof json.message === "string") {
      throw new RpcFailure(json.message, json.type, res.status)
    }
    if (res.ok) throw new RpcFailure("The coordinator's answer had no output", undefined, res.status)
    const reason = res.error || (json && typeof json === "object" && json.message) || res.text || `HTTP ${res.status}`
    throw new RpcFailure(String(reason), undefined, res.status)
  }
}

/**
 * An RPC event's data. The host passes the event's payload, which is `{ data, location, ... }` as the server sends it
 * or the data alone, depending on the transport.
 */
export function eventData(event: ServerEvent): Record<string, any> | undefined {
  const payload = event.data
  if (!payload || typeof payload !== "object") return undefined
  if ("location" in payload && payload.data && typeof payload.data === "object") return payload.data
  return payload
}
