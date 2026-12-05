import type { Plugin } from "@opencode/plugin/gui"
import { createEffect, createResource, createSignal, For, on, Show } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { HookKey } from "../schema.js"
import { listProjects } from "./board.js"
import { errorMessage, HOOK_LABELS } from "./labels.js"
import { type Form, fromForm, toForm } from "./settings-form.js"
import type { TaskStore } from "./tasks.js"

type Ctx = Parameters<Plugin.Setup>[0]

export function SettingsView(props: { ctx: Ctx; store: TaskStore }) {
  const ui = props.ctx.ui
  const [projects] = createResource(() => listProjects(props.ctx).catch(() => []))
  const [projectID, setProjectID] = createSignal<string>()
  const [form, setForm] = createStore<Form>(toForm({}))
  const [loading, setLoading] = createSignal(false)
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal<string>()

  // Default to the focused session's project once the list arrives.
  createEffect(() => {
    const list = projects()
    if (!list?.length || projectID()) return
    const current = props.ctx.sessions.current()?.project?.id
    setProjectID(list.find((p) => p.id === current)?.id ?? list[0]!.id)
  })

  createEffect(
    on(projectID, async (id) => {
      if (!id) return
      setLoading(true)
      setError(undefined)
      try {
        const { settings } = await props.store.rpc().getSettings({ projectID: id })
        setForm(reconcile(toForm(settings)))
      } catch (e) {
        setError(errorMessage(e))
      } finally {
        setLoading(false)
      }
    }),
  )

  const save = async () => {
    const id = projectID()
    if (!id) return
    setError(undefined)
    setSaving(true)
    try {
      const { settings } = await props.store.rpc().saveSettings({ projectID: id, settings: fromForm(form) })
      setForm(reconcile(toForm(settings)))
      props.ctx.toast.show({ variant: "success", title: "Workflow settings saved" })
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setSaving(false)
    }
  }

  const field = (key: Exclude<keyof Form, "hooks">, label: string, placeholder = "") => (
    <div class="ocwf-settings-field">
      <ui.TextInput label={label} placeholder={placeholder} value={form[key]} onInput={(v) => setForm(key, v)} />
    </div>
  )
  const textarea = (key: "implementationPrompt" | "feedbackPrompt", label: string, placeholder: string) => (
    <textarea
      class="ocwf-textarea"
      aria-label={label}
      placeholder={placeholder}
      value={form[key]}
      onInput={(e) => setForm(key, e.currentTarget.value)}
    />
  )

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
          <ui.SettingsRow
            id="workflow-model"
            title="Model"
            description="provider/model for new sessions, as listed by `opencode models`. Empty uses your default."
          >
            {field("model", "Model", "provider/model")}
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
    </ui.SettingsLayout>
  )
}
