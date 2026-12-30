import { ENDED_STATUSES } from "../constants.js"
import { INBOX_GROUPS, type InboxItem } from "../gui/inbox.js"
import {
  type Attention,
  attentionOf,
  COLUMNS,
  nextStep,
  projectAvatar,
  projectFilterOptions,
  projectName,
  type ProjectIcon,
  replacedProjects,
  resolveProject,
  sessionLabel,
  STATUS_LABELS,
  SUB_STATUS_LABELS,
} from "../gui/labels.js"
import { serverKey } from "../gui/servers.js"
import {
  type Busy,
  canMarkReady,
  listProjects,
  newTask,
  openInBrowser,
  openSession,
  openTarget,
  openTaskMenu,
  type ProjectOption,
  type Services,
} from "./actions.js"
import type { ServerTask, TaskStore } from "./store.js"

const ui = require("@opencode/ui")

type Child = UiNode | string | number | null | undefined | false

/** A card's colors while it waits on the user, by why. */
const ATTENTION_STYLE: Record<Attention, { fill: Color; border: Color }> = {
  asking: { fill: "status-warning-bg", border: "avatar-orange" },
  failed: { fill: "status-danger-bg", border: "status-danger" },
  review_draft: { fill: "status-info-bg", border: "status-info" },
  feedback: { fill: "status-warning-bg", border: "status-warning" },
  feedback_stalled: { fill: "surface-1", border: "avatar-purple" },
  merge: { fill: "status-success-bg", border: "status-success" },
}

const COLUMN_WIDTH = 280
const COLLAPSED_WIDTH = 160

/**
 * The Workflow board: a dialog with the tasks of every server, as columns by status or as an inbox of what needs the
 * user. Holds the window's view state (project filter, expanded column and errors) and the projects list.
 */
