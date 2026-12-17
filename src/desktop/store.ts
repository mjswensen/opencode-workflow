import { ENDED_STATUSES } from "../constants.js"
import { inboxItems, type InboxItem } from "../gui/inbox.js"
import { ATTENTION_LABELS, type Asking, STATUS_LABELS, attentionOf, errorMessage, statusLabel } from "../gui/labels.js"
import {
  attentionCount,
  chooseServers,
  isOnline,
  serverKey,
  type ServerPhase,
  supportsProtocol,
} from "../gui/servers.js"
import type { Task } from "../schema.js"
import { eventData, isRpcError, RPC_ID, type Rpc, rpcClient } from "./rpc.js"

export type View = "board" | "inbox"

/** A task as the board shows it: the server it was loaded from is the server it lives on. */
export interface ServerTask {
  key: string
  server: string
  task: Task
}

/** What a session is waiting on and whether it's working, as far as this window knows. */
interface SessionState {
  asking?: Asking["kind"]
  running?: boolean
}

const sessionKey = (server: string, sessionID: string) => `${server}\n${sessionID}`

/** The session id an event concerns, when it names one. */
const sessionOf = (event: ServerEvent): string | undefined => {
  const data = eventData(event)
  const id = data?.sessionID ?? data?.sessionId
  return typeof id === "string" ? id : undefined
}

/**
 * The window's copy of every task on every listed server. Each server's coordinator owns the tasks whose worktrees
 * are on its machine. For each connected server the store loads the full list, then follows that coordinator's
 * events, which are delivered live only, so it reloads whenever the server connects again. Raises toasts,
 * notifications and background tabs on changes.
 *
 * State is plain data; every change recomputes what the views read and fires `changed`, whose version the views put
 * in their memos.
 */
