import type { Plugin } from "@opencode/plugin/gui"
import { createEffect, createResource, createSignal, For, on, onCleanup, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { HookKey } from "../schema.js"
import { listProjects } from "./board.js"
import { errorMessage, HOOK_LABELS } from "./labels.js"
import { type Form, fromForm, toForm } from "./settings-form.js"
import { defaultServer } from "./servers.js"
import type { TaskStore } from "./tasks.js"

type Ctx = Parameters<Plugin.Setup>[0]

// The select treats an empty value as no choice and shows a blank, so the default option needs a real value. Model
// values are always `provider/model`, so one without a slash can't collide.
const DEFAULT_MODEL = "default"

// How often the auto-start status is refreshed while Settings is open.
const AUTO_START_REFRESH_MS = 10_000

// The commands `gui.tsx` adds, in the order the Shortcuts section lists them.
const SHORTCUTS = [
  { command: "board", title: "Open board", description: "Opens the Workflow board from anywhere." },
  { command: "next-task", title: "Next task that needs me", description: "Opens the top inbox item." },
  { command: "new-task", title: "New task", description: "Starts a task for an issue." },
] as const

/** The enabled chat models in a project's directory, as `provider/model` options sorted by provider then name. */
async function listModels(ctx: Ctx, serverID: string, directory: string) {
  const server = ctx.servers.get(serverID)
  if (!server) throw new Error(`The server ${serverID} isn't listed`)
  const { data } = await server.client.model.list({ location: { directory }, types: ["chat"] })
  const models = data
    .filter((m) => m.enabled)
    .sort((a, b) => a.providerID.localeCompare(b.providerID) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
  // A provider can list several IDs under one name; name those by their ID so the choices can be told apart.
  const counts = new Map<string, number>()
  for (const m of models) counts.set(`${m.providerID}\n${m.name}`, (counts.get(`${m.providerID}\n${m.name}`) ?? 0) + 1)
  return models.map((m) => {
    const name = counts.get(`${m.providerID}\n${m.name}`)! > 1 ? `${m.name} (${m.id})` : m.name
    return { value: `${m.providerID}/${m.id}`, label: `${name} · ${m.providerID}` }
  })
}

export function SettingsView(props: { ctx: Ctx; store: TaskStore }) {
  const ui = props.ctx.ui
  const store = props.store
  // Each machine's coordinator keeps the settings of the projects on that machine.
  const [chosenServer, setServer] = createSignal<string>()
  const server = () => {
    const available = store.available()
    const chosen = chosenServer()
    if (chosen && available.includes(chosen)) return chosen
    return defaultServer({ candidates: available })
  }
  const [projects] = createResource(server, (id) => listProjects(props.ctx, id).catch(() => []))
  const [projectID, setProjectID] = createSignal<string>()
  // The chat models the server offers in the chosen project, as `provider/model`.
  const [models] = createResource(
    () => {
      const serverID = server()
      const project = projects()?.find((p) => p.id === projectID())
      return serverID && project ? { serverID, directory: project.directory } : undefined
    },
    ({ serverID, directory }) => listModels(props.ctx, serverID, directory).catch(() => []),
  )
  // The project's latest auto-start run. A server without auto-start fails the call; it then shows nothing.
  const [autoStart, { refetch: refetchAutoStart }] = createResource(
    () => {
      const serverID = server()
      const id = projectID()
      return serverID && id ? { serverID, id } : undefined
    },
    ({ serverID, id }) =>
      store
        .rpc(serverID)
        .getAutoStartStatus({ projectID: id })
        .then((r) => r.status)
        .catch(() => undefined),
  )
  const refresh = setInterval(() => void refetchAutoStart(), AUTO_START_REFRESH_MS)
  onCleanup(() => clearInterval(refresh))
  const [form, setForm] = createStore<Form>(toForm({}))
  const [loading, setLoading] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string>()

  // Default to the focused session's project once the server's list arrives.
  createEffect(() => {
    const list = projects()
    if (!list?.length || (projectID() && list.some((p) => p.id === projectID()))) return
    const session = props.ctx.sessions.current()
    const current = session && store.canonical(session.server.id) === server() ? session.project?.id : undefined
    setProjectID(list.find((p) => p.id === current)?.id ?? list[0]!.id)
  })

  createEffect(
    on([server, projectID], async ([serverID, id]) => {
      if (!serverID || !id) return
      setLoading(true)
      setError(undefined)
      try {
        const { settings } = await store.rpc(serverID).getSettings({ projectID: id })
        if (serverID !== server() || id !== projectID()) return
        setForm(reconcile(toForm(settings)))
      } catch (e) {
        setError(errorMessage(e))
      } finally {
        setLoading(false)
      }
    }),
  )

  const save = async () => {
    const serverID = server()
    const id = projectID()
    if (!serverID || !id) return
    setError(undefined)
    setSaving(true)
    try {
      // The server part can't list projects, so the directory travels with the settings for auto-start to run in.
      const directory = projects()?.find((p) => p.id === id)?.directory
      const { settings } = await store.rpc(serverID).saveSettings({
        projectID: id,
        settings: { ...fromForm(form), ...(directory ? { projectDirectory: directory } : {}) },
      })
      setForm(reconcile(toForm(settings)))
      props.ctx.toast.show({ variant: "success", title: "Workflow settings saved" })
      void refetchAutoStart()
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const field = (key: Exclude<keyof Form, "hooks" | "openStartedSessions">, label: string, placeholder = "") => (
    <div class="ocwf-settings-field">
      <ui.TextInput label={label} placeholder={placeholder} value={form[key]} onInput={(v) => setForm(key, v)} />
    </div>
  )
  const textarea = (key: "implementationPrompt" | "feedbackPrompt" | "autoStartCommand", label: string, placeholder: string) => (
    <div class="ocwf-settings-field">
      <textarea
        class="ocwf-textarea"
        aria-label={label}
        placeholder={placeholder}
        value={form[key]}
        onInput={(e) => setForm(key, e.currentTarget.value)}
      />
    </div>
  )
  // A saved model the server no longer lists stays selectable, so opening settings doesn't silently drop it.
  const modelOptions = () => {
    const list = models() ?? []
    const saved = form.model
    const options = [{ value: DEFAULT_MODEL, label: "OpenCode's default" }, ...list]
    return saved && !list.some((m) => m.value === saved) ? [...options, { value: saved, label: `${saved} (unavailable)` }] : options
  }

  return (
    <ui.SettingsLayout
      title="Workflow"
      description="Per-project settings. Leave a field empty to skip that step or use OpenCode's default."
      actions={
        <ui.Button variant="contrast" busy={saving()} disabled={loading() || !projectID()} onClick={() => void save()}>
          Save
        </ui.Button>
      }
    >
      <ui.SettingsSection
        title="Project"
        footer={<Show when={error()}>{(message) => <p class="ocwf-settings-error">{message()}</p>}</Show>}
      >
        <Show when={store.available().length > 1}>
          <ui.SettingsRow id="workflow-server" title="Server" description="The machine whose projects these settings are for.">
            <ui.Select
              label="Server"
              value={server()}
              onChange={(id) => {
                setProjectID(undefined)
                setServer(id)
              }}
              options={store.available().map((id) => ({ value: id, label: store.serverName(id) }))}
            />
          </ui.SettingsRow>
        </Show>
        <ui.SettingsRow id="workflow-project" title="Project" description="The project these settings apply to.">
          <ui.Select
            label="Project"
            value={projectID()}
            onChange={setProjectID}
            placeholder="Choose a project"
            options={(projects() ?? []).map((p) => ({ value: p.id, label: p.name }))}
          />
        </ui.SettingsRow>
      </ui.SettingsSection>

      <Show when={!loading()} fallback={<ui.Loader />}>
        <ui.SettingsSection title="Sessions">
          <ui.SettingsRow
            id="workflow-implementation-prompt"
            title="Implementation prompt"
            description="Sent to the new session. Variables: {{issueId}}, {{branch}}."
          >
            {textarea("implementationPrompt", "Implementation prompt", "Implement {{issueId}}…")}
          </ui.SettingsRow>
          <ui.SettingsRow
            id="workflow-feedback-prompt"
            title="Feedback prompt"
            description="Sent to each feedback session. Variables: {{issueId}}, {{prNumber}}, {{prUrl}}, {{branch}}, {{feedback}}."
          >
            {textarea("feedbackPrompt", "Feedback prompt", "Address the feedback on PR #{{prNumber}}:\n{{feedback}}")}
          </ui.SettingsRow>
          <ui.SettingsRow id="workflow-agent" title="Agent" description="The agent for new sessions.">
            {field("agent", "Agent", "build")}
          </ui.SettingsRow>
          <ui.SettingsRow id="workflow-model" title="Model" description="The model for new sessions.">
            <div class="ocwf-settings-field">
              <ui.Select
                label="Model"
                value={form.model || DEFAULT_MODEL}
                onChange={(v) => setForm("model", v === DEFAULT_MODEL ? "" : v)}
                options={modelOptions()}
              />
            </div>
          </ui.SettingsRow>
          <ui.SettingsRow
            id="workflow-open-started-sessions"
            title="Open started sessions"
            description="Open each implementation or feedback session the plugin starts as a background tab."
          >
            <ui.Switch
              label="Open started sessions"
              hideLabel
              checked={form.openStartedSessions}
              onChange={(checked) => setForm("openStartedSessions", checked)}
            />
          </ui.SettingsRow>
        </ui.SettingsSection>

        <ui.SettingsSection title="Worktree">
          <ui.SettingsRow id="workflow-branch" title="Branch name" description="Created after the worktree. Variable: {{issueId}}.">
            {field("branchTemplate", "Branch name", "ms/{{issueId}}")}
          </ui.SettingsRow>
          <ui.SettingsRow id="workflow-base" title="Base ref" description="Where the worktree starts. No fetch is done.">
            {field("baseRef", "Base ref", "origin/main")}
          </ui.SettingsRow>
          <ui.SettingsRow id="workflow-pattern" title="Issue ID pattern" description="A regular expression issue IDs must match.">
            {field("issueIdPattern", "Issue ID pattern", "^[A-Za-z0-9._-]+$")}
          </ui.SettingsRow>
        </ui.SettingsSection>

        <ui.SettingsSection title="Polling">
          <ui.SettingsRow id="workflow-poll" title="Poll interval" description="Seconds between GitHub checks.">
            {field("pollIntervalSeconds", "Poll interval", "60")}
          </ui.SettingsRow>
          <ui.SettingsRow id="workflow-ci-poll" title="CI poll interval" description="Seconds between checks while CI runs.">
            {field("ciPollIntervalSeconds", "CI poll interval", "20")}
          </ui.SettingsRow>
        </ui.SettingsSection>

        <ui.SettingsSection
          title="Auto-start"
          footer={
            <Show when={form.autoStartCommand.trim() ? autoStart() : undefined}>
              {(status) => (
                <div class="ocwf-autostart-status">
                  <Show
                    when={status().error}
                    fallback={<p class="ocwf-muted">Last run {new Date(status().at).toLocaleTimeString()}: OK</p>}
                  >
                    {(error) => (
                      <details class="ocwf-error">
                        <summary>
                          {new Date(status().at).toLocaleTimeString()}: {error().message}
                        </summary>
                        <Show when={error().output}>{(output) => <pre>{output()}</pre>}</Show>
                      </details>
                    )}
                  </Show>
                  <Show when={status().invalidIDs.length}>
                    <p class="ocwf-warning">
                      Skipped IDs that don't match the issue ID pattern: {status().invalidIDs.join(", ")}
                    </p>
                  </Show>
                </div>
              )}
            </Show>
          }
        >
          <ui.SettingsRow
            id="workflow-auto-start"
            title="Auto-start command"
            description="Prints the IDs of issues to start tasks for, one per line. Runs in the project folder on every poll. Each issue starts once: an issue that has had a task in this project, even an ended one, is skipped."
          >
            {textarea("autoStartCommand", "Auto-start command", "gh issue list --label agent-ready --json number --jq '.[].number'")}
          </ui.SettingsRow>
        </ui.SettingsSection>

        <ui.SettingsSection title="Hooks">
          <ui.SettingsRow
            id="workflow-timeout"
            title="Script timeout"
            description="Seconds before a hook is stopped. Hooks get ISSUE_ID, PR_NUMBER, PR_URL, BRANCH, TASK_STATUS, TASK_HOOK, WORKTREE_DIR and PROJECT_DIR."
          >
            {field("scriptTimeoutSeconds", "Script timeout", "600")}
          </ui.SettingsRow>
          <For each={HookKey.options}>
            {(key) => (
              <ui.SettingsRow id={`workflow-hook-${key}`} title={`On ${HOOK_LABELS[key]}`}>
                <div class="ocwf-settings-field">
                  <ui.TextInput
                    label={`On ${HOOK_LABELS[key]}`}
                    placeholder={key === "awaiting_review" ? 'gh pr edit "$PR_NUMBER" --add-label ready' : ""}
                    value={form.hooks[key] ?? ""}
                    onInput={(v) => setForm("hooks", key, v)}
                  />
                </div>
              </ui.SettingsRow>
            )}
          </For>
        </ui.SettingsSection>
      </Show>

      <ui.SettingsSection
        title="Shortcuts"
        footer={<p class="ocwf-muted">These apply in every project. Change them in Settings &gt; Shortcuts.</p>}
      >
        <For each={SHORTCUTS}>
          {(shortcut, i) => {
            // The effective binding, so a chord the user changed shows as they set it.
            const keys = () => props.ctx.keybinds.keybind(`${props.ctx.id}.${shortcut.command}`)
            return (
              <ui.SettingsRow
                id={i() === 0 ? "workflow-shortcuts" : undefined}
                title={shortcut.title}
                description={shortcut.description}
              >
                <Show when={keys().length} fallback={<span class="ocwf-muted">Not set</span>}>
                  <ui.Keybind keys={keys()} />
                </Show>
              </ui.SettingsRow>
            )
          }}
        </For>
      </ui.SettingsSection>
    </ui.SettingsLayout>
  )
}
