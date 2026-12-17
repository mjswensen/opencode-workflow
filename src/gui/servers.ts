import type { Task } from "../schema.js"

/**
 * Pure rules for showing tasks from several servers on one board. Each machine with the plugin runs its own
 * coordinator; the GUI loads every listed server that answers with a supported protocol.
 */

/** The coordinator protocol versions this GUI understands (`ensureRunning().protocolVersion`). */
export const SUPPORTED_PROTOCOLS: readonly number[] = [1]

export const supportsProtocol = (version: unknown): version is number =>
  typeof version === "number" && SUPPORTED_PROTOCOLS.includes(version)

/** The app's own server's key (`ServerInfo.key`). */
export const LOCAL_SERVER = "local"

/**
 * Tasks and projects are keyed by server and ID: the same ID can exist on two machines. Both parts are encoded so the
 * key is safe as a `Ui.Select` value: the host's select finds options with `[data-key="…"]`, and a newline, quote or
 * backslash there throws, which closes the dialog the select is in.
 */
export const serverKey = (serverID: string, id: string) => `${encodeURIComponent(serverID)}:${encodeURIComponent(id)}`

/** A typed RPC error (`{ type, message }`) rather than a transport failure. A server without the plugin answers with one. */
export const isRpcError = (error: unknown): error is { type: string; message: string } =>
  !!error && typeof error === "object" && !(error instanceof Error) && typeof (error as { type?: unknown }).type === "string"

/** Where a server's coordinator stands, as far as this window knows. */
export type ServerPhase =
  | { kind: "pending" }
  /** The plugin's server part isn't installed there. Skipped silently. */
  | { kind: "missing" }
  /** The coordinator speaks a protocol this GUI doesn't support. Skipped with a note. */
  | { kind: "incompatible"; protocolVersion?: number }
  /** Tasks loaded. Stays ready while the server is offline or a reload fails, so its cards stay on the board. */
  | { kind: "ready"; instanceID: string }

export interface ServerCandidate {
  id: string
  instanceID: string
  builtin: boolean
  local: boolean
  connected: boolean
}

const rank = (server: ServerCandidate) => (server.builtin ? 0 : server.local ? 1 : 2)

/**
 * The same machine can be listed twice (the app's own server and a loopback URL, say). For each server with a ready
 * coordinator, in list order, returns the server whose tasks stand for its machine: a connected one first, then the
 * builtin server, then a local one, then the first listed.
 */
export function chooseServers(servers: readonly ServerCandidate[]): Map<string, string> {
  const best = new Map<string, ServerCandidate>()
  for (const server of servers) {
    const current = best.get(server.instanceID)
    if (
      !current ||
      (server.connected && !current.connected) ||
      (server.connected === current.connected && rank(server) < rank(current))
    ) {
      best.set(server.instanceID, server)
    }
  }
  return new Map(servers.map((server) => [server.id, best.get(server.instanceID)!.id]))
}

/** How many tasks need the user, counting only servers that are connected. */
export const attentionCount = (
  tasks: readonly { task: Pick<Task, "status" | "subStatus"> & Partial<Pick<Task, "paused">>; online: boolean }[],
) =>
  tasks.filter(
    ({ task, online }) =>
      online && !task.paused && (task.status === "failed" || task.subStatus === "responding_to_feedback"),
  ).length

/** A card's server is offline when the app no longer has a live connection to it; its card is kept, dimmed. */
export const isOnline = (server: { connected: boolean } | undefined) => server?.connected === true

/**
 * The server a new task goes to: the focused session's server if it can take tasks, then the last one used, then
 * the app's own server, then the first that can.
 */
export function defaultServer(input: {
  candidates: readonly string[]
  focused?: string
  lastUsed?: string
}): string | undefined {
  const { candidates, focused, lastUsed } = input
  for (const id of [focused, lastUsed, LOCAL_SERVER]) if (id && candidates.includes(id)) return id
  return candidates[0]
}
