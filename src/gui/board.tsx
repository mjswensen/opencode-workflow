import type { Plugin } from "@opencode/plugin/gui"
import { createEffect, createMemo, createResource, createSignal, For, Show } from "solid-js"
import type { Task } from "../schema.js"
import {
  attentionOf,
  COLUMNS,
  errorMessage,
  HOOK_LABELS,
  projectAvatar,
  projectName,
  type ProjectIcon,
  SUB_STATUS_LABELS,
  STATUS_LABELS,
} from "./labels.js"
import type { TaskStore } from "./tasks.js"

type Ctx = Parameters<Plugin.Setup>[0]

interface ProjectOption {
  id: string
  directory: string
  name: string
  icon?: ProjectIcon
}

export async function listProjects(ctx: Ctx): Promise<ProjectOption[]> {
  const projects = await ctx.client.project.list({})
  return projects
    .map((p) => ({ id: p.id, directory: p.canonical, name: p.name || projectName(p.canonical), icon: p.icon }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Asks for a project (defaulting to the focused session's) and an issue ID, then creates the task. */
export async function newTask(ctx: Ctx, store: TaskStore, preferredProjectID?: string) {
  let projects: ProjectOption[]
  try {
    projects = await listProjects(ctx)
  } catch (error) {
    ctx.toast.show({ variant: "error", title: "Could not list projects", description: errorMessage(error) })
    return
  }
  const current = preferredProjectID ?? ctx.sessions.current()?.project?.id
  const projectID = await ctx.dialogs.select({
    title: "New task: choose a project",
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
    await store.rpc().createTask({ projectID: project.id, projectDirectory: project.directory, issueID })
  } catch (error) {
    ctx.toast.show({ variant: "error", title: "Could not create the task", description: errorMessage(error) })
  }
}

export function Board(props: { ctx: Ctx; store: TaskStore; close: () => void }) {
  const ctx = props.ctx
  const ui = ctx.ui
  const [projectFilter, setProjectFilter] = createSignal<string>("all")
  const [expanded, setExpanded] = createSignal(false)
  const [projects] = createResource(() => listProjects(ctx).catch(() => []))

  const visible = createMemo(() =>
    props.store.tasks().filter((t) => projectFilter() === "all" || t.projectID === projectFilter()),
  )
  const projectsByID = createMemo(() => new Map((projects() ?? []).map((p) => [p.id, p])))
  const projectOf = (task: Task) => {
    const project = projectsByID().get(task.projectID)
    return { name: project?.name ?? projectName(task.projectDirectory), icon: project?.icon }
  }

  return (
    <div class="ocwf-board" role="dialog" aria-label="Workflow board">
      <header class="ocwf-header">
        <h2>Workflow</h2>
        <div class="ocwf-header-actions">
          <ui.Select
            label="Project"
            value={projectFilter()}
            onChange={setProjectFilter}
            options={[
              { value: "all", label: "All projects" },
              ...(projects() ?? []).map((p) => ({ value: p.id, label: p.name })),
            ]}
          />
          <ui.Button
            variant="contrast"
            icon="plus"
            onClick={() => void newTask(ctx, props.store, projectFilter() === "all" ? undefined : projectFilter())}
          >
            New task
          </ui.Button>
          <ui.Tooltip value="Reload">
            <ui.IconButton icon="refresh" label="Reload" variant="ghost" onClick={() => void props.store.reload()} />
          </ui.Tooltip>
          <ui.Tooltip value="Close" keys={["Esc"]}>
            <ui.IconButton icon="close" label="Close" variant="ghost" onClick={props.close} />
          </ui.Tooltip>
        </div>
      </header>

      <Show when={props.store.loadError()}>
        {(message) => <p class="ocwf-banner">The workflow coordinator isn't answering: {message()}</p>}
      </Show>

      <Show when={props.store.ready()} fallback={<div class="ocwf-loading"><ui.Loader size="large" /></div>}>
        <div class="ocwf-columns">
          <For each={COLUMNS}>
            {(column) => {
              const cards = () => visible().filter((t) => column.statuses.includes(t.status))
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
                        {(task) => <Card ctx={ctx} store={props.store} task={task} project={projectOf(task)} close={props.close} />}
                      </For>
                    </div>
                  </Show>
                </section>
              )
            }}
          </For>
        </div>
      </Show>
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

function Card(props: {
  ctx: Ctx
  store: TaskStore
  task: Task
  project: { name: string; icon?: ProjectIcon }
  close: () => void
}) {
  const ctx = props.ctx
  const ui = ctx.ui
  const [busy, setBusy] = createSignal(false)
  const task = () => props.task
  const ended = () => ["complete", "closed", "abandoned"].includes(task().status)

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
  const rpc = () => props.store.rpc()
  const taskID = () => ({ taskID: task().id })

  const openSession = (id: string) => {
    ctx.tabs.open({ server: "sidecar", id }, { focus: true })
    props.close()
  }

  // Open questions (forms) and permission prompts on the task's sessions. Events keep the synced data current, but
  // only from when this window connected, so fetch each session's current list once too.
  const data = () => ctx.servers.get("sidecar")?.data
  const sessionIDs = createMemo(() => task().sessions.map((session) => session.id), undefined, {
    equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]),
  })
  createEffect(() => {
    const synced = data()
    if (!synced || ended()) return
    for (const id of sessionIDs()) {
      synced.session.form.sync(id).catch(() => undefined)
      synced.session.permission.sync(id).catch(() => undefined)
    }
  })
  const asking = createMemo(() => {
    const synced = data()
    if (!synced || ended()) return false
    return sessionIDs().some(
      (id) => (synced.session.form.list(id)?.length ?? 0) > 0 || (synced.session.permission.list(id)?.length ?? 0) > 0,
    )
  })

  const menu = () => {
    const t = task()
    const items: { label: string; icon?: Parameters<typeof ui.Icon>[0]["name"]; onSelect(): void }[] = []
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
    if (!ended()) {
      const hook = t.subStatus ?? t.status
      items.push({
        label: `Re-run ${HOOK_LABELS[hook]} hook`,
        icon: "console",
        onSelect: () => void run("Could not run the hook", () => rpc().rerunHook(taskID())),
      })
      items.push({
        label: "Abandon…",
        icon: "circle-ban-sign",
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
      })
    } else {
      items.push({
        label: "Remove from board",
        icon: "trash",
        onSelect: () => void run("Could not remove the task", () => rpc().deleteTask(taskID())),
      })
    }
    return items
  }

  return (
    <article class="ocwf-card" data-attention={attentionOf(task(), asking())}>
      <div class="ocwf-card-head">
        <ProjectAvatar ui={ui} name={props.project.name} icon={props.project.icon} />
        <strong class="ocwf-issue">{task().issueID}</strong>
        <span class="ocwf-spacer" />
        <Show when={busy()}>
          <ui.Loader size="small" />
        </Show>
        <ui.Menu label={`Actions for ${task().issueID}`} trigger="icon" icon="outline-dots" placement="bottom-end" items={menu()} />
      </div>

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
            <a href={pr().url} onClick={(e) => (e.preventDefault(), void ctx.system.openExternal(pr().url))}>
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

      <Show when={task().sessions.length}>
        <div class="ocwf-sessions">
          <For each={task().sessions}>
            {(session, index) => (
              <button type="button" class="ocwf-session" onClick={() => openSession(session.id)} disabled={ended()}>
                {session.kind === "implement" ? "Implement" : `Feedback ${index()}`}
              </button>
            )}
          </For>
        </div>
      </Show>
    </article>
  )
}
