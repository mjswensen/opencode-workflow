import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"
import { AutoStartStatus, HookKey, NOTE_MAX_LENGTH, Settings, Task } from "./schema.js"

const Empty = z.object({})
const TaskRef = z.object({ taskID: z.string() })
const ProjectRef = z.object({ projectID: z.string() })

/**
 * Contract between the coordinator (server part, pinned to the home-directory location)
 * and its clients. Clients must call it without a location, or with `location.directory` = home.
 */
export const Workflow = Rpc.define({
  id: "opencode-workflow",
  methods: {
    /**
     * Wakes the coordinator's location and reports who is serving. `protocolVersion` lets a GUI skip coordinators it
     * can't talk to; `instanceID` is stable per machine, so a GUI can spot one server listed under two IDs.
     */
    ensureRunning: {
      input: Empty,
      output: z.object({
        directory: z.string(),
        pid: z.number(),
        startedAt: z.number(),
        version: z.string(),
        protocolVersion: z.number(),
        instanceID: z.string(),
      }),
    },
    listTasks: {
      input: z.object({ projectID: z.string().optional() }),
      output: z.object({ tasks: z.array(Task) }),
    },
    getTask: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef },
    },
    createTask: {
      input: z.object({ projectID: z.string(), projectDirectory: z.string(), issueID: z.string() }),
      output: z.object({ task: Task }),
      errors: {
        invalid_issue_id: z.object({ issueID: z.string(), pattern: z.string() }),
        duplicate: z.object({ taskID: z.string() }),
      },
    },
    /** Resumes a Failed task from the step that failed. */
    retryTask: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Ends the task: archives its sessions, runs the abandoned hook and removes the worktree. */
    abandonTask: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /**
     * Stops the task's automation: polling, hooks, feedback sessions and the remaining Initializing steps. Work already
     * running (a hook, an agent's turn, a worktree being created) finishes. Only Unpause and Abandon work while paused.
     */
    pauseTask: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Starts the task's automation again: Initializing continues, and any other task is polled at once. */
    unpauseTask: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Starts a feedback session now, even without a new push. */
    startFeedbackSession: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Starts an empty session in the task's worktree, linked on its card. Doesn't affect the task's state. */
    startAdhocSession: {
      input: TaskRef,
      output: z.object({ task: Task, sessionID: z.string() }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Runs a hook again; defaults to the task's current sub-status or status. */
    rerunHook: {
      input: z.object({ taskID: z.string(), hook: HookKey.optional() }),
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Polls the task's PR immediately instead of waiting for its interval. */
    refreshTask: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef, invalid_state: z.object({ status: z.string() }) },
    },
    /** Marks a Draft task's PR ready for review on GitHub, then polls it at once. */
    markPrReady: {
      input: TaskRef,
      output: z.object({ task: Task }),
      errors: {
        not_found: TaskRef,
        invalid_state: z.object({ status: z.string() }),
        github_failed: z.object({ message: z.string() }),
      },
    },
    /** Sets the card's note, trimmed to one line; an empty or missing note clears it. Allowed in any status. */
    setNote: {
      input: z.object({ taskID: z.string(), note: z.string().max(NOTE_MAX_LENGTH).optional() }),
      output: z.object({ task: Task }),
      errors: { not_found: TaskRef },
    },
    /** Removes a task record only. Its worktree and sessions are left alone. */
    deleteTask: {
      input: TaskRef,
      output: Empty,
      errors: { not_found: TaskRef },
    },
    getSettings: {
      input: ProjectRef,
      output: z.object({ settings: Settings }),
    },
    saveSettings: {
      input: z.object({ projectID: z.string(), settings: Settings }),
      output: z.object({ settings: Settings }),
      errors: { invalid_settings: z.object({ message: z.string() }) },
    },
    /**
     * Moves the workflow's tasks, settings and auto-start history from a project OpenCode replaced (archived because its
     * folder now resolves to another project) to its replacement. Does nothing when there is nothing to move.
     */
    adoptProject: {
      input: z.object({ from: z.string(), to: z.string() }),
      output: z.object({ tasks: z.number(), settings: z.enum(["moved", "kept", "none"]), autoStarted: z.number() }),
      errors: { invalid_move: z.object({ from: z.string(), to: z.string() }) },
    },
    /** The project's latest auto-start run. `status` is missing while auto-start is off or hasn't run yet. */
    getAutoStartStatus: {
      input: ProjectRef,
      output: z.object({ status: AutoStartStatus.optional() }),
    },
  },
  events: {
    taskUpdated: { schema: z.object({ task: Task, previousStatus: z.string().optional() }) },
    taskRemoved: { schema: TaskRef },
  },
})