export function createTaskStore(ctx: WindowContext) {
  const Servers = ctx.GetService("Servers")
  const Server = ctx.GetService("Server")
  const Sessions = ctx.GetService("Sessions")
  const Store = ctx.GetService("Store")
  const Toast = ctx.GetService("Toast")
  const Notifications = ctx.GetService("Notifications")
  const Tabs = ctx.GetService("Tabs")

  const changed = ctx.CreateSignal<[]>()

  const entries = new Map<string, ServerTask>()
  const phases = new Map<string, ServerPhase>()
  // The last load's failure per server, when it didn't answer. Cleared by the next successful load.
  const errors = new Map<string, string>()
  // The latest load per server; a reconnect or reload replaces it, and a stale load's results are dropped.
  const loads = new Map<string, object>()
  // Whether each listed server was connected at the last sync, to reload as it connects again.
  const connected = new Map<string, boolean>()
  let listed: ServerInfo[] = []

  // The server the last new task went to, the default for the next one after the focused session's server.
  const lastServer = Store.Value<{ server?: string }>("new-task-server", {})
  // The workflow window's view, kept between openings.
  const viewStore = Store.Value<{ view?: View }>("view", {})
  lastServer.Changed.Connect(() => changed.Fire())
  viewStore.Changed.Connect(() => changed.Fire())

  const rpcOf = (server: string): Rpc => rpcClient(Server, server)
  const info = (server: string) => listed.find((s) => s.key === server)
  const online = (server: string) => isOnline(info(server) && { connected: info(server)!.state === "ready" })

  // Derived state, recomputed by `update`.
  let chosen = new Map<string, string>()
  let tasks: ServerTask[] = []
  let asking = new Map<string, Asking>()
  let inbox: InboxItem<ServerTask>[] = []
  // Sessions of open tasks, with the status last seen, so session changes that don't matter don't redraw.
  let tracked = new Map<string, string>()

  /** Whether a server's tasks are shown: its coordinator is ready and no better-placed server lists the same machine. */
  const shown = (server: string) => chosen.get(server) === server
  const isOpen = (entry: ServerTask) => online(entry.server) && !ENDED_STATUSES.includes(entry.task.status)
  const sessionIDs = (task: Task) => [...task.sessions, ...(task.adhocSessions ?? [])].map((s) => s.id)

  // Sessions the app doesn't hold have no status there; for those, their open questions and permission prompts are
  // fetched once per connection and again on form and permission events, and running follows execution events.
  const fetched = new Map<string, SessionState>()
  const probed = new Set<string>()

  const probe = (server: string, sessionID: string) => {
    const key = sessionKey(server, sessionID)
    probed.add(key)
    task.spawn(async () => {
      const path = `/api/session/${Server.EncodeUri(sessionID)}`
      const [forms, permissions] = await Promise.all([
        Server.RequestAsync("GET", `${path}/form`, undefined, { server }),
        Server.RequestAsync("GET", `${path}/permission`, undefined, { server }),
      ])
      const count = (res: ServerResponse) =>
        res.ok ? (Array.isArray(res.json) ? res.json : Array.isArray(res.json?.data) ? res.json.data : []).length : 0
      const kind = count(forms) ? "question" : count(permissions) ? "permission" : undefined
      fetched.set(key, { ...fetched.get(key), asking: kind })
      update()
    })
  }

  const sessionState = (entry: ServerTask, sessionID: string): SessionState => {
    if (!isOpen(entry)) return {}
    const status = Sessions.Get(sessionID, entry.server)?.status
    if (status) {
      return {
        asking: status === "waiting-question" ? "question" : status === "waiting-permission" ? "permission" : undefined,
        // A session blocked on the user still counts as running, as the server reports it.
        running: status === "busy" || status === "waiting-question" || status === "waiting-permission",
      }
    }
    return fetched.get(sessionKey(entry.server, sessionID)) ?? {}
  }

  /** What a session is waiting for the user to answer, if anything. */
  const askingKind = (entry: ServerTask, sessionID: string) => sessionState(entry, sessionID).asking
  /** Whether a session is working now. */
  const sessionRunning = (entry: ServerTask, sessionID: string) => !!sessionState(entry, sessionID).running

  const recompute = () => {
    chosen = chooseServers(
      listed.flatMap((server) => {
        const phase = phases.get(server.key)
        if (phase?.kind !== "ready") return []
        return [
          {
            id: server.key,
            instanceID: phase.instanceID,
            builtin: server.key === "local",
            local: server.isLocal,
            connected: server.state === "ready",
          },
        ]
      }),
    )
    tasks = [...entries.values()].filter((entry) => shown(entry.server)).sort((a, b) => a.task.createdAt - b.task.createdAt)

    const nextTracked = new Map<string, string>()
    for (const entry of tasks) {
      if (!isOpen(entry)) continue
      for (const id of sessionIDs(entry.task)) {
        const key = sessionKey(entry.server, id)
        const status = Sessions.Get(id, entry.server)?.status
        nextTracked.set(key, status ?? "")
        if (!status && !probed.has(key)) probe(entry.server, id)
      }
    }
    tracked = nextTracked

    // When this window first saw each task asking, to order the inbox. Kept while the same session asks the same way.
    const nextAsking = new Map<string, Asking>()
    for (const entry of tasks) {
      // The latest session asking is the most relevant one to open. Ad-hoc sessions only mark their own button.
      for (const { id } of [...entry.task.sessions].reverse()) {
        const kind = askingKind(entry, id)
        if (!kind) continue
        const previous = asking.get(entry.key)
        const since = previous?.sessionID === id && previous.kind === kind ? previous.since : Date.now()
        nextAsking.set(entry.key, { sessionID: id, kind, since })
        break
      }
    }
    asking = nextAsking
    inbox = inboxItems(
      tasks.filter((entry) => online(entry.server)),
      (entry) => asking.get(entry.key),
    )
  }

  const update = () => {
    recompute()
    changed.Fire()
  }

  const dropServer = (server: string) => {
    for (const [key, entry] of entries) if (entry.server === server) entries.delete(key)
  }

  const forgetSessions = (server: string) => {
    for (const key of [...probed]) if (key.startsWith(`${server}\n`)) probed.delete(key)
    for (const key of [...fetched.keys()]) if (key.startsWith(`${server}\n`)) fetched.delete(key)
  }

  const openStarted = async (server: string, projectID: string, sessions: readonly { id: string }[]) => {
    let open: boolean | undefined
    try {
      open = (await rpcOf(server)("getSettings", { projectID })).settings.openStartedSessions
    } catch {
      // Without the settings, leave the tabs closed, the default; the sessions are still on the card.
      return
    }
    if (open) for (const session of sessions) Tabs.Open({ server, sessionId: session.id, focus: false })
  }

  const apply = (server: string, task: Task) => {
    const key = serverKey(server, task.id)
    const previous = entries.get(key)?.task
    entries.set(key, { key, server, task })
    update()
    // A machine listed twice raises its toasts and tabs once.
    if (!shown(server)) return
    // Sessions the coordinator just started open as background tabs when the project's settings ask for it, so they can
    // be followed without the board. Only live events get here (load() doesn't), so reconnecting doesn't reopen tabs
    // that were closed on purpose. Settings are read when needed, since sessions start rarely and they can change.
    const known = new Set(previous?.sessions.map((s) => s.id))
    const started = task.sessions.filter((s) => !known.has(s.id))
    if (started.length) void openStarted(server, task.projectID, started)
    if (!previous) return
    const statusChanged = previous.status !== task.status
    const subStatusChanged = previous.subStatus !== task.subStatus
    if (statusChanged) {
      Toast.Show({
        variant: task.status === "failed" ? "error" : task.status === "complete" ? "success" : "default",
        title: `${task.issueID}: ${STATUS_LABELS[task.status]}`,
        description: task.status === "failed" ? task.error?.message : undefined,
      })
    }
    const reason = attentionOf(task)
    // A stopped feedback session doesn't change the status, so it notifies when it starts. Unpausing doesn't notify:
    // the task comes back to the inbox, but nothing new happened.
    const stalledNow = reason === "feedback_stalled" && attentionOf(previous) !== "feedback_stalled" && !previous.paused
    if (stalledNow) {
      Notifications.Notify({
        id: `${server}:${task.id}:feedback_stalled:${task.stalledFeedback?.sessionID ?? ""}:${task.updatedAt}`,
        title: `${task.issueID}: Feedback session finished`,
        body: ATTENTION_LABELS.feedback_stalled,
        variant: "default",
      })
    } else if ((statusChanged || subStatusChanged) && reason) {
      Notifications.Notify({
        // One notification across all windows for this change.
        id: `${server}:${task.id}:${task.status}:${task.subStatus ?? ""}:${task.updatedAt}`,
        title: `${task.issueID}: ${statusLabel(task)}`,
        body: task.feedback?.join("; ") ?? task.error?.message,
        variant: task.status === "failed" ? "error" : "default",
      })
    }
  }

  const remove = (server: string, taskID: string) => {
    entries.delete(serverKey(server, taskID))
    update()
  }

  const load = async (server: string) => {
    const token = {}
    loads.set(server, token)
    const live = () => loads.get(server) === token
    const rpc = rpcOf(server)
    let running: Awaited<ReturnType<typeof rpc<"ensureRunning">>>
    try {
      running = await rpc("ensureRunning", {})
    } catch (error) {
      if (!live()) return
      if (isRpcError(error)) {
        // A server without the plugin answers with an RPC error: skip it quietly until it connects again.
        phases.set(server, { kind: "missing" })
        errors.delete(server)
        dropServer(server)
      } else {
        errors.set(server, errorMessage(error))
      }
      return update()
    }
    if (!live()) return
    if (!supportsProtocol(running.protocolVersion) || !running.instanceID) {
      phases.set(server, { kind: "incompatible", protocolVersion: running.protocolVersion })
      errors.delete(server)
      dropServer(server)
      return update()
    }
    try {
      const { tasks: list } = await rpc("listTasks", {})
      if (!live()) return
      const keep = new Set(list.map((task) => serverKey(server, task.id)))
      for (const [key, entry] of entries) if (entry.server === server && !keep.has(key)) entries.delete(key)
      for (const task of list) {
        const key = serverKey(server, task.id)
        entries.set(key, { key, server, task })
      }
      phases.set(server, { kind: "ready", instanceID: running.instanceID })
      errors.delete(server)
    } catch (error) {
      if (live()) errors.set(server, errorMessage(error))
    }
    update()
  }

  // Each time a server connects (again), reload it: events missed while disconnected are gone, so the list is the
  // source of truth. A disconnected server keeps its tasks, shown offline, until it reconnects.
  const syncServers = () => {
    listed = Servers.List()
    const keys = new Set(listed.map((server) => server.key))
    for (const key of [...connected.keys()]) {
      if (keys.has(key)) continue
      connected.delete(key)
      loads.delete(key)
      phases.delete(key)
      errors.delete(key)
      dropServer(key)
      forgetSessions(key)
    }
    for (const server of listed) {
      const up = server.state === "ready"
      const was = connected.get(server.key) ?? false
      connected.set(server.key, up)
      if (!phases.has(server.key)) phases.set(server.key, { kind: "pending" })
      if (up && !was) {
        forgetSessions(server.key)
        void load(server.key)
      } else if (!up && was) {
        loads.delete(server.key)
      }
    }
    update()
  }

  Servers.Changed.Connect(syncServers)

  Server.OnEvent(`rpc.${RPC_ID}.`, { server: "*" }).Connect((event) => {
    const server = event.serverId
    if (!loads.has(server)) return
    const data = eventData(event)
    if (!data) return
    if (event.type.endsWith(".taskUpdated") && data.task) apply(server, data.task as Task)
    else if (event.type.endsWith(".taskRemoved") && typeof data.taskID === "string") remove(server, data.taskID)
  })

  // Status the app holds for a session changes as it works; redraw only when a tracked session's status does.
  Sessions.Changed.Connect((session) => {
    const key = sessionKey(session.serverId, session.id)
    if (!tracked.has(key) || tracked.get(key) === (session.status ?? "")) return
    update()
  })

  // For sessions the app doesn't hold: refetch their questions and permission prompts, and follow their turns.
  const followFallback = (prefix: string, handle: (key: string, server: string, sessionID: string, type: string) => void) =>
    Server.OnEvent(prefix, { server: "*" }).Connect((event) => {
      const sessionID = sessionOf(event)
      if (!sessionID) return
      const key = sessionKey(event.serverId, sessionID)
      if (!tracked.has(key) || tracked.get(key)) return
      handle(key, event.serverId, sessionID, event.type)
    })
  followFallback("form.", (_key, server, id) => probe(server, id))
  followFallback("permission.", (_key, server, id) => probe(server, id))
  followFallback("session.execution.", (key, _server, _id, type) => {
    fetched.set(key, { ...fetched.get(key), running: type === "session.execution.started" })
    update()
  })
  followFallback("session.idle", (key) => {
    fetched.set(key, { ...fetched.get(key), running: false })
    update()
  })

  syncServers()

  /** Servers whose tasks are on the board, in list order. */
  const servers = () => listed.map((server) => server.key).filter(shown)

  return {
    changed,
    tasks: () => tasks,
    /** The open question or permission prompt a task's sessions have, by `ServerTask.key`. */
    asking: (key: string) => asking.get(key),
    askingKind,
    sessionRunning,
    /** Tasks that need the user on connected servers, most blocking first. */
    inbox: () => inbox,
    servers,
    /** Shown servers that are connected now, so they can take new tasks and settings. */
    available: () => servers().filter(online),
    /** The server that stands for this one's machine, if its coordinator is ready. */
    canonical: (server: string) => chosen.get(server),
    online,
    serverName: (server: string) => info(server)?.name ?? server,
    /** The board can show something: a server has loaded, or every connected one has answered. */
    ready: () => {
      const keys = listed.map((server) => server.key)
      const up = keys.filter(online)
      return (
        keys.some((key) => phases.get(key)?.kind === "ready") ||
        (up.length > 0 && up.every((key) => errors.has(key) || (phases.get(key) && phases.get(key)!.kind !== "pending")))
      )
    },
    /** Connected servers whose coordinator didn't answer, skipping duplicates of a machine already shown. */
    loadErrors: () =>
      listed.flatMap((server) => {
        const message = errors.get(server.key)
        const duplicate = chosen.has(server.key) && !shown(server.key)
        return message !== undefined && online(server.key) && !duplicate ? [{ server: server.key, message }] : []
      }),
    /** Servers running a coordinator this GUI can't talk to. */
    incompatible: () => listed.map((server) => server.key).filter((key) => phases.get(key)?.kind === "incompatible"),
    /** Tasks that need the user, on connected servers only. */
    attention: () => attentionCount(tasks.map((entry) => ({ task: entry.task, online: online(entry.server) }))),
    reload: () => Promise.all([...loads.keys()].map(load)),
    rpc: rpcOf,
    view: {
      get: (): View => viewStore.Get().view ?? "board",
      set: (view: View) => viewStore.Set({ view }),
    },
    lastServer: {
      get: () => lastServer.Get().server,
      set: (server: string) => lastServer.Set({ server }),
    },
  }
}

export type TaskStore = ReturnType<typeof createTaskStore>
