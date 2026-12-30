import type { Info as ToolInfo } from "@opencode/plugin/promise/tool"
import { z } from "zod"
import type { Task } from "./schema.js"

export const CREATE_TASK_TOOL = "workflow_create_task"

/** The location the calling session runs in, as far as the tool needs it. */
export interface ToolLocation {
  readonly directory: string
  readonly project: { readonly id: string; readonly canonical: string }
}

export interface CreateTaskToolDeps {
  readonly location: ToolLocation
  /** The home directory. Sessions there have no project to create a task in. */
  readonly home: string
  /** Creates the task the way the New task dialog does: through the coordinator's `createTask`. */
  readonly createTask: (input: { projectID: string; projectDirectory: string; issueID: string }) => Promise<{ task: Task }>
}

const Input = z.object({ issueID: z.string() })

/** JSON Schema rather than zod, so the model sees exactly this shape whatever schema conversion the host does. */
const inputSchema = {
  type: "object",
  properties: {
    issueID: {
      type: "string",
      description: 'The issue ID to start work on, as the user would type it in New task, such as "ENG-123" or "42".',
    },
  },
  required: ["issueID"],
  additionalProperties: false,
} as const

/**
 * Reads the message and, for a typed RPC or coordinator error, the task it names. RPC errors arrive as plain objects
 * (`{ _tag, type, message, data }`), not Error instances.
 */
export function describe(error: unknown) {
  const fields = error && typeof error === "object" ? (error as { message?: unknown; data?: unknown }) : {}
  const message = typeof fields.message === "string" && fields.message ? fields.message : String(error)
  const data = fields.data
  const taskID = data && typeof data === "object" && "taskID" in data ? String(data.taskID) : undefined
  return taskID ? `${message} (task ${taskID})` : message
}

/**
 * A tool that lets a session's agent start a workflow task for an issue in the session's own project, as if the user
 * had used New task. The task's worktree and implementation session are created in the background.
 */
export function createTaskTool(deps: CreateTaskToolDeps) {
  return {
    name: CREATE_TASK_TOOL,
    description: [
      "Start a workflow task for an issue in the current project, exactly as if the user had clicked New task on the",
      "Workflow board and entered the issue ID. The workflow plugin then creates a worktree and an implementation",
      "session for the issue in the background and follows its pull request from there; you don't need to do any of",
      "that work yourself. Returns as soon as the task is created. Fails if the issue ID doesn't match the project's",
      "issue ID pattern or the issue already has a task in progress.",
    ].join(" "),
    input: inputSchema,
    execute: async (raw: unknown) => {
      const parsed = Input.safeParse(raw)
      if (!parsed.success) throw new Error(`Invalid input: ${parsed.error.message}`)
      const issueID = parsed.data.issueID.trim()
      if (deps.location.directory === deps.home) {
        throw new Error("This session isn't in a project. Workflow tasks can only be created from a session in a project.")
      }
      const { project } = deps.location
      let task: Task
      try {
        ;({ task } = await deps.createTask({ projectID: project.id, projectDirectory: project.canonical, issueID }))
      } catch (error) {
        throw new Error(`Could not create a workflow task for ${issueID}: ${describe(error)}`)
      }
      return {
        content:
          `Created workflow task ${task.id} for ${task.issueID} in ${project.canonical}. ` +
          "Its worktree and implementation session are being created in the background; it shows on the Workflow board.",
        metadata: { taskID: task.id },
      }
    },
  } satisfies ToolInfo<typeof inputSchema, undefined>
}
