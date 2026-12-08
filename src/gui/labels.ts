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
export type Attention = "asking" | "failed" | "review_draft" | "feedback" | "merge"

export const attentionOf = (task: Pick<Task, "status" | "subStatus">, asking = false): Attention | undefined => {
  if (asking) return "asking"
  if (task.status === "failed") return "failed"
  if (task.status === "draft") return "review_draft"
  if (task.status === "ready_to_merge") return "merge"
  if (task.status === "refining" && task.subStatus === "responding_to_feedback") return "feedback"
  return undefined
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

export const projectName = (directory: string) => directory.split("/").filter(Boolean).at(-1) ?? directory

/** RPC errors arrive as plain `{ type, message }` objects. */
export const errorMessage = (error: unknown) =>
  error && typeof error === "object" && "message" in error ? String((error as { message: unknown }).message) : String(error)
