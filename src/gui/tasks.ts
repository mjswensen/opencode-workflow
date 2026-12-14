import type { Plugin } from "@opencode/plugin/gui"
import { createKeyed } from "@opencode/plugin/gui"
import { Schema } from "effect"
import { createEffect, createMemo, mapArray, onCleanup } from "solid-js"
import { createStore, produce, reconcile, unwrap } from "solid-js/store"
import { Workflow } from "../rpc.js"
import { ENDED_STATUSES, type Task } from "../schema.js"
import { inboxItems } from "./inbox.js"
import { ATTENTION_LABELS, type Asking, STATUS_LABELS, attentionOf, errorMessage, statusLabel } from "./labels.js"
import {
  attentionCount,
  chooseServers,
  isOnline,
  isRpcError,
  serverKey,
  type ServerPhase,
  supportsProtocol,
} from "./servers.js"

type Ctx = Parameters<Plugin.Setup>[0]

export type View = "board" | "inbox"

/** A task as the board shows it: the server it was loaded from is the server it lives on. */
export interface ServerTask {
  key: string
  server: string
  task: Task
}

/**
 * The window's copy of every task on every listed server. Each server's coordinator owns the tasks whose worktrees
 * are on its machine. For each connected server the store loads the full list, then follows that coordinator's
 * events, which are delivered live only, so it reloads whenever the server reconnects or its client changes.
 * Raises toasts, notifications and background tabs on changes.
 */
