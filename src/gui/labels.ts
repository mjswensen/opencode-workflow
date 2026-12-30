import { isFeedbackStalled } from "../feedback.js"
import type { HookKey, Status, SubStatus, Task } from "../schema.js"

export const STATUS_LABELS: Record<Status, string> = {
  initializing: "Initializing",
  implementing: "Implementing",
  draft: "Draft",
  refining: "Refining",
  ready_to_merge: "Ready to merge",
  complete: "Complete",
  closed: "Closed",
  failed: "Failed",
  abandoned: "Abandoned",
}

export const SUB_STATUS_LABELS: Record<SubStatus, string> = {
  awaiting_ci: "Awaiting CI",
  responding_to_feedback: "Responding to feedback",
  awaiting_review: "Awaiting review",
}

export const HOOK_LABELS: Record<HookKey, string> = { ...STATUS_LABELS, ...SUB_STATUS_LABELS }

export const statusLabel = (task: Pick<Task, "status" | "subStatus">) =>
  task.subStatus ? `${STATUS_LABELS[task.status]} › ${SUB_STATUS_LABELS[task.subStatus]}` : STATUS_LABELS[task.status]

/**
 * Why a task is waiting on the user, if it is. Colors the card, and every reason except `asking` raises a system
 * notification. `asking` (one of the task's sessions has an open question or permission prompt) wins over the status.
 */
export type Attention = "asking" | "failed" | "review_draft" | "feedback" | "feedback_stalled" | "merge"

/**
 * `feedback_stalled`: the current feedback session went idle without pushing a new commit. A paused task is on hold,
 * so it needs nothing, not even an answer to a question (its session button still shows the question).
 */
export const attentionOf = (
  task: Pick<Task, "status" | "subStatus"> & Partial<Pick<Task, "pr" | "sessions" | "stalledFeedback" | "paused">>,
  asking = false,
): Attention | undefined => {
  if (task.paused) return undefined
  if (asking) return "asking"
  if (task.status === "failed") return "failed"
  if (task.status === "draft") return "review_draft"
  if (task.status === "ready_to_merge") return "merge"
  if (isFeedbackStalled(task)) return "feedback_stalled"
  if (task.status === "refining" && task.subStatus === "responding_to_feedback") return "feedback"
  return undefined
}

/** The next step that unblocks a task, when no particular session is known. Prefer `nextStep`. */
export const ATTENTION_LABELS: Record<Attention, string> = {
  asking: "Answer the agent's question or permission request",
  failed: "Fix the problem, then retry",
  review_draft: "Review the draft PR and mark it ready",
  feedback: "Check that the feedback session fixes what the PR needs",
  feedback_stalled: "Feedback session finished: check its reply",
  merge: "Merge the PR",
}

/** Which of a task's sessions has an open question or permission prompt, and since when this window saw it. */
export interface Asking {
  sessionID: string
  kind: "question" | "permission"
  since: number
}

/** A session's name on the card's buttons: "Implement", or "Feedback N" by its place in the task's sessions. */
export const sessionLabel = (task: Pick<Task, "sessions">, sessionID: string) => {
  const index = task.sessions.findIndex((s) => s.id === sessionID)
  const session = task.sessions[index]
  if (!session) return "agent"
  return session.kind === "implement" ? "Implement" : `Feedback ${index}`
}

/** The next step, as the card's footer and the inbox show it: one wording for both. */
export function nextStep(reason: Attention, task: Pick<Task, "sessions">, asking?: Pick<Asking, "sessionID" | "kind">) {
  if (reason === "asking" && asking) {
    const label = sessionLabel(task, asking.sessionID)
    return asking.kind === "permission"
      ? `Approve or deny the permission request in the ${label} session`
      : `Answer the question in the ${label} session`
  }
  return ATTENTION_LABELS[reason]
}

/** Board columns, left to right. The last one collects every task that is finished or needs restarting. */
export const COLUMNS: { id: string; title: string; statuses: Status[]; collapsible?: boolean }[] = [
  { id: "initializing", title: "Initializing", statuses: ["initializing"] },
  { id: "implementing", title: "Implementing", statuses: ["implementing"] },
  { id: "draft", title: "Draft", statuses: ["draft"] },
  { id: "refining", title: "Refining", statuses: ["refining"] },
  { id: "ready_to_merge", title: "Ready to merge", statuses: ["ready_to_merge"] },
  { id: "ended", title: "Done & failed", statuses: ["complete", "closed", "failed", "abandoned"], collapsible: true },
]

