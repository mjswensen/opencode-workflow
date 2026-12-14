import { describe, expect, test } from "bun:test"
import { AutoStarter, parseIssueIDs } from "../src/autostart.js"
import { DEFAULT_ISSUE_ID_PATTERN, type Settings, type Task } from "../src/schema.js"
import { FakePorts, MemoryKV, makeCoordinator } from "./support.js"

const COMMAND = "gh issue list --label agent-ready --json number --jq '.[].number'"

async function setup(options: { kv?: MemoryKV; settings?: Settings } = {}) {
  const harness = makeCoordinator(options.kv)
  await harness.coordinator.load()
  if (!options.kv) {
    await harness.coordinator.saveSettings("p1", {
      autoStartCommand: COMMAND,
      projectDirectory: "/repo",
      ...options.settings,
    })
  }
  const ports = new FakePorts()
  let clock = 1_000_000
  const created: Task[] = []
  const autoStarter = new AutoStarter(harness.coordinator, ports, {
    now: () => clock,
    onCreated: (task) => void created.push(task),
  })
  const print = (stdout: string) => (ports.scriptResult = { stdout })
  const advance = (seconds: number) => (clock += seconds * 1000)
  const issues = () => harness.coordinator.listTasks({ projectID: "p1" }).map((t) => t.issueID)
  return { ...harness, ports, autoStarter, created, print, advance, issues }
}

describe("parseIssueIDs", () => {
  test("ignores blank lines and surrounding whitespace, and keeps each ID once in order", () => {
    expect(parseIssueIDs("  12\n\n 7 \r\n12\n\t\n3\n", DEFAULT_ISSUE_ID_PATTERN)).toEqual({
      valid: ["12", "7", "3"],
      invalid: [],
    })
  })

  test("separates IDs that don't match the pattern", () => {
    expect(parseIssueIDs("ENG-1\nOPS-2\nnot an id\nENG-3\nOPS-2", "^ENG-\\d+$")).toEqual({
      valid: ["ENG-1", "ENG-3"],
      invalid: ["OPS-2", "not an id"],
    })
  })

  test("empty output has no IDs", () => {
    expect(parseIssueIDs("", DEFAULT_ISSUE_ID_PATTERN)).toEqual({ valid: [], invalid: [] })
  })
})

