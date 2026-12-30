import { ENDED_STATUSES, NOTE_MAX_LENGTH, normalizeNote, PAUSABLE_STATUSES } from "../constants.js"
import type { InboxTarget } from "../gui/inbox.js"
import { errorMessage, HOOK_LABELS, projectName, type ProjectIcon } from "../gui/labels.js"
import { defaultServer, serverKey } from "../gui/servers.js"
import type { ServerTask, TaskStore } from "./store.js"

export interface ProjectOption {
  /** `serverKey(server, id)`: project IDs are per machine. */
  key: string
  server: string
  id: string
  directory: string
  name: string
  icon?: ProjectIcon
  archived?: boolean
}

/** The host services the GUI uses, fetched once per window. */
export function services(ctx: WindowContext) {
  return {
    Server: ctx.GetService("Server"),
    Sessions: ctx.GetService("Sessions"),
    Toast: ctx.GetService("Toast"),
    Dialog: ctx.GetService("Dialog"),
    Menu: ctx.GetService("Menu"),
    Tabs: ctx.GetService("Tabs"),
    Browser: ctx.GetService("Browser"),
    System: ctx.GetService("System"),
    Commands: ctx.GetService("Commands"),
  }
}

export type Services = ReturnType<typeof services>

/**
 * The projects on one server, by name. Archived projects are left out unless asked for: the board needs them because
 * tasks keep the project they were created in, which can be archived later (and a directory then gets a new project).
 */
