import { HOOK_KEYS, type HookKey } from "../constants.js"
import { errorMessage, HOOK_LABELS } from "../gui/labels.js"
import { defaultServer } from "../gui/servers.js"
import { type Form, fromForm, toForm } from "../gui/settings-form.js"
import type { AutoStartStatus } from "../schema.js"
import { listProjects, type ProjectOption, type Services } from "./actions.js"
import type { TaskStore } from "./store.js"

const ui = require("@opencode/ui")

// The select treats an empty value as no choice and shows a blank, so the default option needs a real value. Model
// values are always `provider/model`, so one without a slash can't collide.
const DEFAULT_MODEL = "default"

// How often the auto-start status is refreshed while Settings shows the page.
const AUTO_START_REFRESH_SECONDS = 10

// The commands `index.ts` adds, in the order the Shortcuts section lists them.
const SHORTCUTS = [
  { command: "board", title: "Open board", description: "Opens the Workflow board from anywhere." },
  { command: "next-task", title: "Next task that needs me", description: "Opens the top inbox item." },
  { command: "new-task", title: "New task", description: "Starts a task for an issue." },
] as const

type TextKey = Exclude<keyof Form, "hooks" | "openStartedSessions" | "model">

/** Settings search entries: each row's id, found without drawing the page. */
export const SETTINGS_ENTRIES: SettingEntry[] = [
  { id: "workflow-server", title: "Server", keywords: "workflow machine remote" },
  { id: "workflow-implementation-prompt", title: "Implementation prompt", keywords: "workflow prompt" },
  { id: "workflow-feedback-prompt", title: "Feedback prompt", keywords: "workflow prompt review" },
  { id: "workflow-branch", title: "Branch name", keywords: "workflow worktree" },
  { id: "workflow-auto-start", title: "Auto-start command", keywords: "workflow issues automatic" },
  { id: "workflow-hook-awaiting_review", title: "On Awaiting review hook", keywords: "workflow label script" },
  { id: "workflow-shortcuts", title: "Shortcuts", keywords: "workflow keyboard keybind hotkey" },
]

