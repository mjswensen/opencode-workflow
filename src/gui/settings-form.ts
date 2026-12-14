import type { HookKey, Settings } from "../schema.js"

/** The editable form of Settings: text fields, where empty means "skip"/"default", and switches. */
export type Form = {
  implementationPrompt: string
  feedbackPrompt: string
  branchTemplate: string
  baseRef: string
  agent: string
  model: string
  pollIntervalSeconds: string
  ciPollIntervalSeconds: string
  issueIdPattern: string
  scriptTimeoutSeconds: string
  autoStartCommand: string
  openStartedSessions: boolean
  hooks: Partial<Record<HookKey, string>>
}

export const toForm = (s: Settings): Form => ({
  implementationPrompt: s.implementationPrompt ?? "",
  feedbackPrompt: s.feedbackPrompt ?? "",
  branchTemplate: s.branchTemplate ?? "",
  baseRef: s.baseRef ?? "",
  agent: s.agent ?? "",
  model: s.model ? `${s.model.providerID}/${s.model.id}` : "",
  pollIntervalSeconds: s.pollIntervalSeconds?.toString() ?? "",
  ciPollIntervalSeconds: s.ciPollIntervalSeconds?.toString() ?? "",
  issueIdPattern: s.issueIdPattern ?? "",
  scriptTimeoutSeconds: s.scriptTimeoutSeconds?.toString() ?? "",
  autoStartCommand: s.autoStartCommand ?? "",
  openStartedSessions: s.openStartedSessions ?? false,
  hooks: { ...s.hooks },
})

export function fromForm(form: Form): Settings {
  const text = (value: string) => value.trim() || undefined
  const number = (label: string, value: string) => {
    if (!value.trim()) return undefined
    const n = Number(value)
    if (!Number.isInteger(n) || n <= 0) throw new Error(`${label} must be a whole number of seconds`)
    return n
  }
  let model: Settings["model"]
  if (form.model.trim()) {
    const [providerID, ...rest] = form.model.trim().split("/")
    if (!providerID || !rest.length) throw new Error('Model must look like "provider/model"')
    model = { providerID, id: rest.join("/") }
  }
  const hooks = Object.fromEntries(
    Object.entries(form.hooks).filter((entry): entry is [string, string] => !!entry[1]?.trim()),
  ) as Settings["hooks"]
  return {
    implementationPrompt: text(form.implementationPrompt),
    feedbackPrompt: text(form.feedbackPrompt),
    branchTemplate: text(form.branchTemplate),
    baseRef: text(form.baseRef),
    agent: text(form.agent),
    model,
    pollIntervalSeconds: number("Poll interval", form.pollIntervalSeconds),
    ciPollIntervalSeconds: number("CI poll interval", form.ciPollIntervalSeconds),
    issueIdPattern: text(form.issueIdPattern),
    scriptTimeoutSeconds: number("Script timeout", form.scriptTimeoutSeconds),
    autoStartCommand: text(form.autoStartCommand),
    // Off is the default, so it's stored as unset like an empty field.
    openStartedSessions: form.openStartedSessions || undefined,
    hooks: hooks && Object.keys(hooks).length ? hooks : undefined,
  }
}
