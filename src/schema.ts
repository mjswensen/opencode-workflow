import { z } from "zod"

export const STATUSES = [
  "initializing",
  "implementing",
  "draft",
  "refining",
  "ready_to_merge",
  "complete",
  "closed",
  "failed",
  "abandoned",
] as const

export const Status = z.enum(STATUSES)
export type Status = z.infer<typeof Status>

/** Statuses after which a task no longer blocks a new task for the same issue. */
export const ENDED_STATUSES: readonly Status[] = ["complete", "closed", "abandoned"]

/** Statuses a task can be paused in: the ones with automation still ahead of them. Failed waits for Retry instead. */
export const PAUSABLE_STATUSES: readonly Status[] = ["initializing", "implementing", "draft", "refining", "ready_to_merge"]

export const SubStatus = z.enum(["awaiting_ci", "responding_to_feedback", "awaiting_review"])
export type SubStatus = z.infer<typeof SubStatus>

/** A status or Refining sub-status that can have an on-enter hook script. */
export const HookKey = z.enum([...STATUSES, "awaiting_ci", "responding_to_feedback", "awaiting_review"])
export type HookKey = z.infer<typeof HookKey>

export const DEFAULT_ISSUE_ID_PATTERN = "^[A-Za-z0-9._-]+$"

const optionalText = z.string().optional()

export const ModelRef = z.object({ providerID: z.string().min(1), id: z.string().min(1) })

/** Per-project settings. Empty or missing values mean "skip that step" or "use OpenCode's default". */
export const Settings = z.object({
  implementationPrompt: optionalText,
  feedbackPrompt: optionalText,
  branchTemplate: optionalText,
  baseRef: optionalText,
  /** On-enter script for each status and Refining sub-status. */
  hooks: z.partialRecord(HookKey, z.string()).optional(),
  agent: optionalText,
  model: ModelRef.optional(),
  pollIntervalSeconds: z.number().int().min(10).optional(),
  ciPollIntervalSeconds: z.number().int().min(5).optional(),
  issueIdPattern: optionalText,
  scriptTimeoutSeconds: z.number().int().min(1).optional(),
  /** Prints the IDs of issues to start tasks for, one per line. Run on every poll; empty turns auto-start off. */
  autoStartCommand: optionalText,
  /** Open each implementation or feedback session the coordinator starts as a background tab. Off unless set. */
  openStartedSessions: z.boolean().optional(),
  /**
   * The project's main checkout, where the auto-start command runs. Sent by the GUI when it saves, since the server
   * part can't list projects. Kept when a save leaves it out.
   */
  projectDirectory: optionalText,
})
export type Settings = z.infer<typeof Settings>

/** The latest auto-start run for a project, shown in Settings. */
export const AutoStartStatus = z.object({
  at: z.number(),
  /** Why the command couldn't run or failed, with the tail of its output. */
  error: z.object({ message: z.string(), output: z.string().optional() }).optional(),
  /** Printed IDs that don't match the issue ID pattern; each is listed once. */
  invalidIDs: z.array(z.string()),
})
export type AutoStartStatus = z.infer<typeof AutoStartStatus>

export const SessionKind = z.enum(["implement", "feedback"])

export const TaskSession = z.object({
  id: z.string(),
  kind: SessionKind,
  headSha: z.string().optional(),
  createdAt: z.number(),
})
export type TaskSession = z.infer<typeof TaskSession>

/** A session the user started from the card, for example to ask about the diff. */
export const AdhocSession = z.object({ id: z.string(), createdAt: z.number() })
export type AdhocSession = z.infer<typeof AdhocSession>

/** The Initializing/Implementing step that failed; Retry resumes from it. */
export const FailedStep = z.enum(["worktree", "branch", "session"])
export type FailedStep = z.infer<typeof FailedStep>

export const TaskError = z.object({
  step: FailedStep.optional(),
  message: z.string(),
  output: z.string().optional(),
  /** A half-created worktree that Retry must remove first. */
  leftoverWorktree: z
    .object({
      directory: z.string(),
      /** True when we saw it appear; false when only inferred after a restart (then removed without force). */
      confirmed: z.boolean(),
    })
    .optional(),
  at: z.number(),
})

export const Pr = z.object({
  number: z.number().int(),
  url: z.string(),
  /** Refreshed on every poll, since titles get edited. Missing on tasks stored before titles were tracked. */
  title: z.string().optional(),
  headSha: z.string().optional(),
})

/** The longest note a card can have. */
export const NOTE_MAX_LENGTH = 256

/** A note as stored: one line, with runs of whitespace (line breaks included) collapsed and the ends trimmed. */
export const normalizeNote = (note: string) => note.replace(/\s+/g, " ").trim()

export const Task = z.object({
  /** `<projectID>/<issueID>/<createdAt>` — unique even when an issue is worked on again later. */
  id: z.string(),
  projectID: z.string(),
  projectDirectory: z.string(),
  issueID: z.string(),
  /** The user's one-line note, shown at the top of the card. Never part of the task's state. */
  note: z.string().max(NOTE_MAX_LENGTH).optional(),
  /** Created by the project's auto-start command rather than New task. */
  autoStarted: z.boolean().optional(),
  status: Status,
  subStatus: SubStatus.optional(),
  /**
   * Set while the user has paused the task: no polling, hooks, feedback sessions or Initializing steps run until it's
   * unpaused. The status stays where it was. Cleared by Abandon and by a failure.
   */
  paused: z.object({ at: z.number() }).optional(),
  /** When the task entered its current status and sub-status. Missing on tasks stored before it was tracked. */
  statusSince: z.number().optional(),
  worktreeDirectory: z.string().optional(),
  branch: z.string().optional(),
  pr: Pr.optional(),
  /** Why the PR needs work, while in Responding to feedback. */
  feedback: z.array(z.string()).optional(),
  /** The last polling error; cleared by the next successful poll. */
  pollError: z.string().optional(),
  sessions: z.array(TaskSession),
  /**
   * Linked on the card and archived with the task, but never part of its state. Kept apart from `sessions` so that
   * status, attention and feedback rules can't pick them up, and so older versions still read the record.
   */
  adhocSessions: z.array(AdhocSession).optional(),
  lastFeedbackSha: z.string().optional(),
  /**
   * The latest feedback session went idle without pushing: the PR head is still the one it started on. Only honored
   * while that session is still the latest for the current head (see `isFeedbackStalled`).
   */
  stalledFeedback: z
    .object({
      sessionID: z.string(),
      headSha: z.string(),
      /** When the session was first seen stopped. */
      at: z.number().optional(),
    })
    .optional(),
  /** Head SHA each hook last ran on; a hook runs at most once per PR head SHA. */
  hookShas: z.partialRecord(HookKey, z.string()).optional(),
  /** Progress of the Complete/Closed/Abandoned cleanup, so a restart resumes it. */
  cleanup: z
    .object({
      archived: z.boolean().optional(),
      hookRun: z.boolean().optional(),
      worktree: z.enum(["removed", "kept", "none"]).optional(),
    })
    .optional(),
  warnings: z.array(z.string()),
  error: TaskError.optional(),
  createdAt: z.number(),
  updatedAt: z.number(),
})
export type Task = z.infer<typeof Task>