/** The enabled chat models in a project's directory, as `provider/model` options sorted by provider then name. */
async function listModels(host: Services, server: string, directory: string) {
  const res = await host.Server.RequestAsync("GET", "/api/model?types=chat", undefined, { server, directory })
  if (!res.ok) throw new Error(res.error || `HTTP ${res.status}`)
  const data = (res.json?.data ?? []) as { id: string; providerID: string; name: string; enabled?: boolean }[]
  const models = data
    .filter((m) => m.enabled !== false)
    .sort((a, b) => a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  // A provider can list several IDs under one name; name those by their ID so the choices can be told apart.
  const counts = new Map<string, number>()
  for (const m of models) counts.set(`${m.providerID}\n${m.name}`, (counts.get(`${m.providerID}\n${m.name}`) ?? 0) + 1)
  return models.map((m) => {
    const name = counts.get(`${m.providerID}\n${m.name}`)! > 1 ? `${m.name} (${m.id})` : m.name
    return { value: `${m.providerID}/${m.id}`, label: `${name} · ${m.providerID}` }
  })
}

const timeOf = (at: number) => new Date(at).toLocaleTimeString()

/**
 * The Workflow settings page: per-project settings, kept by the coordinator on the machine the project is on. Text
 * fields are host editors, made once at setup so they survive a hot reload; the rest is plain state.
 */
export function addSettingsPage(ctx: WindowContext, host: Services, store: TaskStore) {
  const local = ctx.CreateSignal<[]>()

  const editors = {
    implementationPrompt: ctx.CreateEditor(),
    feedbackPrompt: ctx.CreateEditor(),
    branchTemplate: ctx.CreateEditor(),
    baseRef: ctx.CreateEditor(),
    agent: ctx.CreateEditor(),
    pollIntervalSeconds: ctx.CreateEditor(),
    ciPollIntervalSeconds: ctx.CreateEditor(),
    issueIdPattern: ctx.CreateEditor(),
    scriptTimeoutSeconds: ctx.CreateEditor(),
    autoStartCommand: ctx.CreateEditor(),
  } satisfies Record<TextKey, Editor>
  const hookEditors = Object.fromEntries(HOOK_KEYS.map((key) => [key, ctx.CreateEditor()])) as Record<HookKey, Editor>
  // Only the auto-start status depends on what is typed (it shows while a command is set).
  editors.autoStartCommand.Changed.Connect(() => local.Fire())

  let model = ""
  let openStartedSessions = false

  const setForm = (form: Form) => {
    for (const key of Object.keys(editors) as TextKey[]) editors[key].SetText(form[key])
    for (const key of HOOK_KEYS) hookEditors[key].SetText(form.hooks[key] ?? "")
    model = form.model
    openStartedSessions = form.openStartedSessions
  }
  const getForm = (): Form => ({
    ...(Object.fromEntries((Object.keys(editors) as TextKey[]).map((key) => [key, editors[key].Text()])) as Record<TextKey, string>),
    model,
    openStartedSessions,
    hooks: Object.fromEntries(HOOK_KEYS.map((key) => [key, hookEditors[key].Text()])),
  })

  // Each machine's coordinator keeps the settings of the projects on that machine.
  let chosenServer: string | undefined
  let projectID: string | undefined
  let projects: ProjectOption[] = []
  let projectsFor: string | undefined
  let models: { value: string; label: string }[] = []
  let modelsFor: string | undefined
  let autoStart: AutoStartStatus | undefined
  let autoStartFor: string | undefined
  let autoStartAt = 0
  let formFor: string | undefined
  let loading = false
  let saving = false
  let error: string | undefined
  // When the page last drew, so the auto-start refresh stops once Settings closes.
  let lastRender = 0

  const server = () => {
    const available = store.available()
    if (chosenServer && available.includes(chosenServer)) return chosenServer
    return defaultServer({ candidates: available })
  }
  const project = () => projects.find((p) => p.id === projectID)

  const loadProjects = (serverID: string) => {
    projectsFor = serverID
    projects = []
    task.spawn(async () => {
      const list = await listProjects(host, serverID).catch(() => [])
      if (projectsFor !== serverID) return
      projects = list
      // Default to the focused session's project once the server's list arrives.
      if (!projectID || !list.some((p) => p.id === projectID)) {
        const session = host.Sessions.Routed()
        const current = session && store.canonical(session.serverId) === serverID ? session.projectId : undefined
        projectID = list.find((p) => p.id === current)?.id ?? list[0]?.id
      }
      sync()
      local.Fire()
    })
  }

  const loadForm = (serverID: string, id: string) => {
    const key = `${serverID}\n${id}`
    formFor = key
    loading = true
    error = undefined
    task.spawn(async () => {
      try {
        const { settings } = await store.rpc(serverID)("getSettings", { projectID: id })
        if (formFor === key) setForm(toForm(settings))
      } catch (e) {
        if (formFor === key) error = errorMessage(e)
      } finally {
        if (formFor === key) loading = false
        local.Fire()
      }
    })
  }

  const loadModels = (serverID: string, directory: string) => {
    const key = `${serverID}\n${directory}`
    modelsFor = key
    models = []
    task.spawn(async () => {
      const list = await listModels(host, serverID, directory).catch(() => [])
      if (modelsFor !== key) return
      models = list
      local.Fire()
    })
  }

  // The project's latest auto-start run. A server without auto-start fails the call; it then shows nothing.
  const loadAutoStart = (serverID: string, id: string) => {
    const key = `${serverID}\n${id}`
    if (autoStartFor !== key) autoStart = undefined
    autoStartFor = key
    autoStartAt = Date.now()
    task.spawn(async () => {
      const status = await store
        .rpc(serverID)("getAutoStartStatus", { projectID: id })
        .then((r) => r.status)
        .catch(() => undefined)
      if (autoStartFor !== key) return
      autoStart = status
      local.Fire()
    })
  }

  /** Starts the reads the page needs for the chosen server and project. Runs after a render, not in it. */
  const sync = () => {
    const serverID = server()
    if (!serverID) return
    if (projectsFor !== serverID) loadProjects(serverID)
    const p = project()
    if (!p) return
    if (formFor !== `${serverID}\n${p.id}`) loadForm(serverID, p.id)
    if (modelsFor !== `${serverID}\n${p.directory}`) loadModels(serverID, p.directory)
    if (autoStartFor !== `${serverID}\n${p.id}` || Date.now() - autoStartAt > AUTO_START_REFRESH_SECONDS * 1000) {
      loadAutoStart(serverID, p.id)
    }
  }

  setInterval(() => {
    if (Date.now() - lastRender < (AUTO_START_REFRESH_SECONDS + 5) * 1000) sync()
  }, AUTO_START_REFRESH_SECONDS * 1000)

  const save = async () => {
    const serverID = server()
    const p = project()
    if (!serverID || !p) return
    error = undefined
    saving = true
    local.Fire()
    try {
      // The server part can't list projects, so the directory travels with the settings for auto-start to run in.
      const { settings } = await store.rpc(serverID)("saveSettings", {
        projectID: p.id,
        settings: { ...fromForm(getForm()), projectDirectory: p.directory },
      })
      setForm(toForm(settings))
      host.Toast.Show({ variant: "success", title: "Workflow settings saved" })
      loadAutoStart(serverID, p.id)
    } catch (e) {
      error = errorMessage(e)
    } finally {
      saving = false
      local.Fire()
    }
  }

  const field = (id: string, title: string, description: string, key: TextKey, placeholder = "", multiline = false) =>
    ui.settingsRow(
      { key: id, id, title, description },
      ui.field({
        key: `${id}-field`,
        editor: editors[key],
        label: title,
        placeholder,
        multiline,
        mono: multiline,
        w: multiline ? 420 : 260,
        minH: multiline ? 96 : undefined,
        disabled: loading,
      }),
    )

  const muted = (key: string, text: string) => ui.text(text, { key, size: 12, color: "text-weak", wrap: true })

  const autoStartFooter = () => {
    const status = editors.autoStartCommand.Text().trim() ? autoStart : undefined
    if (!status) return null
    return ui.col({ key: "auto-start-status", gap: 4, px: 4 }, [
      status.error
        ? ui.col({ key: "auto-start-error", gap: 4 }, [
            ui.text(`${timeOf(status.at)}: ${status.error.message}`, { size: 12, color: "status-danger", wrap: true }),
            status.error.output
              ? ui.box({ key: "auto-start-output", pad: 6, radius: 4, fill: "surface-2", maxH: 160, scrollY: true }, [
                  ui.text(status.error.output, { size: 11, mono: true, wrap: true, selectable: true }),
                ])
              : null,
          ])
        : muted("auto-start-ok", `Last run ${timeOf(status.at)}: OK`),
      status.invalidIDs.length
        ? ui.text(`Skipped IDs that don't match the issue ID pattern: ${status.invalidIDs.join(", ")}`, {
            key: "auto-start-invalid",
            size: 12,
            color: "status-warning",
            wrap: true,
          })
        : null,
    ])
  }

  const build = () => {
    const available = store.available()
    const serverID = server()
    // A saved model the server no longer lists stays selectable, so opening settings doesn't silently drop it.
    const modelOptions = [{ value: DEFAULT_MODEL, label: "OpenCode's default" }, ...models]
    if (model && !models.some((m) => m.value === model)) modelOptions.push({ value: model, label: `${model} (unavailable)` })

    if (!serverID) {
      return ui.col({ key: "workflow-settings", gap: 16 }, [
        muted("no-server", "No connected server runs the workflow plugin."),
      ])
    }

    const sections: (UiNode | null)[] = [
      ui.settingsList({ key: "section-project", title: "Project" }, [
        available.length > 1
          ? ui.settingsRow(
              { key: "workflow-server", id: "workflow-server", title: "Server", description: "The machine whose projects these settings are for." },
              ui.select({
                key: "workflow-server-select",
                label: "Server",
                w: 260,
                value: serverID,
                options: available.map((id) => ({ value: id, label: store.serverName(id) })),
                onChange: (event) => {
                  if (typeof event.value !== "string" || event.value === serverID) return
                  projectID = undefined
                  chosenServer = event.value
                  sync()
                  local.Fire()
                },
              }),
            )
          : null,
        ui.settingsRow(
          { key: "workflow-project", id: "workflow-project", title: "Project", description: "The project these settings apply to." },
          ui.select({
            key: "workflow-project-select",
            label: "Project",
            w: 260,
            value: projectID,
            placeholder: "Choose a project",
            options: projects.map((p) => ({ value: p.id, label: p.name })),
            onChange: (event) => {
              if (typeof event.value !== "string" || event.value === projectID) return
              projectID = event.value
              sync()
              local.Fire()
            },
          }),
        ),
      ]),
      error
        ? ui.box({ key: "settings-error", px: 10, py: 6, radius: 6, fill: "status-danger-bg" }, [
            ui.text(error, { size: 12, color: "status-danger-strong", wrap: true }),
          ])
        : null,
    ]

    if (!project()) return ui.col({ key: "workflow-settings", gap: 16 }, sections)
    if (loading) {
      sections.push(ui.row({ key: "settings-loading", center: true, py: 16 }, [ui.loader({ size: 20 })]))
    } else {
      sections.push(
        ui.settingsList({ key: "section-sessions", title: "Sessions" }, [
          field(
            "workflow-implementation-prompt",
            "Implementation prompt",
            "Sent to the new session. Variables: {{issueId}}, {{branch}}.",
            "implementationPrompt",
            "Implement {{issueId}}…",
            true,
          ),
          field(
            "workflow-feedback-prompt",
            "Feedback prompt",
            "Sent to each feedback session. Variables: {{issueId}}, {{prNumber}}, {{prUrl}}, {{branch}}, {{feedback}}.",
            "feedbackPrompt",
            "Address the feedback on PR #{{prNumber}}:\n{{feedback}}",
            true,
          ),
          field("workflow-agent", "Agent", "The agent for new sessions.", "agent", "build"),
          ui.settingsRow(
            { key: "workflow-model", id: "workflow-model", title: "Model", description: "The model for new sessions." },
            ui.select({
              key: "workflow-model-select",
              label: "Model",
              w: 260,
              value: model || DEFAULT_MODEL,
              options: modelOptions,
              onChange: (event) => {
                if (typeof event.value !== "string") return
                model = event.value === DEFAULT_MODEL ? "" : event.value
                local.Fire()
              },
            }),
          ),
          ui.settingsRow(
            {
              key: "workflow-open-started-sessions",
              id: "workflow-open-started-sessions",
              title: "Open started sessions",
              description: "Open each implementation or feedback session the plugin starts as a background tab.",
            },
            ui.switch({
              key: "workflow-open-started-sessions-switch",
              label: "Open started sessions",
              checked: openStartedSessions,
              onChange: (event) => {
                openStartedSessions = event.checked === true
                local.Fire()
              },
            }),
          ),
        ]),
        ui.settingsList({ key: "section-worktree", title: "Worktree" }, [
          field("workflow-branch", "Branch name", "Created after the worktree. Variable: {{issueId}}.", "branchTemplate", "ms/{{issueId}}"),
          field("workflow-base", "Base ref", "Where the worktree starts. No fetch is done.", "baseRef", "origin/main"),
          field("workflow-pattern", "Issue ID pattern", "A regular expression issue IDs must match.", "issueIdPattern", "^[A-Za-z0-9._-]+$"),
        ]),
        ui.settingsList({ key: "section-polling", title: "Polling" }, [
          field("workflow-poll", "Poll interval", "Seconds between GitHub checks.", "pollIntervalSeconds", "60"),
          field("workflow-ci-poll", "CI poll interval", "Seconds between checks while CI runs.", "ciPollIntervalSeconds", "20"),
        ]),
        ui.col({ key: "section-auto-start-wrap", gap: 8 }, [
          ui.settingsList({ key: "section-auto-start", title: "Auto-start" }, [
            field(
              "workflow-auto-start",
              "Auto-start command",
              "Prints the IDs of issues to start tasks for, one per line. Runs in the project folder on every poll. Each issue starts once: an issue that has had a task in this project, even an ended one, is skipped.",
              "autoStartCommand",
              "gh issue list --label agent-ready --json number --jq '.[].number'",
              true,
            ),
          ]),
          autoStartFooter(),
        ]),
        ui.settingsList({ key: "section-hooks", title: "Hooks" }, [
          field(
            "workflow-timeout",
            "Script timeout",
            "Seconds before a hook is stopped. Hooks get ISSUE_ID, PR_NUMBER, PR_URL, BRANCH, TASK_STATUS, TASK_HOOK, WORKTREE_DIR and PROJECT_DIR.",
            "scriptTimeoutSeconds",
            "600",
          ),
          ...HOOK_KEYS.map((key) =>
            ui.settingsRow(
              { key: `workflow-hook-${key}`, id: `workflow-hook-${key}`, title: `On ${HOOK_LABELS[key]}` },
              ui.field({
                key: `workflow-hook-${key}-field`,
                editor: hookEditors[key],
                label: `On ${HOOK_LABELS[key]}`,
                placeholder: key === "awaiting_review" ? 'gh pr edit "$PR_NUMBER" --add-label ready' : "",
                mono: true,
                w: 320,
              }),
            ),
          ),
        ]),
      )
    }

    sections.push(
      ui.col({ key: "section-shortcuts-wrap", gap: 8 }, [
        ui.settingsList(
          { key: "section-shortcuts", title: "Shortcuts" },
          SHORTCUTS.map((shortcut, i) => {
            // The effective binding, so a chord the user changed shows as they set it.
            const command = `${ctx.id}.${shortcut.command}`
            const keys = host.Commands.Keybind(command)
            return ui.settingsRow(
              {
                key: `workflow-shortcut-${shortcut.command}`,
                id: i === 0 ? "workflow-shortcuts" : `workflow-shortcut-${shortcut.command}`,
                title: shortcut.title,
                description: shortcut.description,
              },
              keys ? ui.keybind({ key: `workflow-shortcut-${shortcut.command}-keys`, command }) : muted(`workflow-shortcut-${shortcut.command}-none`, "Not set"),
            )
          }),
        ),
        muted("shortcuts-note", "These apply in every project. Change them in Settings › Shortcuts."),
      ]),
    )
    return ui.col({ key: "workflow-settings", gap: 16 }, sections)
  }

  ctx.AddSettingsPage({
    id: "workflow",
    title: "Workflow",
    description: "Per-project settings. Leave a field empty to skip that step or use OpenCode's default.",
    icon: "workflow",
    entries: SETTINGS_ENTRIES,
    render: (view) => {
      lastRender = Date.now()
      task.defer(sync)
      return view.Memo(
        "workflow-settings",
        `${local.Version()}:${store.changed.Version()}:${view.dark}`,
        build,
      )
    },
    renderActions: () =>
      ui.button({
        key: "workflow-save",
        text: "Save",
        variant: "contrast",
        loading: saving,
        disabled: loading || !project(),
        onPress: () => void save(),
      }),
  })
}
