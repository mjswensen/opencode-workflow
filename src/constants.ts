/**
 * Plain values shared by the server part and the Desktop GUI. Kept free of zod so the GUI bundle doesn't carry it;
 * `schema.ts` builds its schemas from these.
 */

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

export type Status = (typeof STATUSES)[number]

export const SUB_STATUSES = ["awaiting_ci", "responding_to_feedback", "awaiting_review"] as const

export type SubStatus = (typeof SUB_STATUSES)[number]

/** Each status and Refining sub-status that can have an on-enter hook script, in Settings order. */
export const HOOK_KEYS = [...STATUSES, ...SUB_STATUSES] as const

export type HookKey = (typeof HOOK_KEYS)[number]

/** Statuses after which a task no longer blocks a new task for the same issue. */
export const ENDED_STATUSES: readonly Status[] = ["complete", "closed", "abandoned"]

/** Statuses a task can be paused in: the ones with automation still ahead of them. Failed waits for Retry instead. */
export const PAUSABLE_STATUSES: readonly Status[] = ["initializing", "implementing", "draft", "refining", "ready_to_merge"]

/** The longest note a card can have. */
export const NOTE_MAX_LENGTH = 256

/** A note as stored: one line, with runs of whitespace (line breaks included) collapsed and the ends trimmed. */
export const normalizeNote = (note: string) => note.replace(/\s+/g, " ").trim()
