import type { Task } from "./schema.js"

type FeedbackFields = Pick<Task, "status" | "subStatus"> & Partial<Pick<Task, "pr" | "sessions" | "stalledFeedback">>

/** The latest feedback session, if it was started for the PR's current head commit. Older ones don't count. */
export function currentFeedbackSession(task: FeedbackFields) {
  const sha = task.pr?.headSha
  const latest = task.sessions?.filter((s) => s.kind === "feedback").at(-1)
  return sha && latest?.headSha === sha ? latest : undefined
}

/** Whether a task can be waiting on a stopped feedback session at all. */
export const respondingToFeedback = (task: FeedbackFields) =>
  task.status === "refining" && task.subStatus === "responding_to_feedback"

/**
 * The task's current feedback session finished without pushing a new commit. A push (new head SHA) or a newer
 * feedback session ends this at once, before the watcher clears the stored flag.
 */
export function isFeedbackStalled(task: FeedbackFields) {
  const stalled = task.stalledFeedback
  if (!stalled || !respondingToFeedback(task)) return false
  const session = currentFeedbackSession(task)
  return session?.id === stalled.sessionID && stalled.headSha === task.pr?.headSha
}
