import { Rpc } from "@opencode/plugin/rpc"
import { z } from "zod"
import { Settings, Task } from "./schema.js"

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
    /** Wakes the coordinator's location and reports who is serving. */
    ensureRunning: {
      input: Empty,
      output: z.object({ directory: z.string(), pid: z.number(), startedAt: z.number(), version: z.string() }),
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
    getSettings: {
      input: ProjectRef,
      output: z.object({ settings: Settings }),
    },
    saveSettings: {
      input: z.object({ projectID: z.string(), settings: Settings }),
      output: z.object({ settings: Settings }),
      errors: { invalid_settings: z.object({ message: z.string() }) },
    },
  },
  events: {
    taskUpdated: { schema: z.object({ task: Task, previousStatus: z.string().optional() }) },
  },
})