export function createBoard(ctx: WindowContext, host: Services, store: TaskStore, busy: Busy) {
  const local = ctx.CreateSignal<[]>()
  let projectFilter = "all"
  let expanded = false
  const openErrors = new Set<string>()

  // Projects from every server on the board. A server that can't answer (offline, say) keeps its last list.
  let projects: ProjectOption[] = []
  let projectsFor = ""
  const loadProjects = () => {
    const servers = store.servers()
    const key = servers.join("\n")
    if (key === projectsFor) return
    projectsFor = key
    task.spawn(async () => {
      const previous = projects
      const lists = await Promise.all(
        servers.map((server) => listProjects(host, server, { archived: true }).catch(() => previous.filter((p) => p.server === server))),
      )
      if (projectsFor !== key) return
      projects = lists.flat()
      local.Fire()
      adoptReplaced()
    })
  }

  // When OpenCode gives a folder a new project it archives the old one, but the workflow's tasks and settings stay
  // under the old ID. Each move is asked for once per window; the coordinator does nothing when nothing is left.
  const adoptAsked = new Set<string>()
  const adoptReplaced = () => {
    for (const move of replacedProjects(projects)) {
      const key = `${move.server}\n${move.from}\n${move.to}`
      if (adoptAsked.has(key)) continue
      adoptAsked.add(key)
      task.spawn(async () => {
        // An older coordinator doesn't know the method; its data simply stays put.
        const result = await store.rpc(move.server)("adoptProject", { from: move.from, to: move.to }).catch(() => undefined)
        if (!result || (!result.tasks && result.settings === "none" && !result.autoStarted)) return
        const name = projects.find((p) => p.server === move.server && p.id === move.to)?.name ?? "A project"
        host.Toast.Show({
          variant: result.settings === "kept" ? "default" : "success",
          title: `Moved ${name}'s workflow to its new project`,
          description:
            result.settings === "kept"
              ? "Both projects had their own settings, so the old project's settings were left in place."
              : `${result.tasks} task${result.tasks === 1 ? "" : "s"}${result.settings === "moved" ? " and its settings" : ""}`,
        })
      })
    }
  }
  store.changed.Connect(() => {
    if (host.Dialog.IsOpen("board")) loadProjects()
  })

  const open = () => {
    if (host.Dialog.IsOpen("board")) return
    projectsFor = ""
    loadProjects()
    host.Dialog.Open("board")
  }
  const close = () => {
    if (host.Dialog.IsOpen("board")) host.Dialog.Close()
  }
  const toggle = () => (host.Dialog.IsOpen("board") ? close() : open())

  const resolve = (entry: ServerTask) => resolveProject(projects, { server: entry.server, ...entry.task })
  /** The filter key of a task's project, which may be a stand-in when the task's own project is gone. */
  const projectKeyOf = (entry: ServerTask) => resolve(entry)?.key ?? serverKey(entry.server, entry.task.projectID)

  const matchesFilter = (entry: ServerTask) => projectFilter === "all" || projectKeyOf(entry) === projectFilter

  const projectOf = (entry: ServerTask) => {
    const project = resolve(entry)
    return { name: project?.name ?? projectName(entry.task.projectDirectory), icon: project?.icon }
  }

  /** The project's icon as the sidebar shows it, named by a tooltip since it replaces the project name. */
  const avatar = (key: string, project: { name: string; icon?: ProjectIcon }) => {
    const a = projectAvatar(project.name, project.icon)
    const letter = (text: string, fill: Color) =>
      ui.box({ key: `${key}-letter`, w: 18, h: 18, radius: 4, center: true, fill, border: "avatar-ring", borderWidth: 0.5 }, [
        ui.text(text, { size: 11, weight: "semibold", color: "avatar-text" }),
      ])
    if (a.kind === "image") {
      return ui.image(
        { key, src: a.src, w: 18, h: 18, radius: 4, fit: "cover", role: "img", label: project.name, help: project.name },
        letter(Array.from(project.name)[0]?.toUpperCase() ?? "", "surface-3"),
      )
    }
    return ui.box({ key: `${key}-wrap`, role: "img", label: project.name, help: project.name }, [
      letter(a.letter, a.color === "gray" ? "surface-3" : (`avatar-${a.color}` as Color)),
    ])
  }

  const chip = (key: string, text: string, color: Color = "text-weak", help?: string) =>
    ui.box({ key, px: 6, py: 1, radius: 4, fill: "surface-2", help }, [ui.text(text, { size: 11, color, noWrap: true })])

  const menuButton = (entry: ServerTask, key: string, disabled = false) =>
    ui.iconButton({
      key,
      icon: "outline-dots",
      label: `Actions for ${entry.task.issueID}`,
      variant: "ghost",
      size: "small",
      menuTrigger: true,
      disabled,
      onPress: () => void openTaskMenu(host, store, busy, entry, key, close),
    })

  const sessionButton = (
    key: string,
    label: string,
    opts: { running: boolean; waiting?: string; disabled: boolean; onPress: () => void },
  ) =>
    ui.row(
      {
        key,
        role: "button",
        label,
        help: opts.waiting ?? (opts.running ? "Working" : undefined),
        disabled: opts.disabled,
        align: "center",
        gap: 4,
        px: 8,
        py: 3,
        radius: 6,
        fill: "surface-2",
        hover: "surface-hover",
        press: "surface-press",
        border: opts.waiting ? "avatar-orange" : "border-weak",
        opacity: opts.disabled ? 0.5 : 1,
        onPress: opts.disabled ? undefined : opts.onPress,
      },
      [
        opts.waiting ? ui.icon("comment", { size: 12, tone: "warning" }) : opts.running ? ui.loader({ size: 10 }) : null,
        ui.text(label, { size: 12, noWrap: true }),
      ],
    )

  const card = (entry: ServerTask, badge: string | undefined): UiNode => {
    const t = entry.task
    const k = `card-${entry.key}`
    const online = store.online(entry.server)
    const ended = ENDED_STATUSES.includes(t.status)
    const asking = store.asking(entry.key)
    const attention = online ? attentionOf(t, !!asking) : undefined
    const style = attention ? ATTENTION_STYLE[attention] : undefined
    const step = attention && nextStep(attention, t, asking)
    const sessionsOpen = !ended && online
    const close_ = close

    // Like the inbox: in the built-in browser beside the latest session. An ended task's sessions are archived and an
    // offline server's can't open, as the session buttons show, so those use the system browser.
    const openPr = (url: string) => {
      const session = ended || !online ? undefined : t.sessions.at(-1)?.id
      if (openInBrowser(host, entry.server, session, url)) close_()
    }

    const errorOpen = openErrors.has(entry.key)
    const children: Child[] = [
      t.note
        ? ui.box({ key: `${k}-note`, px: 10, py: 4, fill: style?.border ?? "surface-3", help: t.note }, [
            ui.text(t.note, { size: 12, weight: "medium", color: style ? "text-on-accent" : "text-base", truncate: true }),
          ])
        : null,
      ui.col({ key: `${k}-body`, px: 10, pt: 8, pb: step ? 6 : 10, gap: 6 }, [
        ui.row({ key: `${k}-head`, align: "center", gap: 6 }, [
          avatar(`${k}-avatar`, projectOf(entry)),
          badge ? chip(`${k}-server`, badge) : null,
          ui.text(t.issueID, { size: 13, weight: "semibold", color: "text-strong", noWrap: true }),
          t.autoStarted ? chip(`${k}-auto`, "auto-started", "text-weak", "Started by the project's auto-start command") : null,
          ui.spacer({ key: `${k}-spacer` }),
          t.paused && !ended
            ? chip(`${k}-paused`, "Paused", "status-warning", "Polling, hooks and feedback sessions are on hold until you unpause")
            : null,
          online ? null : chip(`${k}-offline`, "Offline"),
          busy.has(entry.key) ? ui.loader({ key: `${k}-busy`, size: 12 }) : null,
          menuButton(entry, `${k}-menu`, !online),
        ]),
        t.pr?.title ? ui.text(t.pr.title, { key: `${k}-title`, size: 12, color: "text-base", maxLines: 2, help: t.pr.title }) : null,
        t.status === "refining" && t.subStatus
          ? chip(`${k}-sub`, SUB_STATUS_LABELS[t.subStatus], t.subStatus === "responding_to_feedback" ? "status-warning" : "text-weak")
          : null,
        ["complete", "closed", "failed", "abandoned"].includes(t.status)
          ? chip(`${k}-status`, STATUS_LABELS[t.status], t.status === "failed" ? "status-danger" : t.status === "complete" ? "status-success" : "text-weak")
          : null,
        t.pr || t.branch
          ? ui.row({ key: `${k}-meta`, align: "center", gap: 8 }, [
              t.pr
                ? ui.box({ key: `${k}-pr`, role: "link", label: `Open PR #${t.pr.number}`, onPress: () => openPr(t.pr!.url) }, [
                    ui.text(`PR #${t.pr.number}`, { size: 12, color: "text-interactive", noWrap: true }),
                  ])
                : null,
              t.branch ? ui.text(t.branch, { key: `${k}-branch`, size: 11, mono: true, color: "text-weak", truncate: true, shrink: true }) : null,
            ])
          : null,
        t.feedback?.length
          ? ui.col(
              { key: `${k}-feedback`, gap: 2 },
              t.feedback.map((item, i) => ui.text(`• ${item}`, { key: `${k}-fb-${i}`, size: 12, color: "text-base", wrap: true })),
            )
          : null,
        t.error
          ? ui.col({ key: `${k}-error`, gap: 4 }, [
              ui.row(
                {
                  key: `${k}-error-summary`,
                  role: "button",
                  label: errorOpen ? "Hide the output" : "Show the output",
                  gap: 4,
                  align: "start",
                  onPress: t.error.output
                    ? () => {
                        if (errorOpen) openErrors.delete(entry.key)
                        else openErrors.add(entry.key)
                        local.Fire()
                      }
                    : undefined,
                },
                [
                  t.error.output ? ui.icon(errorOpen ? "chevron-down" : "outline-chevron-right", { size: 12, color: "status-danger" }) : null,
                  ui.text(`${t.error.step ? `Failed at ${t.error.step}: ` : ""}${t.error.message}`, {
                    size: 12,
                    color: "status-danger",
                    wrap: true,
                    shrink: true,
                  }),
                ],
              ),
              errorOpen && t.error.output
                ? ui.box({ key: `${k}-error-output`, pad: 6, radius: 4, fill: "surface-2", maxH: 200, scrollY: true }, [
                    ui.text(t.error.output, { size: 11, mono: true, wrap: true, selectable: true }),
                  ])
                : null,
            ])
          : null,
        t.pollError ? ui.text(`Can't check GitHub: ${t.pollError}`, { key: `${k}-poll`, size: 12, color: "status-warning", wrap: true }) : null,
        ...t.warnings.slice(-3).map((warning, i) => ui.text(warning, { key: `${k}-warn-${i}`, size: 12, color: "status-warning", wrap: true })),
        t.sessions.length || t.adhocSessions?.length
          ? ui.row({ key: `${k}-sessions`, gap: 6, wrap: true }, [
              ...t.sessions.map((session, index) =>
                sessionButton(`${k}-s-${session.id}`, session.kind === "implement" ? "Implement" : `Feedback ${index}`, {
                  running: store.sessionRunning(entry, session.id),
                  disabled: !sessionsOpen,
                  onPress: () => {
                    openSession(host, entry.server, session.id)
                    close_()
                  },
                }),
              ),
              ...(t.adhocSessions ?? []).map((session, index) => {
                const kind = store.askingKind(entry, session.id)
                const waiting = kind && (kind === "question" ? "Waiting for your answer" : "Waiting for your permission")
                return sessionButton(`${k}-a-${session.id}`, `Ask ${index + 1}`, {
                  // A session blocked on the user still counts as running; the waiting mark says more, so it wins.
                  running: !waiting && store.sessionRunning(entry, session.id),
                  waiting,
                  disabled: !sessionsOpen,
                  onPress: () => {
                    openSession(host, entry.server, session.id)
                    close_()
                  },
                })
              }),
            ])
          : null,
        canMarkReady(store, entry)
          ? ui.row({ key: `${k}-actions` }, [
              ui.button({
                key: `${k}-ready`,
                text: "Mark ready for review",
                variant: "contrast",
                size: "small",
                loading: busy.has(entry.key),
                onPress: () =>
                  void busy.run(host, entry.key, "Could not mark the PR ready", () =>
                    store.rpc(entry.server)("markPrReady", { taskID: t.id }),
                  ),
              }),
            ])
          : null,
      ]),
      step && style
        ? ui.box({ key: `${k}-next`, px: 10, py: 5, fill: style.border }, [
            ui.text(step, { size: 12, weight: "medium", color: "text-on-accent", wrap: true }),
          ])
        : null,
    ]
    return ui.col(
      {
        key: k,
        w: "full",
        radius: 8,
        clip: true,
        fill: style?.fill ?? "surface-1",
        border: style?.border ?? "border-weak",
        borderWidth: 1,
        opacity: online ? (t.paused && !ended ? 0.8 : 1) : 0.55,
      },
      children,
    )
  }

  const columns = (visible: ServerTask[], badges: boolean) =>
    ui.row(
      { key: "columns", grow: 1, minH: 0, w: "full", gap: 12, scrollX: true, align: "stretch" },
      COLUMNS.map((column) => {
        const cards = visible.filter((entry) => column.statuses.includes(entry.task.status))
        const collapsed = !!column.collapsible && !expanded
        const ck = `col-${column.id}`
        return ui.col(
          { key: ck, w: collapsed ? COLLAPSED_WIDTH : COLUMN_WIDTH, h: "full", minH: 0, gap: 8, shrink: false },
          [
            ui.row(
              {
                key: `${ck}-title`,
                role: column.collapsible ? "button" : undefined,
                label: column.collapsible ? (collapsed ? `Show ${column.title}` : `Hide ${column.title}`) : undefined,
                help: column.collapsible ? (collapsed ? "Show" : "Hide") : undefined,
                align: "center",
                gap: 6,
                px: 4,
                py: 2,
                radius: 4,
                hover: column.collapsible ? "surface-hover" : undefined,
                onPress: column.collapsible
                  ? () => {
                      expanded = !expanded
                      local.Fire()
                    }
                  : undefined,
              },
              [
                column.collapsible ? ui.icon(collapsed ? "outline-chevron-right" : "chevron-down", { size: 12, color: "icon-weak" }) : null,
                ui.text(column.title, { size: 12, weight: "semibold", color: "text-weak", noWrap: true }),
                ui.text(String(cards.length), { size: 12, color: "text-weaker", tabular: true }),
              ],
            ),
            collapsed
              ? null
              : ui.col(
                  { key: `${ck}-cards`, grow: 1, minH: 0, gap: 8, scrollY: true, pb: 8 },
                  cards.length
                    ? cards.map((entry) => card(entry, badges ? store.serverName(entry.server) : undefined))
                    : [ui.text("No tasks", { key: `${ck}-empty`, size: 12, color: "text-weaker", px: 4 })],
                ),
          ],
        )
      }),
    )

  const inboxRow = (item: InboxItem<ServerTask>, badges: boolean) => {
    const entry = item.entry
    const t = entry.task
    const k = `inbox-${entry.key}`
    const target = item.target
    const hint =
      target.kind === "session"
        ? `Open the ${sessionLabel(t, target.id)} session`
        : target.kind === "pr"
          ? `Open PR #${t.pr?.number}`
          : "Show on the board"
    const style = ATTENTION_STYLE[item.reason]
    return ui.row(
      {
        key: k,
        w: "full",
        align: "center",
        gap: 8,
        pl: 10,
        pr: 6,
        py: 6,
        radius: 8,
        fill: "surface-1",
        border: style.border,
        borderWidth: 1,
      },
      [
        ui.row(
          {
            key: `${k}-open`,
            role: "button",
            label: hint,
            help: hint,
            grow: 1,
            shrink: true,
            minW: 0,
            align: "center",
            gap: 8,
            radius: 6,
            hover: "surface-hover",
            onPress: () => {
              if (openTarget(host, store, entry.server, target, () => undefined)) close()
              else local.Fire()
            },
          },
          [
            avatar(`${k}-avatar`, projectOf(entry)),
            ui.col({ key: `${k}-text`, grow: 1, shrink: true, minW: 0, gap: 2 }, [
              ui.row({ key: `${k}-line`, align: "center", gap: 6 }, [
                badges ? chip(`${k}-server`, store.serverName(entry.server)) : null,
                ui.text(t.issueID, { size: 13, weight: "semibold", color: "text-strong", noWrap: true }),
                t.pr?.title ? ui.text(t.pr.title, { size: 12, color: "text-weak", truncate: true, shrink: true }) : null,
              ]),
              ui.text(item.step, { size: 12, color: "text-base", truncate: true }),
            ]),
          ],
        ),
        busy.has(entry.key) ? ui.loader({ key: `${k}-busy`, size: 12 }) : null,
        menuButton(entry, `${k}-menu`),
      ],
    )
  }

  const inboxView = (items: InboxItem<ServerTask>[], badges: boolean) => {
    const groups = INBOX_GROUPS.map((group, index) => ({ ...group, items: items.filter((item) => item.group === index) })).filter(
      (group) => group.items.length,
    )
    if (!groups.length) {
      return ui.col({ key: "inbox-empty", grow: 1, center: true }, [
        ui.text("Nothing needs you right now", { size: 13, color: "text-weak" }),
      ])
    }
    return ui.col(
      { key: "inbox", grow: 1, minH: 0, w: "full", maxW: 760, gap: 16, scrollY: true, pb: 8 },
      groups.map((group) =>
        ui.col({ key: `inbox-group-${group.id}`, gap: 6, role: "group", label: group.title }, [
          ui.row({ key: `inbox-group-${group.id}-title`, gap: 6, align: "center", px: 4 }, [
            ui.text(group.title, { size: 12, weight: "semibold", color: "text-weak" }),
            ui.text(String(group.items.length), { size: 12, color: "text-weaker", tabular: true }),
          ]),
          ...group.items.map((item) => inboxRow(item, badges)),
        ]),
      ),
    )
  }

  const viewButton = (id: "board" | "inbox", text: string) =>
    ui.button({
      key: `view-${id}`,
      text,
      size: "small",
      variant: store.view.get() === id ? "neutral" : "ghost",
      pressed: store.view.get() === id,
      onPress: () => store.view.set(id),
    })

  const build = () => {
    const tasks = store.tasks()
    const visible = tasks.filter(matchesFilter)
    const inbox = store.inbox().filter((item) => matchesFilter(item.entry))
    const multiServer = store.servers().length > 1
    // Badges only matter when cards from more than one server are on the board.
    const badges = new Set(tasks.map((entry) => entry.server)).size > 1
    const filtered = projects.find((p) => p.key === projectFilter)
    const view = store.view.get()

    return ui.col({ key: "board", w: "full", h: "full", minH: 0, gap: 12, px: 20, pt: 16, pb: 12 }, [
      ui.row({ key: "header", w: "full", align: "center", gap: 8 }, [
        ui.text("Workflow", { size: 16, weight: "semibold", color: "text-strong" }),
        ui.row({ key: "views", gap: 2, ml: 8, role: "group", label: "View" }, [
          viewButton("board", "Board"),
          viewButton("inbox", inbox.length ? `Inbox (${inbox.length})` : "Inbox"),
        ]),
        ui.spacer({ key: "header-spacer" }),
        ui.select({
          key: "project-filter",
          label: "Project",
          w: 240,
          value: projectFilter,
          options: [
            { value: "all", label: "All projects" },
            ...projectFilterOptions(
              projects,
              tasks.map(projectKeyOf),
              multiServer ? store.serverName : undefined,
            ),
          ],
          onChange: (event) => {
            if (typeof event.value === "string") {
              projectFilter = event.value
              local.Fire()
            }
          },
        }),
        ui.button({
          key: "new-task",
          text: "New task",
          icon: "plus",
          variant: "contrast",
          onPress: () => void newTask(host, store, filtered ? { server: filtered.server, projectID: filtered.id } : undefined),
        }),
        ui.iconButton({ key: "reload", icon: "refresh", label: "Reload", help: "Reload", variant: "ghost", onPress: () => void store.reload() }),
        ui.iconButton({ key: "close", icon: "close", label: "Close", help: "Close", variant: "ghost", onPress: close }),
      ]),
      ...store.loadErrors().map((failure) =>
        ui.box({ key: `error-${failure.server}`, w: "full", px: 10, py: 6, radius: 6, fill: "status-danger-bg" }, [
          ui.text(`The workflow coordinator on ${store.serverName(failure.server)} isn't answering: ${failure.message}`, {
            size: 12,
            color: "status-danger-strong",
            wrap: true,
          }),
        ]),
      ),
      ...store.incompatible().map((server) =>
        ui.box({ key: `incompatible-${server}`, w: "full", px: 10, py: 6, radius: 6, fill: "status-info-bg" }, [
          ui.text(
            `${store.serverName(server)} runs a version of the workflow plugin this board can't read, so its tasks aren't shown. Install the same version on both machines.`,
            { size: 12, color: "text-base", wrap: true },
          ),
        ]),
      ),
      !store.ready()
        ? ui.col({ key: "loading", grow: 1, center: true }, [ui.loader({ size: 24 })])
        : view === "inbox"
          ? ui.col({ key: "inbox-wrap", grow: 1, minH: 0, w: "full", align: "center" }, [inboxView(inbox, badges)])
          : columns(visible, badges),
    ])
  }

  ctx.AddDialog({
    id: "board",
    title: "Workflow board",
    size: "x-large",
    render: (view) => view.Memo("board", `${store.changed.Version()}:${local.Version()}:${view.dark}`, build),
  })

  return { open, close, toggle }
}