export async function listProjects(
  host: Services,
  server: string,
  opts: { archived?: boolean } = {},
): Promise<ProjectOption[]> {
  const path = opts.archived ? "/api/project?archived=true" : "/api/project"
  const res = await host.Server.RequestAsync("GET", path, undefined, { server })
  if (!res.ok || !Array.isArray(res.json)) throw new Error(res.error || res.json?.message || `HTTP ${res.status}`)
  return (
    res.json as { id: string; canonical: string; name?: string; icon?: ProjectIcon; time?: { archived?: number } }[]
  )
    .map((p) => ({
      key: serverKey(server, p.id),
      server,
      id: p.id,
      directory: p.canonical,
      name: p.name || projectName(p.canonical),
      icon: p.icon,
      archived: p.time?.archived !== undefined,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Asks for a server (when more than one can take tasks), a project on it and an issue ID, then creates the task on
 * that server. A preferred project, such as the board's filter, fixes the server.
 */
export async function newTask(host: Services, store: TaskStore, preferred?: { server: string; projectID: string }) {
  const candidates = store.available()
  if (!candidates.length) {
    host.Toast.Show({ variant: "error", title: "No connected server runs the workflow plugin" })
    return
  }
  const session = host.Sessions.Routed()
  const focused = session ? store.canonical(session.serverId) : undefined
  let server: string | undefined | null
  if (preferred && candidates.includes(preferred.server)) {
    server = preferred.server
  } else {
    server = defaultServer({ candidates, focused, lastUsed: store.lastServer.get() })
    if (candidates.length > 1) {
      server = await host.Dialog.SelectAsync({
        title: "New task: choose a server",
        placeholder: "Search servers",
        value: server,
        options: candidates.map((id) => ({ label: store.serverName(id), description: id, value: id })),
      })
    }
  }
  if (!server) return

  let projects: ProjectOption[]
  try {
    projects = await listProjects(host, server)
  } catch (error) {
    host.Toast.Show({ variant: "error", title: "Could not list projects", description: errorMessage(error) })
    return
  }
  const current = preferred?.server === server ? preferred.projectID : focused === server ? session?.projectId : undefined
  const projectID = await host.Dialog.SelectAsync({
    title: candidates.length > 1 ? `New task on ${store.serverName(server)}: choose a project` : "New task: choose a project",
    placeholder: "Search projects",
    value: current,
    options: projects.map((p) => ({ label: p.name, description: p.directory, value: p.id })),
  })
  const project = projects.find((p) => p.id === projectID)
  if (!project) return
  const issueID = (
    await host.Dialog.PromptAsync({
      title: `New task in ${project.name}`,
      body: "The issue ID names the worktree and fills {{issueId}} in your prompts and scripts.",
      placeholder: "ENG-123",
      confirmLabel: "Create task",
    })
  )?.trim()
  if (!issueID) return
  try {
    await store.rpc(server)("createTask", { projectID: project.id, projectDirectory: project.directory, issueID })
    store.lastServer.set(server)
  } catch (error) {
    host.Toast.Show({ variant: "error", title: "Could not create the task", description: errorMessage(error) })
  }
}

/** Opens (or focuses) a session's tab. */
export function openSession(host: Services, server: string, sessionId: string) {
  host.Tabs.Open({ server, sessionId, focus: true })
}

/** How long to wait for the session's browser pane before falling back to the system browser. */
const PANE_TIMEOUT_SECONDS = 5

/**
 * Opens a URL in the built-in browser pane of a session, which it focuses as a tab first: the pane belongs to a
 * session. Uses the system browser when there's no session or this build has no browser, or when the pane can't open
 * the URL in time. Returns whether the session tab opened, so the board can close behind it.
 */
export function openInBrowser(host: Services, server: string, sessionId: string | undefined, url: string) {
  if (!sessionId || !host.Browser.Available()) {
    host.System.OpenExternal(url)
    return false
  }
  openSession(host, server, sessionId)
  task.spawn(async () => {
    const opened = await Promise.race([
      host.Browser.OpenAsync({ url, sessionId }).catch(() => null),
      task.wait(PANE_TIMEOUT_SECONDS).then(() => null),
    ])
    if (!opened) host.System.OpenExternal(url)
  })
  return true
}

/**
 * Opens an inbox item's target: its session as a focused tab, its PR in the built-in browser (else the system
 * browser), or the board, for a task with neither. Returns whether a session tab opened, so the board can close
 * behind it.
 */
export function openTarget(host: Services, store: TaskStore, server: string, target: InboxTarget, showBoard: () => void) {
  if (target.kind === "session") {
    openSession(host, server, target.id)
    return true
  }
  if (target.kind === "pr") return openInBrowser(host, server, target.session, target.url)
  store.view.set("board")
  showBoard()
  return false
}

/** Tasks with an action in flight, by `ServerTask.key`, for their cards' spinners. */
export function createBusy(changed: ScriptSignal) {
  const busy = new Set<string>()
  return {
    has: (key: string) => busy.has(key),
    /** Runs an action for a task, showing its spinner, and a toast titled `title` if it fails. */
    run: async (host: Services, key: string, title: string, action: () => Promise<unknown>) => {
      busy.add(key)
      changed.Fire()
      try {
        await action()
      } catch (error) {
        host.Toast.Show({ variant: "error", title, description: errorMessage(error) })
      } finally {
        busy.delete(key)
        changed.Fire()
      }
    },
  }
}

export type Busy = ReturnType<typeof createBusy>

interface MenuAction {
  id: string
  title: string
  icon?: string
  danger?: boolean
  run: () => unknown
}

/** A card's and an inbox row's ⋯ menu: what can be done to the task now. */
export function taskMenu(
  host: Services,
  store: TaskStore,
  busy: Busy,
  entry: ServerTask,
  close: () => void,
): MenuAction[] {
  const t = entry.task
  const server = entry.server
  const ended = ENDED_STATUSES.includes(t.status)
  const rpc = store.rpc(server)
  const taskID = { taskID: t.id }
  const run = (title: string, action: () => Promise<unknown>) => () => busy.run(host, entry.key, title, action)

  /** Asks for the note, starting from the current one, until it fits or the user cancels. */
  const editNote = async () => {
    let value = t.note ?? ""
    for (;;) {
      const input = await host.Dialog.PromptAsync({
        title: `${value ? "Edit" : "Add"} note for ${t.issueID}`,
        body: `One line, up to ${NOTE_MAX_LENGTH} characters. It shows at the top of the card.`,
        placeholder: "Note",
        initial: value,
        confirmLabel: "Save note",
      })
      if (input === null || input === undefined) return
      value = normalizeNote(input)
      if (value.length <= NOTE_MAX_LENGTH) break
      host.Toast.Show({
        variant: "error",
        title: "That note is too long",
        description: `Notes can be up to ${NOTE_MAX_LENGTH} characters; this one has ${value.length}.`,
      })
    }
    await busy.run(host, entry.key, "Could not save the note", () => rpc("setNote", { ...taskID, note: value }))
  }

  const abandon: MenuAction = {
    id: "abandon",
    title: "Abandon…",
    icon: "outline-hexagonal-warning",
    danger: true,
    run: async () => {
      const ok = await host.Dialog.ConfirmAsync({
        title: `Abandon ${t.issueID}?`,
        body: "Its sessions are archived, the abandoned hook runs, and the worktree is removed if it has no uncommitted changes.",
        confirmLabel: "Abandon",
        destructive: true,
      })
      if (ok) await busy.run(host, entry.key, "Could not abandon the task", () => rpc("abandonTask", taskID))
    },
  }

  const items: MenuAction[] = t.note
    ? [
        { id: "note-edit", title: "Edit Note", icon: "comment", run: editNote },
        { id: "note-clear", title: "Clear Note", icon: "close", run: run("Could not clear the note", () => rpc("setNote", taskID)) },
      ]
    : [{ id: "note-add", title: "Add Note", icon: "comment", run: editNote }]

  // A paused task is on hold: only Unpause and Abandon act on it.
  if (t.paused && !ended) {
    items.push({
      id: "unpause",
      title: "Unpause",
      icon: "outline-arrow-right",
      run: run("Could not unpause the task", () => rpc("unpauseTask", taskID)),
    })
    items.push(abandon)
    return items
  }
  if (PAUSABLE_STATUSES.includes(t.status)) {
    items.push({ id: "pause", title: "Pause", icon: "paused", run: run("Could not pause the task", () => rpc("pauseTask", taskID)) })
  }
  if (!ended && t.status !== "initializing" && t.status !== "failed") {
    items.push({ id: "check", title: "Check now", icon: "refresh", run: run("Could not refresh", () => rpc("refreshTask", taskID)) })
  }
  if (t.status === "failed") {
    items.push({ id: "retry", title: "Retry", icon: "refresh", run: run("Retry failed", () => rpc("retryTask", taskID)) })
  }
  if (!ended && t.pr && t.worktreeDirectory) {
    items.push({
      id: "feedback",
      title: "Start feedback session",
      icon: "plus",
      run: run("Could not start a feedback session", () => rpc("startFeedbackSession", taskID)),
    })
  }
  if (!ended && t.worktreeDirectory) {
    items.push({
      id: "ask",
      title: "Ask in a new session",
      icon: "plus",
      run: run("Could not start a session", async () => {
        const { sessionID } = await rpc("startAdhocSession", taskID)
        openSession(host, server, sessionID)
        close()
      }),
    })
  }
  if (!ended) {
    const hook = t.subStatus ?? t.status
    items.push({
      id: "hook",
      title: `Re-run ${HOOK_LABELS[hook]} hook`,
      icon: "console",
      run: run("Could not run the hook", () => rpc("rerunHook", taskID)),
    })
    items.push(abandon)
  } else {
    items.push({
      id: "remove",
      title: "Remove from board",
      icon: "outline-trash",
      danger: true,
      run: run("Could not remove the task", () => rpc("deleteTask", taskID)),
    })
  }
  return items
}

/** Opens a task's ⋯ menu beside `anchorKey` and runs the picked action. */
export async function openTaskMenu(
  host: Services,
  store: TaskStore,
  busy: Busy,
  entry: ServerTask,
  anchorKey: string,
  close: () => void,
) {
  const items = taskMenu(host, store, busy, entry, close)
  const picked = await host.Menu.OpenAsync({
    anchorKey,
    label: `Actions for ${entry.task.issueID}`,
    side: "bottom",
    align: "end",
    items: items.map((item) => ({ id: item.id, title: item.title, icon: item.icon, danger: item.danger })),
  })
  await items.find((item) => item.id === picked)?.run()
}

/** A Draft task's PR can be marked ready for review from its card. */
export const canMarkReady = (store: TaskStore, entry: ServerTask) => {
  const t = entry.task
  return store.online(entry.server) && t.status === "draft" && !t.paused && !!t.pr && !!t.worktreeDirectory
}