/**
 * The project filter's choices: projects with tasks on the board first, then the rest, each group by name. A project
 * with tasks shows how many (every column counts, whatever the filter). `Ui.Select` labels are plain text, so the
 * count is appended to the name. An archived project is offered only while it has tasks.
 */
export function projectFilterOptions(
  projects: readonly { key: string; name: string; server: string; archived?: boolean }[],
  taskProjectKeys: readonly string[],
  serverName?: (server: string) => string,
): { value: string; label: string }[] {
  const counts = new Map<string, number>()
  for (const key of taskProjectKeys) counts.set(key, (counts.get(key) ?? 0) + 1)
  const name = (p: { name: string; server: string }) => (serverName ? `${p.name} · ${serverName(p.server)}` : p.name)
  return projects
    .map((p) => ({ key: p.key, name: name(p), count: counts.get(p.key) ?? 0, archived: p.archived }))
    .filter((p) => p.count > 0 || !p.archived)
    .sort((a, b) => Number(b.count > 0) - Number(a.count > 0) || a.name.localeCompare(b.name))
    .map((p) => ({ value: p.key, label: p.count ? `${p.name} (${p.count})` : p.name }))
}

/**
 * The project a task belongs to: the one it was created in, else (when that project is gone from the server) the
 * active project on the same server for the task's directory, since OpenCode gives a directory a new project when its
 * old one is removed.
 */
export function resolveProject<P extends { server: string; id: string; directory: string; archived?: boolean }>(
  projects: readonly P[],
  task: { server: string; projectID: string; projectDirectory: string },
): P | undefined {
  return (
    projects.find((p) => p.server === task.server && p.id === task.projectID) ??
    projects.find((p) => p.server === task.server && !p.archived && p.directory === task.projectDirectory)
  )
}

/**
 * Projects OpenCode replaced: an archived project whose folder now belongs to exactly one active project on the same
 * server. OpenCode archives the old project itself when a folder starts resolving to a new one, so these are the
 * moves the workflow's own data still needs.
 */
export function replacedProjects(
  projects: readonly { server: string; id: string; directory: string; archived?: boolean }[],
): { server: string; from: string; to: string }[] {
  return projects.flatMap((old) => {
    if (!old.archived) return []
    const active = projects.filter((p) => !p.archived && p.server === old.server && p.directory === old.directory)
    return active.length === 1 && active[0]!.id !== old.id ? [{ server: old.server, from: old.id, to: active[0]!.id }] : []
  })
}

export const projectName = (directory: string) => directory.split("/").filter(Boolean).at(-1) ?? directory

/** A project's `icon` as `client.project.list` returns it. */
export interface ProjectIcon {
  url?: string
  override?: string
  color?: string
}

const AVATAR_COLORS = ["orange", "yellow", "cyan", "green", "red", "pink", "blue", "purple", "gray"] as const
export type AvatarColor = (typeof AVATAR_COLORS)[number]

/**
 * How the app's sidebar draws a project's avatar: the user's chosen image, else the discovered image unless the user
 * picked a color, else the name's first letter on the chosen color (older color names map to their nearest one).
 */
export const projectAvatar = (
  name: string,
  icon?: ProjectIcon,
): { kind: "image"; src: string } | { kind: "letter"; letter: string; color: AvatarColor } => {
  const src = icon?.override || (icon?.color ? undefined : icon?.url)
  if (src) return { kind: "image", src }
  const key = icon?.color === "mint" ? "cyan" : icon?.color === "lime" ? "green" : icon?.color
  const color = AVATAR_COLORS.find((c) => c === key) ?? "gray"
  return { kind: "letter", letter: Array.from(name)[0]?.toUpperCase() ?? "", color }
}

/** RPC errors arrive as plain `{ type, message }` objects. */
export const errorMessage = (error: unknown) =>
  error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : String(error)