describe("AutoStarter", () => {
  test("runs the command in the project folder and starts a marked task for each new ID", async () => {
    const { ports, autoStarter, created, print, issues, coordinator } = await setup({ settings: { scriptTimeoutSeconds: 30 } })
    print("1\n2\n")
    await autoStarter.tick()
    expect(ports.scripts).toEqual([{ command: COMMAND, cwd: "/repo", env: { PROJECT_DIR: "/repo" } }])
    expect(issues()).toEqual(["1", "2"])
    expect(created.map((t) => t.issueID)).toEqual(["1", "2"])
    expect(coordinator.listTasks().every((t) => t.autoStarted && t.status === "initializing")).toBe(true)
    expect(autoStarter.status("p1")).toEqual({ at: 1_000_000, invalidIDs: [] })
  })

  test("runs once per poll interval, and starts each ID only once", async () => {
    const { ports, autoStarter, created, print, advance, issues } = await setup({ settings: { pollIntervalSeconds: 30 } })
    print("1\n")
    await autoStarter.tick()
    advance(10)
    await autoStarter.tick()
    expect(ports.scripts).toHaveLength(1)

    print("1\n2\n")
    advance(20)
    await autoStarter.tick()
    expect(ports.scripts).toHaveLength(2)
    expect(issues()).toEqual(["1", "2"])
    expect(created).toHaveLength(2)
  })

  test("skips issues that have a task, including an ended one", async () => {
    const { coordinator, autoStarter, created, print, issues } = await setup()
    const active = await coordinator.createTask({ projectID: "p1", projectDirectory: "/repo", issueID: "1" })
    const ended = await coordinator.createTask({ projectID: "p1", projectDirectory: "/repo", issueID: "2" })
    await coordinator.updateTask(ended.id, (t) => ({ ...t, status: "complete" }))
    print("1\n2\n3\n")
    await autoStarter.tick()
    expect(issues().sort()).toEqual(["1", "2", "3"])
    expect(created.map((t) => t.issueID)).toEqual(["3"])
    expect(coordinator.getTask(active.id)?.autoStarted).toBeUndefined()
  })

  test("doesn't start an issue again after its task is removed from the board", async () => {
    const { coordinator, autoStarter, print, advance, issues } = await setup()
    print("1\n")
    await autoStarter.tick()
    const [task] = coordinator.listTasks()
    await coordinator.updateTask(task!.id, (t) => ({ ...t, status: "abandoned" }))
    await coordinator.deleteTask(task!.id)
    advance(60)
    await autoStarter.tick()
    expect(issues()).toEqual([])
  })

  test("starts each ID once across a coordinator restart", async () => {
    const first = await setup()
    first.print("1\n")
    await first.autoStarter.tick()

    const second = await setup({ kv: first.kv })
    second.print("1\n2\n")
    await second.autoStarter.tick()
    expect(second.issues()).toEqual(["1", "2"])
    expect(second.created.map((t) => t.issueID)).toEqual(["2"])
  })

  test("skips IDs that don't match the pattern and reports each once", async () => {
    const { autoStarter, print, advance, issues } = await setup({ settings: { issueIdPattern: "^\\d+$" } })
    print("1\nENG-2\nnot an id\nENG-2\n")
    await autoStarter.tick()
    expect(issues()).toEqual(["1"])
    expect(autoStarter.status("p1")?.invalidIDs).toEqual(["ENG-2", "not an id"])

    print("1\n")
    advance(60)
    await autoStarter.tick()
    expect(autoStarter.status("p1")?.invalidIDs).toEqual([])
  })

  test("reports a failing command with its output and keeps running", async () => {
    const { ports, autoStarter, print, advance, issues } = await setup()
    ports.scriptResult = { exitCode: 1, stdout: "1\n", stderr: "gh: not logged in" }
    await autoStarter.tick()
    expect(issues()).toEqual([]) // output of a failed run isn't trusted
    expect(autoStarter.status("p1")?.error).toEqual({
      message: "The auto-start command failed (exit 1)",
      output: "gh: not logged in\n1",
    })

    ports.scriptResult = { timedOut: true, exitCode: 143 }
    advance(60)
    await autoStarter.tick()
    expect(autoStarter.status("p1")?.error?.message).toBe("The auto-start command timed out")

    print("1\n")
    advance(60)
    await autoStarter.tick()
    expect(issues()).toEqual(["1"])
    expect(autoStarter.status("p1")?.error).toBeUndefined()
  })

  test("reports a command that can't run", async () => {
    const { ports, autoStarter } = await setup()
    ports.runScript = async () => {
      throw new Error("spawn failed")
    }
    await autoStarter.tick()
    expect(autoStarter.status("p1")?.error?.message).toBe("The auto-start command could not run: spawn failed")
  })

  test("falls back to a task's project folder, and reports when none is known", async () => {
    const { coordinator, ports, autoStarter, print, advance } = await setup({ settings: { projectDirectory: undefined } })
    await autoStarter.tick()
    expect(ports.scripts).toEqual([])
    expect(autoStarter.status("p1")?.error?.message).toContain("folder isn't known")

    await coordinator.createTask({ projectID: "p1", projectDirectory: "/repo", issueID: "9" })
    print("")
    advance(60)
    await autoStarter.tick()
    expect(ports.scripts.map((s) => s.cwd)).toEqual(["/repo"])
  })

  test("does nothing when the command is empty, and clears the status", async () => {
    const { coordinator, ports, autoStarter, print, advance } = await setup()
    print("")
    await autoStarter.tick()
    expect(autoStarter.status("p1")).toBeDefined()
    await coordinator.saveSettings("p1", { autoStartCommand: "  " })
    advance(60)
    await autoStarter.tick()
    expect(ports.scripts).toHaveLength(1)
    expect(autoStarter.status("p1")).toBeUndefined()
  })
})

describe("settings", () => {
  test("a save without the project folder keeps the saved one", async () => {
    const { coordinator } = makeCoordinator()
    await coordinator.saveSettings("p1", { projectDirectory: "/repo" })
    await coordinator.saveSettings("p1", { autoStartCommand: "echo 1" })
    expect(await coordinator.getSettings("p1")).toEqual({ autoStartCommand: "echo 1", projectDirectory: "/repo" })
  })
})
