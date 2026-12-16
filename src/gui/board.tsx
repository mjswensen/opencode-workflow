import type { Plugin } from "@opencode/plugin/gui"
import { Browser } from "@opencode/plugin/gui/browser"
import { createEffect, createMemo, createResource, createRoot, createSignal, For, Show } from "solid-js"
import { ENDED_STATUSES, NOTE_MAX_LENGTH, normalizeNote, PAUSABLE_STATUSES } from "../schema.js"
import { INBOX_GROUPS, type InboxItem, type InboxTarget } from "./inbox.js"
import {
  attentionOf,
  nextStep,
  COLUMNS,
  errorMessage,
  HOOK_LABELS,
  projectAvatar,
  projectFilterOptions,
  projectName,
  type ProjectIcon,
  sessionLabel,
  SUB_STATUS_LABELS,
  STATUS_LABELS,
} from "./labels.js"
import { defaultServer, serverKey } from "./servers.js"
import type { ServerTask, TaskStore } from "./tasks.js"

type Ctx = Parameters<Plugin.Setup>[0]

export interface ProjectOption {
  /** `serverKey(server, id)`: project IDs are per machine. */
  key: string
  server: string
  id: string
  directory: string
  name: string
  icon?: ProjectIcon
}

/** The projects on one server, by name. */
export async function listProjects(ctx: Ctx, serverID: string): Promise<ProjectOption[]> {
  const server = ctx.servers.get(serverID)
  if (!server) throw new Error(`The server ${serverID} isn't listed`)
  const projects = await server.client.project.list({})
  return projects
    .map((p) => ({
      key: serverKey(serverID, p.id),
      server: serverID,
      id: p.id,
      directory: p.canonical,
      name: p.name || projectName(p.canonical),
      icon: p.icon,
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Asks for a server (when more than one can take tasks), a project on it and an issue ID, then creates the task on
 * that server. A preferred project, such as the board's filter, fixes the server.
 */
export async function newTask(ctx: Ctx, store: TaskStore, preferred?: { server: string; projectID: string }) {
  const candidates = store.available()
  if (!candidates.length) {
    ctx.toast.show({ variant: "error", title: "No connected server runs the workflow plugin" })
    return
  }
  const session = ctx.sessions.current()
  const focused = session ? store.canonical(session.server.id) : undefined
  let server: string | undefined
  if (preferred && candidates.includes(preferred.server)) {
    server = preferred.server
  } else {
    server = defaultServer({ candidates, focused, lastUsed: store.lastServer.get() })
    if (candidates.length > 1) {
      server = await ctx.dialogs.select({
        title: "New task: choose a server",
        placeholder: "Search servers",
        current: server,
        options: candidates.map((id) => ({ title: store.serverName(id), description: ctx.servers.get(id)?.url, value: id })),
      })
    }
  }
  if (!server) return

  let projects: ProjectOption[]
  try {
    projects = await listProjects(ctx, server)
  } catch (error) {
    ctx.toast.show({ variant: "error", title: "Could not list projects", description: errorMessage(error) })
    return
  }
  const current = preferred?.server === server ? preferred.projectID : focused === server ? session?.project?.id : undefined
  const projectID = await ctx.dialogs.select({
    title: candidates.length > 1 ? `New task on ${store.serverName(server)}: choose a project` : "New task: choose a project",
    placeholder: "Search projects",
    current,
    options: projects.map((p) => ({ title: p.name, description: p.directory, value: p.id })),
  })
  const project = projects.find((p) => p.id === projectID)
  if (!project) return
  const issueID = await ctx.dialogs.prompt({
    title: `New task in ${project.name}`,
    description: "The issue ID names the worktree and fills {{issueId}} in your prompts and scripts.",
    placeholder: "ENG-123",
    submit: "Create task",
  })
  if (!issueID) return
  try {
    await store.rpc(server).createTask({ projectID: project.id, projectDirectory: project.directory, issueID })
    store.lastServer.set(server)
  } catch (error) {
    ctx.toast.show({ variant: "error", title: "Could not create the task", description: errorMessage(error) })
  }
}

export function Board(props: { ctx: Ctx; store: TaskStore; close: () => void }) {
  const ctx = props.ctx
  const ui = ctx.ui
  const store = props.store
  const [projectFilter, setProjectFilter] = createSignal<string>("all")
  const [expanded, setExpanded] = createSignal(false)

  // Projects from every server on the board. A server that can't answer (offline, say) keeps its last list.
  const [projects] = createResource(
    () => store.servers().join("\n"),
    async (_key, { value: previous }: { value?: ProjectOption[] }) => {
      const lists = await Promise.all(
        store.servers().map((server) =>
          listProjects(ctx, server).catch(() => (previous ?? []).filter((p) => p.server === server)),
        ),
      )
      return lists.flat()
    },
  )

  const multiServer = () => store.servers().length > 1
  // Badges only matter when cards from more than one server are on the board.
  const badges = createMemo(() => new Set(store.tasks().map((entry) => entry.server)).size > 1)

  const visible = createMemo(() =>
    store
      .tasks()
      .filter((entry) => projectFilter() === "all" || serverKey(entry.server, entry.task.projectID) === projectFilter()),
  )
  const projectsByKey = createMemo(() => new Map((projects() ?? []).map((p) => [p.key, p])))
  const projectOf = (entry: ServerTask) => {
    const project = projectsByKey().get(serverKey(entry.server, entry.task.projectID))
    return { name: project?.name ?? projectName(entry.task.projectDirectory), icon: project?.icon }
  }
  const filtered = () => projectsByKey().get(projectFilter())
  const inbox = createMemo(() =>
    store
      .inbox()
      .filter((item) => projectFilter() === "all" || serverKey(item.entry.server, item.entry.task.projectID) === projectFilter()),
  )

  return (
    <div class="ocwf-board" role="dialog" aria-label="Workflow board">
      <header class="ocwf-header">
        <h2>Workflow</h2>
        <div class="ocwf-header-actions">
          <div class="ocwf-switch" role="group" aria-label="View">
            <button type="button" aria-pressed={store.view.get() === "board"} onClick={() => store.view.set("board")}>
              Board
            </button>
            <button type="button" aria-pressed={store.view.get() === "inbox"} onClick={() => store.view.set("inbox")}>
              Inbox
              <Show when={inbox().length}>{(count) => <span class="ocwf-count">{count()}</span>}</Show>
            </button>
          </div>
          <ui.Select
            label="Project"
            value={projectFilter()}
            onChange={setProjectFilter}
            options={[
              { value: "all", label: "All projects" },
              ...projectFilterOptions(
                projects() ?? [],
                store.tasks().map((entry) => serverKey(entry.server, entry.task.projectID)),
                multiServer() ? store.serverName : undefined,
              ),
            ]}
          />
          <ui.Button
            variant="contrast"
            icon="plus"
            onClick={() => {
              const project = filtered()
              void newTask(ctx, store, project ? { server: project.server, projectID: project.id } : undefined)
            }}
          >
            New task
          </ui.Button>
          <ui.Tooltip value="Reload">
            <ui.IconButton icon="refresh" label="Reload" variant="ghost" onClick={() => void store.reload()} />
          </ui.Tooltip>
          {/* The host closes dialogs on Escape; this isn't our command, so read the chord's labels by name. */}
          <ui.Tooltip value="Close" keys={ctx.keybinds.keys("escape")}>
            <ui.IconButton icon="close" label="Close" variant="ghost" onClick={props.close} />
          </ui.Tooltip>
        </div>
      </header>

      <For each={store.loadErrors()}>
        {(failure) => (
          <p class="ocwf-banner">
            The workflow coordinator on {store.serverName(failure.server)} isn't answering: {failure.message}
          </p>
        )}
      </For>
      <For each={store.incompatible()}>
        {(server) => (
          <p class="ocwf-note">
            {store.serverName(server)} runs a version of the workflow plugin this board can't read, so its tasks aren't
            shown. Install the same version on both machines.
          </p>
        )}
      </For>

      <Show when={store.ready()} fallback={<div class="ocwf-loading"><ui.Loader size="large" /></div>}>
        <Show
          when={store.view.get() === "inbox"}
          fallback={
        <div class="ocwf-columns">
          <For each={COLUMNS}>
            {(column) => {
              const cards = () => visible().filter((entry) => column.statuses.includes(entry.task.status))
              const collapsed = () => !!column.collapsible && !expanded()
              return (
                <section class="ocwf-column" classList={{ "ocwf-collapsed": collapsed() }}>
                  <button
                    type="button"
                    class="ocwf-column-title"
                    disabled={!column.collapsible}
                    onClick={() => setExpanded(!expanded())}
                    title={column.collapsible ? (collapsed() ? "Show" : "Hide") : undefined}
                  >
                    <span>{column.title}</span>
                    <span class="ocwf-count">{cards().length}</span>
                  </button>
                  <Show when={!collapsed()}>
                    <div class="ocwf-cards">
                      <For each={cards()} fallback={<p class="ocwf-empty">No tasks</p>}>
                        {(entry) => (
                          <Card
                            ctx={ctx}
                            store={store}
                            entry={entry}
                            project={projectOf(entry)}
                            badge={badges() ? store.serverName(entry.server) : undefined}
                            close={props.close}
                          />
                        )}
                      </For>
                    </div>
                  </Show>
                </section>
              )
            }}
          </For>
        </div>
          }
        >
          <Inbox
            ctx={ctx}
            store={store}
            items={inbox()}
            projectOf={projectOf}
            badges={badges()}
            close={props.close}
          />
        </Show>
      </Show>
    </div>
  )
}

/**
 * Opens an inbox item's target: its session as a focused tab, its PR in the built-in browser (else the system
 * browser), or the board, for a task with neither. Returns whether a session tab opened, so the window can close
 * behind it.
 */
export function openTarget(ctx: Ctx, store: TaskStore, server: string, target: InboxTarget, showBoard: () => void) {
  if (target.kind === "session") {
    ctx.tabs.open({ server, id: target.id }, { focus: true })
    return true
  }
  if (target.kind === "pr") return openInBrowser(ctx, server, target.session, target.url)
  store.view.set("board")
  showBoard()
  return false
}

/** How long to wait for the session's browser pane before falling back to the system browser. */
const PANE_TIMEOUT = 5000

/**
 * Opens a URL in the built-in browser pane of a session, which it focuses as a tab first: the pane belongs to a
 * session. Uses the system browser when there's no session or the browser plugin isn't running (as on the web), or
 * when the pane can't open the URL in time. Returns whether the session tab opened.
 */
function openInBrowser(ctx: Ctx, server: string, sessionID: string | undefined, url: string) {
  const browser = ctx.use(Browser)()
  if (!sessionID || browser.status !== "active") {
    void ctx.system.openExternal(url)
    return false
  }
  ctx.tabs.open({ server, id: sessionID }, { focus: true })
  // The tab mounts its session, and the pane attaches to it, after this returns.
  createRoot((dispose) => {
    let done = false
    const finish = (open: () => void) => {
      if (done) return
      done = true
      clearTimeout(timeout)
      open()
      queueMicrotask(dispose)
    }
    const timeout = setTimeout(() => finish(() => void ctx.system.openExternal(url)), PANE_TIMEOUT)
    createEffect(() => {
      const session = ctx.sessions.current()
      if (session?.server.id !== server || session.id !== sessionID) return
      if (!browser.value.canOpen(session, url)) return
      finish(() => browser.value.open(session, url))
    })
  })
  return true
}

/** The tasks that need the user, grouped by how much they block, oldest first. */
function Inbox(props: {
  ctx: Ctx
  store: TaskStore
  items: InboxItem<ServerTask>[]
  projectOf: (entry: ServerTask) => { name: string; icon?: ProjectIcon }
  badges: boolean
  close: () => void
}) {
  // Rows follow the stable task entries, so a change re-renders a row instead of replacing it.
  const byKey = createMemo(() => new Map(props.items.map((item) => [item.entry.key, item])))
  const groups = createMemo(() =>
    INBOX_GROUPS.map((group, index) => ({
      ...group,
      entries: props.items.filter((item) => item.group === index).map((item) => item.entry),
    })).filter((group) => group.entries.length),
  )
  return (
    <Show when={groups().length} fallback={<p class="ocwf-inbox-empty">Nothing needs you right now</p>}>
      <div class="ocwf-inbox">
        <For each={groups()}>
          {(group) => (
            <section class="ocwf-inbox-group" aria-label={group.title}>
              <h3>
                <span>{group.title}</span>
                <span class="ocwf-count">{group.entries.length}</span>
              </h3>
              <For each={group.entries}>
                {(entry) => (
                  <Show when={byKey().get(entry.key)}>
                    {(item) => (
                      <InboxRow
                        ctx={props.ctx}
                        store={props.store}
                        entry={entry}
                        item={item()}
                        project={props.projectOf(entry)}
                        badge={props.badges ? props.store.serverName(entry.server) : undefined}
                        close={props.close}
                      />
                    )}
                  </Show>
                )}
              </For>
            </section>
          )}
        </For>
      </div>
    </Show>
  )
}

function InboxRow(props: {
  ctx: Ctx
  store: TaskStore
  entry: ServerTask
  item: InboxItem<ServerTask>
  project: { name: string; icon?: ProjectIcon }
  badge?: string
  close: () => void
}) {
  const ui = props.ctx.ui
  const { task, server, busy, menu } = useTaskActions(props)
  const open = () => {
    if (openTarget(props.ctx, props.store, server(), props.item.target, () => undefined)) props.close()
  }
  const hint = () => {
    const target = props.item.target
    return target.kind === "session"
      ? `Open the ${sessionLabel(task(), target.id)} session`
      : target.kind === "pr"
        ? `Open PR #${task().pr?.number}`
        : "Show on the board"
  }
  return (
    <div class="ocwf-inbox-row" data-attention={props.item.reason}>
      <button type="button" class="ocwf-inbox-open" onClick={open} title={hint()}>
        <ProjectAvatar ui={ui} name={props.project.name} icon={props.project.icon} />
        <span class="ocwf-inbox-text">
          <span class="ocwf-inbox-line">
            <Show when={props.badge}>{(name) => <span class="ocwf-server">{name()}</span>}</Show>
            <strong class="ocwf-issue">{task().issueID}</strong>
            <Show when={task().pr?.title}>{(title) => <span class="ocwf-inbox-title">{title()}</span>}</Show>
          </span>
          <span class="ocwf-inbox-step">{props.item.step}</span>
        </span>
      </button>
      <Show when={busy()}>
        <ui.Loader size="small" />
      </Show>
      <ui.Menu label={`Actions for ${task().issueID}`} trigger="icon" icon="outline-dots" placement="bottom-end" items={menu()} />
    </div>
  )
}

/** The project's icon as the sidebar shows it, named by a tooltip since it replaces the project name on the card. */
function ProjectAvatar(props: { ui: Ctx["ui"]; name: string; icon?: ProjectIcon }) {
  const avatar = createMemo(() => projectAvatar(props.name, props.icon))
  const image = () => {
    const a = avatar()
    return a.kind === "image" ? a.src : undefined
  }
  const letter = () => {
    const a = avatar()
    return a.kind === "letter" ? a : undefined
  }
  return (
    <props.ui.Tooltip value={props.name}>
      <span class="ocwf-avatar" role="img" aria-label={props.name} data-color={letter()?.color}>
        <Show when={image()} fallback={letter()?.letter}>
          {(src) => <img src={src()} alt="" draggable={false} />}
        </Show>
      </span>
    </props.ui.Tooltip>
  )
}

/** What a card and an inbox row share: the task's state, its ⋯ menu, and opening its sessions and PR. */
function useTaskActions(props: { ctx: Ctx; store: TaskStore; entry: ServerTask; close: () => void }) {
  const ctx = props.ctx
  const [busy, setBusy] = createSignal(false)
  const task = () => props.entry.task
  // Every action goes to the server the task was loaded from.
  const server = () => props.entry.server
  const online = () => props.store.online(server())
  const ended = () => ENDED_STATUSES.includes(task().status)

  const run = async (title: string, action: () => Promise<unknown>) => {
    setBusy(true)
    try {
      await action()
    } catch (error) {
      ctx.toast.show({ variant: "error", title, description: errorMessage(error) })
    } finally {
      setBusy(false)
    }
  }
  const rpc = () => props.store.rpc(server())
  const taskID = () => ({ taskID: task().id })

  const openSession = (id: string) => {
    ctx.tabs.open({ server: server(), id }, { focus: true })
    props.close()
  }

  const asking = () => props.store.asking(props.entry.key)
  const attention = createMemo(() => (online() ? attentionOf(task(), !!asking()) : undefined))
  const step = () => {
    const reason = attention()
    return reason && nextStep(reason, task(), asking())
  }

  const abandon = () => {
    const t = task()
    return {
      label: "Abandon…",
      icon: "circle-ban-sign" as const,
      onSelect: () =>
        void (async () => {
          const ok = await ctx.dialogs.confirm({
            title: `Abandon ${t.issueID}?`,
            description:
              "Its sessions are archived, the abandoned hook runs, and the worktree is removed if it has no uncommitted changes.",
            confirm: "Abandon",
            danger: true,
          })
          if (ok) await run("Could not abandon the task", () => rpc().abandonTask(taskID()))
        })(),
    }
  }

  /** Asks for the note, starting from the current one, until it fits or the user cancels. */
  const editNote = async () => {
    let value = task().note ?? ""
    for (;;) {
      const input = await ctx.dialogs.prompt({
        title: `${value ? "Edit" : "Add"} note for ${task().issueID}`,
        description: `One line, up to ${NOTE_MAX_LENGTH} characters. It shows at the top of the card.`,
        placeholder: "Note",
        value,
        submit: "Save note",
      })
      if (input === undefined) return
      value = normalizeNote(input)
      if (value.length <= NOTE_MAX_LENGTH) break
      ctx.toast.show({
        variant: "error",
        title: "That note is too long",
        description: `Notes can be up to ${NOTE_MAX_LENGTH} characters; this one has ${value.length}.`,
      })
    }
    await run("Could not save the note", () => rpc().setNote({ ...taskID(), note: value }))
  }

  const noteItems = () =>
    task().note
      ? [
          { label: "Edit Note", icon: "edit" as const, onSelect: () => void editNote() },
          {
            label: "Clear Note",
            icon: "outline-xmark" as const,
            onSelect: () => void run("Could not clear the note", () => rpc().setNote(taskID())),
          },
        ]
      : [{ label: "Add Note", icon: "edit" as const, onSelect: () => void editNote() }]

  const menu = () => {
    const t = task()
    const items: { label: string; icon?: Parameters<typeof ctx.ui.Icon>[0]["name"]; onSelect(): void }[] = [
      ...noteItems(),
    ]
    // A paused task is on hold: only Unpause and Abandon act on it.
    if (t.paused && !ended()) {
      items.push({
        label: "Unpause",
        icon: "outline-arrow-right",
        onSelect: () => void run("Could not unpause the task", () => rpc().unpauseTask(taskID())),
      })
      items.push(abandon())
      return items
    }
    if (PAUSABLE_STATUSES.includes(t.status)) {
      items.push({
        label: "Pause",
        icon: "stop",
        onSelect: () => void run("Could not pause the task", () => rpc().pauseTask(taskID())),
      })
    }
    if (!ended() && t.status !== "initializing" && t.status !== "failed") {
      items.push({ label: "Check now", icon: "refresh", onSelect: () => void run("Could not refresh", () => rpc().refreshTask(taskID())) })
    }
    if (t.status === "failed") {
      items.push({ label: "Retry", icon: "reset", onSelect: () => void run("Retry failed", () => rpc().retryTask(taskID())) })
    }
    if (!ended() && t.pr && t.worktreeDirectory) {
      items.push({
        label: "Start feedback session",
        icon: "new-session",
        onSelect: () => void run("Could not start a feedback session", () => rpc().startFeedbackSession(taskID())),
      })
    }
    if (!ended() && t.worktreeDirectory) {
      items.push({
        label: "Ask in a new session",
        icon: "new-session",
        onSelect: () =>
          void run("Could not start a session", async () => openSession((await rpc().startAdhocSession(taskID())).sessionID)),
      })
    }
    if (!ended()) {
      const hook = t.subStatus ?? t.status
      items.push({
        label: `Re-run ${HOOK_LABELS[hook]} hook`,
        icon: "console",
        onSelect: () => void run("Could not run the hook", () => rpc().rerunHook(taskID())),
      })
      items.push(abandon())
    } else {
      items.push({
        label: "Remove from board",
        icon: "trash",
        onSelect: () => void run("Could not remove the task", () => rpc().deleteTask(taskID())),
      })
    }
    return items
  }

  /** A Draft task's PR can be marked ready for review from its card. */
  const canMarkReady = () => {
    const t = task()
    return online() && t.status === "draft" && !t.paused && !!t.pr && !!t.worktreeDirectory
  }
  const markReady = () => void run("Could not mark the PR ready", () => rpc().markPrReady(taskID()))

  return { task, server, online, ended, busy, menu, openSession, attention, step, canMarkReady, markReady }
}

function Card(props: {
  ctx: Ctx
  store: TaskStore
  entry: ServerTask
  project: { name: string; icon?: ProjectIcon }
  /** The server's name, when cards from more than one server are on the board. */
  badge?: string
  close: () => void
}) {
  const ctx = props.ctx
  const ui = ctx.ui
  const { task, server, online, ended, busy, menu, openSession, attention, step, canMarkReady, markReady } =
    useTaskActions(props)
  // Like the inbox: in the built-in browser beside the latest session. An ended task's sessions are archived and an
  // offline server's can't open, as the session buttons show, so those use the system browser.
  const openPr = (url: string) => {
    const session = ended() || !online() ? undefined : task().sessions.at(-1)?.id
    if (openInBrowser(ctx, server(), session, url)) props.close()
  }

  return (
    <article
      class="ocwf-card"
      data-attention={attention()}
      data-offline={online() ? undefined : ""}
      data-paused={task().paused ? "" : undefined}
    >
      <Show when={task().note}>
        {(note) => (
          <header class="ocwf-card-note" title={note()}>
            {note()}
          </header>
        )}
      </Show>
      <div class="ocwf-card-head">
        <ProjectAvatar ui={ui} name={props.project.name} icon={props.project.icon} />
        <Show when={props.badge}>{(name) => <span class="ocwf-server">{name()}</span>}</Show>
        <strong class="ocwf-issue">{task().issueID}</strong>
        <Show when={task().autoStarted}>
          <span class="ocwf-auto" title="Started by the project's auto-start command">
            auto-started
          </span>
        </Show>
        <span class="ocwf-spacer" />
        <Show when={task().paused && !ended()}>
          <span class="ocwf-chip ocwf-paused" title="Polling, hooks and feedback sessions are on hold until you unpause">
            Paused
          </span>
        </Show>
        <Show when={!online()}>
          <span class="ocwf-chip ocwf-offline">Offline</span>
        </Show>
        <Show when={busy()}>
          <ui.Loader size="small" />
        </Show>
        <ui.Menu
          label={`Actions for ${task().issueID}`}
          trigger="icon"
          icon="outline-dots"
          placement="bottom-end"
          items={menu()}
          disabled={!online()}
        />
      </div>

      <Show when={task().pr?.title}>
        {(title) => (
          <p class="ocwf-title" title={title()}>
            {title()}
          </p>
        )}
      </Show>

      <Show when={task().status !== "refining" ? undefined : task().subStatus}>
        {(sub) => (
          <span class="ocwf-chip" data-sub={sub()}>
            {SUB_STATUS_LABELS[sub()]}
          </span>
        )}
      </Show>
      <Show when={["complete", "closed", "failed", "abandoned"].includes(task().status)}>
        <span class="ocwf-chip" data-status={task().status}>
          {STATUS_LABELS[task().status]}
        </span>
      </Show>

      <div class="ocwf-meta">
        <Show when={task().pr}>
          {(pr) => (
            <a href={pr().url} onClick={(e) => (e.preventDefault(), openPr(pr().url))}>
              PR #{pr().number}
            </a>
          )}
        </Show>
        <Show when={task().branch}>{(branch) => <code>{branch()}</code>}</Show>
      </div>

      <Show when={task().feedback?.length}>
        <ul class="ocwf-feedback">
          <For each={task().feedback}>{(item) => <li>{item}</li>}</For>
        </ul>
      </Show>

      <Show when={task().error}>
        {(error) => (
          <details class="ocwf-error">
            <summary>
              {error().step ? `Failed at ${error().step}: ` : ""}
              {error().message}
            </summary>
            <Show when={error().output}>{(output) => <pre>{output()}</pre>}</Show>
          </details>
        )}
      </Show>
      <Show when={task().pollError}>{(message) => <p class="ocwf-warning">Can't check GitHub: {message()}</p>}</Show>
      <For each={task().warnings.slice(-3)}>{(warning) => <p class="ocwf-warning">{warning}</p>}</For>

      <Show when={task().sessions.length || task().adhocSessions?.length}>
        <div class="ocwf-sessions">
          <For each={task().sessions}>
            {(session, index) => {
              const running = () => props.store.sessionRunning(props.entry, session.id)
              return (
                <button
                  type="button"
                  class="ocwf-session"
                  data-running={running() ? "" : undefined}
                  title={running() ? "Working" : undefined}
                  onClick={() => openSession(session.id)}
                  disabled={ended() || !online()}
                >
                  {session.kind === "implement" ? "Implement" : `Feedback ${index()}`}
                </button>
              )
            }}
          </For>
          <For each={task().adhocSessions}>
            {(session, index) => {
              const waiting = () => {
                const kind = props.store.askingKind(props.entry, session.id)
                return kind && (kind === "question" ? "Waiting for your answer" : "Waiting for your permission")
              }
              // A session blocked on the user still counts as running; the waiting mark says more, so it wins.
              const running = () => !waiting() && props.store.sessionRunning(props.entry, session.id)
              return (
                <button
                  type="button"
                  class="ocwf-session"
                  data-waiting={waiting() ? "" : undefined}
                  data-running={running() ? "" : undefined}
                  title={waiting() ?? (running() ? "Working" : undefined)}
                  onClick={() => openSession(session.id)}
                  disabled={ended() || !online()}
                >
                  Ask {index() + 1}
                </button>
              )
            }}
          </For>
        </div>
      </Show>

      <Show when={canMarkReady()}>
        <div class="ocwf-actions">
          <ui.Button variant="contrast" size="small" busy={busy()} onClick={markReady}>
            Mark ready for review
          </ui.Button>
        </div>
      </Show>

      <Show when={step()}>{(text) => <footer class="ocwf-next">{text()}</footer>}</Show>
    </article>
  )
}
