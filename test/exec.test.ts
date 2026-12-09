import { describe, expect, test } from "bun:test"
import { execLoginShell } from "../src/exec.js"

describe("execLoginShell", () => {
  const command = "head -c 40000 /dev/zero | tr '\\0' x"

  test("keeps only the tail of long output by default, for display", async () => {
    const { stdout } = await execLoginShell({ command, cwd: "/" })
    expect(stdout.startsWith("…")).toBe(true)
    expect(stdout.length).toBeLessThan(40_000)
  })

  test("returns the whole output when it will be parsed", async () => {
    const { stdout } = await execLoginShell({ command, cwd: "/", truncate: false })
    expect(stdout.length).toBe(40_000)
  })
})
