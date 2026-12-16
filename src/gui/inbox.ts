import { currentFeedbackSession } from "../feedback.js"
import type { Task } from "../schema.js"
import { type Asking, type Attention, attentionOf, nextStep } from "./labels.js"

/** Inbox groups, most blocking first. */
export const INBOX_GROUPS: { id: string; title: string; reasons: Attention[] }[] = [
  { id: "asking", title: "Asking", reasons: ["asking"] },
  { id: "failed", title: "Failed", reasons: ["failed"] },
  { id: "feedback", title: "Feedback", reasons: ["feedback_stalled", "feedback"] },
  { id: "draft", title: "Draft", reasons: ["review_draft"] },
  { id: "merge", title: "Ready to merge", reasons: ["merge"] },
]

/**
 * What clicking an inbox row opens. `board` shows the card, for a task with no session or PR to open. A PR opens in
 * the built-in browser pane of `session`, the task's latest session, when there is one.
 */
export type InboxTarget =
  | { kind: "session"; id: string }
  | { kind: "pr"; url: string; session?: string }
  | { kind: "board" }

export interface InboxItem<E> {
  entry: E
  reason: Attention
  /** Index into `INBOX_GROUPS`. */
  group: number
  /** When the task entered this state; oldest first within a group. */
  since: number
  step: string
  target: InboxTarget
}

const groupOf = (reason: Attention) => INBOX_GROUPS.findIndex((g) => g.reasons.includes(reason))

/** When a task started needing the user for `reason`. Tasks stored before this was tracked use their last update. */
function sinceOf(task: Task, reason: Attention, asking?: Asking) {
  if (reason === "asking" && asking) return asking.since
  if (reason === "feedback_stalled" && task.stalledFeedback?.at) return task.stalledFeedback.at
  return task.statusSince ?? task.updatedAt
}

/** The most relevant thing to open for a task that needs the user. */
export function targetOf(task: Task, reason: Attention, asking?: Asking): InboxTarget {
  const pr: InboxTarget | undefined = task.pr
    ? { kind: "pr", url: task.pr.url, session: task.sessions.at(-1)?.id }
    : undefined
  const session = (id: string | undefined): InboxTarget | undefined => (id ? { kind: "session", id } : undefined)
  switch (reason) {
    case "asking":
      return session(asking?.sessionID) ?? pr ?? { kind: "board" }
    case "failed":
      return session(task.sessions.at(-1)?.id) ?? pr ?? { kind: "board" }
    case "feedback":
    case "feedback_stalled": {
      const latest = currentFeedbackSession(task) ?? task.sessions.filter((s) => s.kind === "feedback").at(-1)
      return session(latest?.id) ?? pr ?? { kind: "board" }
    }
    default:
      return pr ?? { kind: "board" }
  }
}

/** The tasks that need the user, grouped by how much they block, oldest first within a group. */
export function inboxItems<E extends { task: Task }>(
  entries: readonly E[],
  askingOf: (entry: E) => Asking | undefined = () => undefined,
): InboxItem<E>[] {
  return entries
    .flatMap((entry) => {
      const asking = askingOf(entry)
      const reason = attentionOf(entry.task, !!asking)
      if (!reason) return []
      return [
        {
          entry,
          reason,
          group: groupOf(reason),
          since: sinceOf(entry.task, reason, asking),
          step: nextStep(reason, entry.task, asking),
          target: targetOf(entry.task, reason, asking),
        },
      ]
    })
    .sort((a, b) => a.group - b.group || a.since - b.since)
}