export function createTaskStore(ctx: Ctx) {
  const [entries, setEntries] = createStore<Record<string, ServerTask>>({})
  const [phases, setPhases] = createStore<Record<string, ServerPhase>>({})
  // The last load's failure per server, when it didn't answer. Cleared by the next successful load.
  const [errors, setErrors] = createStore<Record<string, string | undefined>>({})
  // The latest load per server; a reconnect or reload replaces it, and a stale load's results are dropped.
  const loads = new Map<string, { client: ReturnType<typeof rpcOf>; token: object }>()

  // The server the last new task went to, the default for the next one after the focused session's server.
  const lastServer = ctx.storage.store("new-task-server", {
    schema: Schema.Struct({ server: Schema.optional(Schema.String) }),
    initial: {},
  })

  // The workflow window's view, kept between openings.
  const viewStore = ctx.storage.store("view", {
    schema: Schema.Struct({ view: Schema.optional(Schema.Literals(["board", "inbox"])) }),
    initial: {},
  })

  const rpcOf = (serverID: string) => {
    const server = ctx.servers.get(serverID)
    if (!server) throw new Error(`The server ${serverID} isn't listed`)
    return server.client.rpc(Workflow)
  }

  /** For each server with a ready coordinator, the server that stands for its machine. */
  const chosen = createMemo(() =>
    chooseServers(
      ctx.servers.list().flatMap((id) => {
        const phase = phases[id]
        const server = ctx.servers.get(id)
        if (phase?.kind !== "ready" || !server) return []
        return [{ id, instanceID: phase.instanceID, builtin: server.builtin, local: server.local, connected: server.connected }]
      }),
    ),
  )
  /** Whether a server's tasks are shown: its coordinator is ready and no better-placed server lists the same machine. */
  const shown = (serverID: string) => chosen().get(serverID) === serverID
  const online = (serverID: string) => isOnline(ctx.servers.get(serverID))

  const dropServer = (serverID: string) =>
    setEntries(
      produce((all) => {
        for (const key of Object.keys(all)) if (all[key]!.server === serverID) delete all[key]
      }),
    )

  const apply = (serverID: string, task: Task) => {
    const key = serverKey(serverID, task.id)
    // A plain copy: reconcile updates the stored task in place, so a store reference would already show the new values.
    const stored = entries[key]?.task
    const previous = stored && (structuredClone(unwrap(stored)) as Task)
    const known = new Set(previous?.sessions.map((s) => s.id))
    const started = task.sessions.filter((s) => !known.has(s.id))
    if (entries[key]) setEntries(key, "task", reconcile(task))
    else setEntries(key, { key, server: serverID, task })
    // A machine listed twice raises its toasts and tabs once.
    if (!shown(serverID)) return
    // Sessions the coordinator just started open as background tabs when the project's settings ask for it, so they can
    // be followed without the board. Only live events get here (load() doesn't), so reconnecting doesn't reopen tabs
    // that were closed on purpose. Settings are read when needed, since sessions start rarely and they can change.
    if (started.length) void openStarted(serverID, task.projectID, started)
    if (!previous) return
    const statusChanged = previous.status !== task.status
    const subStatusChanged = previous.subStatus !== task.subStatus
    if (statusChanged) {
      ctx.toast.show({
        variant: task.status === "failed" ? "error" : task.status === "complete" ? "success" : "default",
        title: `${task.issueID}: ${STATUS_LABELS[task.status]}`,
        description: task.status === "failed" ? task.error?.message : undefined,
      })
    }
    const reason = attentionOf(task)
    // A stopped feedback session doesn't change the status, so it notifies when it starts. Unpausing doesn't notify:
    // the task comes back to the inbox, but nothing new happened.
    const stalledNow =
      reason === "feedback_stalled" && attentionOf(previous) !== "feedback_stalled" && !previous.paused
    if (stalledNow) {
      void ctx.attention.notify({
        title: `${task.issueID}: Feedback session finished`,
        message: ATTENTION_LABELS.feedback_stalled,
        variant: "default",
        id: `${serverID}:${task.id}:feedback_stalled:${task.stalledFeedback?.sessionID ?? ""}:${task.updatedAt}`,
      })
    } else if ((statusChanged || subStatusChanged) && reason) {
      void ctx.attention.notify({
        title: `${task.issueID}: ${statusLabel(task)}`,
        message: task.feedback?.join("; ") ?? task.error?.message,
        variant: task.status === "failed" ? "error" : "default",
        // One notification across all windows for this change.
        id: `${serverID}:${task.id}:${task.status}:${task.subStatus ?? ""}:${task.updatedAt}`,
      })
    }
  }

  const openStarted = async (serverID: string, projectID: string, sessions: readonly { id: string }[]) => {
    let open: boolean | undefined
    try {
      open = (await rpcOf(serverID).getSettings({ projectID })).settings.openStartedSessions
    } catch {
      // Without the settings, leave the tabs closed, the default; the sessions are still on the card.
      return
    }
    if (open) for (const session of sessions) ctx.tabs.open({ server: serverID, id: session.id })
  }

  const remove = (serverID: string, taskID: string) =>
    setEntries(
      produce((all) => {
        delete all[serverKey(serverID, taskID)]
      }),
    )

  const load = async (serverID: string) => {
    const current = loads.get(serverID)
    if (!current) return
    const token = {}
    current.token = token
    const live = () => loads.get(serverID)?.token === token
    let info: Awaited<ReturnType<typeof current.client.ensureRunning>>
    try {
      info = await current.client.ensureRunning({})
    } catch (error) {
      if (!live()) return
      if (isRpcError(error)) {
        // A server without the plugin answers with an RPC error: skip it quietly until it connects again.
        setPhases(serverID, { kind: "missing" })
        setErrors(serverID, undefined)
        dropServer(serverID)
      } else {
        setErrors(serverID, errorMessage(error))
      }
      return
    }
    if (!live()) return
    if (!supportsProtocol(info.protocolVersion) || !info.instanceID) {
      setPhases(serverID, { kind: "incompatible", protocolVersion: info.protocolVersion })
      setErrors(serverID, undefined)
      dropServer(serverID)
      return
    }
    try {
      const { tasks: list } = await current.client.listTasks({})
      if (!live()) return
      const keep = new Set(list.map((task) => serverKey(serverID, task.id)))
      setEntries(
        produce((all) => {
          for (const key of Object.keys(all)) if (all[key]!.server === serverID && !keep.has(key)) delete all[key]
        }),
      )
      for (const task of list) {
        const key = serverKey(serverID, task.id)
        if (entries[key]) setEntries(key, "task", reconcile(task))
        else setEntries(key, { key, server: serverID, task })
      }
      setPhases(serverID, { kind: "ready", instanceID: info.instanceID })
      setErrors(serverID, undefined)
    } catch (error) {
      if (live()) setErrors(serverID, errorMessage(error))
    }
  }

  // One run per listed server. Each time it connects (again) or gets a new client, resubscribe and reload: events
  // missed while disconnected are gone, so the list is the source of truth. A disconnected server keeps its tasks,
  // shown offline, until it reconnects.
  const following = createMemo(
    mapArray(
      () => ctx.servers.list(),
      (serverID) => {
        setPhases(serverID, { kind: "pending" })
        createKeyed(
          () => {
            const server = ctx.servers.get(serverID)
            return server?.connected ? server.client : undefined
          },
          (client) => {
            const rpc = client.rpc(Workflow)
            const connection = { client: rpc, token: {} }
            loads.set(serverID, connection)
            onCleanup(() => {
              if (loads.get(serverID) === connection) loads.delete(serverID)
            })
            onCleanup(rpc.events.on("taskUpdated", (event) => apply(serverID, event.data.task as Task)))
            onCleanup(rpc.events.on("taskRemoved", (event) => remove(serverID, event.data.taskID)))
            void load(serverID)
          },
        )
        onCleanup(() => {
          loads.delete(serverID)
          dropServer(serverID)
          setPhases(
            produce((all) => {
              delete all[serverID]
            }),
          )
          setErrors(serverID, undefined)
        })
      },
    ),
  )
  createEffect(() => void following())

  const tasks = createMemo(() =>
    Object.values(entries)
      .filter((entry) => shown(entry.server))
      .sort((a, b) => a.task.createdAt - b.task.createdAt),
  )

  // Open questions (forms) and permission prompts on each open task's sessions, from its server's synced data. Events
  // keep that data current, but only from when this window connected, so each session's lists are fetched once per
  // connection too. This runs whether or not the window is open: the inbox command and the title bar need it.
  const synced = new WeakMap<object, Set<string>>()
  const isOpen = (entry: ServerTask) => online(entry.server) && !ENDED_STATUSES.includes(entry.task.status)
  createEffect(() => {
    for (const entry of tasks()) {
      const data = isOpen(entry) ? ctx.servers.get(entry.server)?.data : undefined
      if (!data) continue
      let seen = synced.get(data)
      if (!seen) synced.set(data, (seen = new Set()))
      for (const { id } of [...entry.task.sessions, ...(entry.task.adhocSessions ?? [])]) {
        if (seen.has(id)) continue
        seen.add(id)
        data.session.form.sync(id).catch(() => undefined)
        data.session.permission.sync(id).catch(() => undefined)
      }
    }
  })
  /** What a session is waiting for the user to answer, if anything. A question comes before a permission prompt. */
  const askingKind = (entry: ServerTask, sessionID: string): Asking["kind"] | undefined => {
    const data = isOpen(entry) ? ctx.servers.get(entry.server)?.data : undefined
    if (data?.session.form.list(sessionID)?.length) return "question"
    if (data?.session.permission.list(sessionID)?.length) return "permission"
    return undefined
  }
  /**
   * Whether a session is working now, from its server's synced data. That data asks the server for its running
   * sessions on every (re)connect and follows events after, so it covers sessions this window never loaded.
   */
  const sessionRunning = (entry: ServerTask, sessionID: string) => {
    const data = isOpen(entry) ? ctx.servers.get(entry.server)?.data : undefined
    return data?.session.status(sessionID) === "running"
  }
  // When this window first saw each task asking, to order the inbox. Kept while the same session asks the same way.
  let askingSeen = new Map<string, Asking>()
  const asking = createMemo(() => {
    const result = new Map<string, Asking>()
    for (const entry of tasks()) {
      // The latest session asking is the most relevant one to open. Ad-hoc sessions only mark their own button.
      for (const { id } of [...entry.task.sessions].reverse()) {
        const kind = askingKind(entry, id)
        if (!kind) continue
        const previous = askingSeen.get(entry.key)
        const since = previous?.sessionID === id && previous.kind === kind ? previous.since : Date.now()
        result.set(entry.key, { sessionID: id, kind, since })
        break
      }
    }
    askingSeen = result
    return result
  })
  /** Tasks that need the user on connected servers, most blocking first. */
  const inbox = createMemo(() =>
    inboxItems(
      tasks().filter((entry) => online(entry.server)),
      (entry) => asking().get(entry.key),
    ),
  )

  /** Servers whose tasks are on the board, in list order. */
  const servers = createMemo(() => ctx.servers.list().filter(shown))

  return {
    tasks,
    /** The open question or permission prompt a task's sessions have, by `ServerTask.key`. */
    asking: (key: string) => asking().get(key),
    askingKind,
    sessionRunning,
    inbox,
    servers,
    /** Shown servers that are connected now, so they can take new tasks and settings. */
    available: () => servers().filter(online),
    /** The server that stands for this one's machine, if its coordinator is ready. */
    canonical: (serverID: string) => chosen().get(serverID),
    online,
    serverName: (serverID: string) => ctx.servers.get(serverID)?.name ?? serverID,
    /** The board can show something: a server has loaded, or every connected one has answered. */
    ready: () => {
      const listed = ctx.servers.list()
      return (
        listed.some((id) => phases[id]?.kind === "ready") ||
        (listed.some(online) &&
          listed.filter(online).every((id) => errors[id] !== undefined || (phases[id] && phases[id].kind !== "pending")))
      )
    },
    /** Connected servers whose coordinator didn't answer, skipping duplicates of a machine already shown. */
    loadErrors: () =>
      ctx.servers.list().flatMap((id) => {
        const message = errors[id]
        const duplicate = chosen().has(id) && !shown(id)
        return message !== undefined && online(id) && !duplicate ? [{ server: id, message }] : []
      }),
    /** Servers running a coordinator this GUI can't talk to. */
    incompatible: () => ctx.servers.list().filter((id) => phases[id]?.kind === "incompatible"),
    /** Tasks that need the user, on connected servers only. */
    attention: () => attentionCount(tasks().map((entry) => ({ task: entry.task, online: online(entry.server) }))),
    reload: () => Promise.all([...loads.keys()].map(load)),
    rpc: rpcOf,
    view: {
      get: (): View => viewStore.value?.view ?? "board",
      set: (view: View) => viewStore.set({ view }),
    },
    lastServer: {
      get: () => lastServer.value?.server,
      set: (server: string) => lastServer.set({ server }),
    },
  }
}

export type TaskStore = ReturnType<typeof createTaskStore>
