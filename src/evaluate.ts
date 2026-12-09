import type { Status, SubStatus } from "./schema.js"

export type CheckState = "pending" | "passing" | "failing"

/** What the poller learned about a task's PR, normalized from GitHub's GraphQL API. */
export interface PrSnapshot {
  number: number
  url: string
  title: string
  state: "OPEN" | "MERGED" | "CLOSED"
  isDraft: boolean
  headSha: string
  createdAt: number
  /** `UNKNOWN` while GitHub is still computing it. */
  mergeable: "MERGEABLE" | "CONFLICTING" | "UNKNOWN"
  /** Set when branch protection requires reviews; null otherwise. */
  reviewDecision: "APPROVED" | "CHANGES_REQUESTED" | "REVIEW_REQUIRED" | null
  /** Each reviewer's latest approving or change-requesting review. */
  reviewStates: ("APPROVED" | "CHANGES_REQUESTED")[]
  unresolvedThreads: number
  /** Totals across all checks. */
  pendingChecks: number
  failingChecks: number
  /** Up to the first 100 checks by name, for feedback text. */
  checks: { name: string; state: CheckState }[]
}

export interface Evaluation {
  status: Status
  subStatus?: SubStatus
  /** Short reasons the PR needs work, for the card and the `{{feedback}}` prompt variable. */
  feedback: string[]
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`

export function isApproved(pr: PrSnapshot) {
  if (pr.reviewDecision) return pr.reviewDecision === "APPROVED"
  return pr.reviewStates.includes("APPROVED") && !pr.reviewStates.includes("CHANGES_REQUESTED")
}

export function feedbackFor(pr: PrSnapshot): string[] {
  const feedback: string[] = []
  if (pr.failingChecks) {
    const names = [...new Set(pr.checks.filter((c) => c.state === "failing").map((c) => c.name))]
    const unnamed = pr.failingChecks - names.length
    feedback.push(
      names.length
        ? `Failing checks: ${names.join(", ")}${unnamed > 0 ? ` and ${unnamed} more` : ""}`
        : plural(pr.failingChecks, "failing check"),
    )
  }
  if (pr.mergeable === "CONFLICTING") feedback.push("Merge conflicts with the base branch")
  if (pr.unresolvedThreads) feedback.push(`${plural(pr.unresolvedThreads, "unresolved review thread")}`)
  const changesRequested =
    pr.reviewDecision === "CHANGES_REQUESTED" || (!pr.reviewDecision && pr.reviewStates.includes("CHANGES_REQUESTED"))
  if (changesRequested) feedback.push("Changes requested")
  return feedback
}

/**
 * Maps the live PR state to a task status. Pure: the same snapshot always gives the same answer,
 * so statuses can move backwards (e.g. back to Draft) as the PR changes.
 */
export function evaluate(pr: PrSnapshot | undefined): Evaluation {
  if (!pr) return { status: "implementing", feedback: [] }
  if (pr.state === "MERGED") return { status: "complete", feedback: [] }
  if (pr.state === "CLOSED") return { status: "closed", feedback: [] }
  if (pr.isDraft) return { status: "draft", feedback: [] }
  if (pr.pendingChecks) return { status: "refining", subStatus: "awaiting_ci", feedback: [] }
  const feedback = feedbackFor(pr)
  if (feedback.length) return { status: "refining", subStatus: "responding_to_feedback", feedback }
  if (isApproved(pr)) return { status: "ready_to_merge", feedback: [] }
  return { status: "refining", subStatus: "awaiting_review", feedback: [] }
}

/**
 * Picks the task's PR among those whose head is the task's branch: an open one if any, otherwise
 * the most recently updated one — ignoring merged/closed PRs from before the task existed, so a
 * reused branch name doesn't complete a new task instantly.
 */
export function choosePr(candidates: PrSnapshot[], taskCreatedAt: number): PrSnapshot | undefined {
  const open = candidates.find((pr) => pr.state === "OPEN")
  if (open) return open
  return candidates.find((pr) => pr.createdAt >= taskCreatedAt)
}
