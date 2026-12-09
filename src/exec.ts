export interface ExecResult {
  exitCode: number
  stdout: string
  stderr: string
  timedOut: boolean
}

export interface ExecOptions {
  /** Shell command text. User-supplied values must go in `env`, never into this string. */
  command: string
  cwd: string
  env?: Record<string, string>
  timeoutMs?: number
  signal?: AbortSignal
  /** Keep only the last 16 KB of each output, for display (default). Turn off when the output is parsed. */
  truncate?: boolean
}

export type Exec = (options: ExecOptions) => Promise<ExecResult>

const OUTPUT_TAIL_BYTES = 16 * 1024

export const tail = (text: string, bytes = OUTPUT_TAIL_BYTES) =>
  text.length > bytes ? `…${text.slice(text.length - bytes)}` : text

/** Runs a command through the user's login shell, so it sees their PATH and tool auth (gh, mise, …). */
export const execLoginShell: Exec = async ({ command, cwd, env, timeoutMs = 10 * 60_000, signal, truncate = true }) => {
  const shell = process.env.SHELL || "/bin/zsh"
  const proc = Bun.spawn([shell, "-lc", command], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  let timedOut = false
  const kill = () => proc.kill()
  const timer = setTimeout(() => {
    timedOut = true
    kill()
  }, timeoutMs)
  signal?.addEventListener("abort", kill, { once: true })
  try {
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ])
    if (!truncate) return { exitCode, stdout, stderr: tail(stderr), timedOut }
    return { exitCode, stdout: tail(stdout), stderr: tail(stderr), timedOut }
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener("abort", kill)
  }
}
