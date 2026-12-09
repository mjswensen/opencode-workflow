import type { CheckState, PrSnapshot } from "./evaluate.js"
import { type Exec, execLoginShell } from "./exec.js"
import { PortError } from "./ports.js"

export interface GitHub {
  /** The worktree's current branch, or undefined while HEAD is detached. */
  currentBranch(directory: string): Promise<string | undefined>
  /** PRs whose head is `branch`, most recently updated first. */
  pullRequests(directory: string, branch: string): Promise<PrSnapshot[]>
}

export const PR_QUERY = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, first: 5, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number url title state isDraft headRefOid createdAt mergeable reviewDecision
        latestOpinionatedReviews(first: 50) { nodes { state } }
        reviewThreads(first: 100) { nodes { isResolved } }
        commits(last: 1) {
          nodes { commit { statusCheckRollup { contexts(first: 100) {
            checkRunCountsByState { state count }
            statusContextCountsByState { state count }
            nodes {
            __typename
            ... on CheckRun { name status conclusion }
            ... on StatusContext { context state }
          } } } } }
        }
      }
    }
  }
}`

const FAILING_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"])
const PENDING_RUN_STATES = new Set(["QUEUED", "IN_PROGRESS", "PENDING", "WAITING", "REQUESTED"])
const PENDING_STATUS_STATES = new Set(["PENDING", "EXPECTED"])
const FAILING_STATUS_STATES = new Set(["FAILURE", "ERROR"])

type Counts = { state: string; count: number }[] | undefined
const sum = (counts: Counts, states: Set<string>) =>
  (counts ?? []).reduce((total, c) => total + (states.has(c.state) ? c.count : 0), 0)

type Context =
  | { __typename: "CheckRun"; name: string; status: string; conclusion: string | null }
  | { __typename: "StatusContext"; context: string; state: string }

export function checkState(context: Context): CheckState {
  if (context.__typename === "CheckRun") {
    if (context.status !== "COMPLETED") return "pending"
    return FAILING_CONCLUSIONS.has(context.conclusion ?? "") ? "failing" : "passing"
  }
  if (context.state === "PENDING" || context.state === "EXPECTED") return "pending"
  return context.state === "FAILURE" || context.state === "ERROR" ? "failing" : "passing"
}

/** Converts the GraphQL response into snapshots. Exported for tests. */
export function parsePullRequests(response: unknown): PrSnapshot[] {
  const nodes = (response as any)?.data?.repository?.pullRequests?.nodes
  if (!Array.isArray(nodes)) throw new PortError("Unexpected response from GitHub", JSON.stringify(response).slice(0, 2000))
  return nodes.map((pr: any): PrSnapshot => {
    const rollup = pr.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts
    const contexts: Context[] = rollup?.nodes ?? []
    // Counts cover every check, even beyond the first 100 listed by name.
    const runs: Counts = rollup?.checkRunCountsByState
    const statuses: Counts = rollup?.statusContextCountsByState
    return {
      number: pr.number,
      url: pr.url,
      title: typeof pr.title === "string" ? pr.title : "",
      state: pr.state,
      isDraft: Boolean(pr.isDraft),
      headSha: pr.headRefOid,
      createdAt: Date.parse(pr.createdAt),
      mergeable: pr.mergeable,
      reviewDecision: pr.reviewDecision ?? null,
      reviewStates: (pr.latestOpinionatedReviews?.nodes ?? [])
        .map((r: { state: string }) => r.state)
        .filter((s: string): s is "APPROVED" | "CHANGES_REQUESTED" => s === "APPROVED" || s === "CHANGES_REQUESTED"),
      unresolvedThreads: (pr.reviewThreads?.nodes ?? []).filter((t: { isResolved: boolean }) => !t.isResolved).length,
      pendingChecks: sum(runs, PENDING_RUN_STATES) + sum(statuses, PENDING_STATUS_STATES),
      failingChecks: sum(runs, FAILING_CONCLUSIONS) + sum(statuses, FAILING_STATUS_STATES),
      checks: contexts
        .filter((c) => c && (c.__typename === "CheckRun" || c.__typename === "StatusContext"))
        .map((c) => ({ name: c.__typename === "CheckRun" ? c.name : c.context, state: checkState(c) })),
    }
  })
}

export function makeGitHub(exec: Exec = execLoginShell): GitHub {
  // Repository identity per worktree. gh resolves the base repo (not a fork), which is where PRs live.
  const repos = new Map<string, { owner: string; name: string }>()

  async function run(directory: string, command: string, env?: Record<string, string>) {
    const result = await exec({ command, cwd: directory, env, timeoutMs: 60_000 })
    if (result.exitCode !== 0) {
      throw new PortError(result.stderr.trim() || `${command.split(" ")[0]} exited with ${result.exitCode}`, result.stderr)
    }
    return result.stdout
  }

  async function repo(directory: string) {
    const cached = repos.get(directory)
    if (cached) return cached
    const out = JSON.parse(await run(directory, "gh repo view --json owner,name"))
    const value = { owner: out.owner.login as string, name: out.name as string }
    repos.set(directory, value)
    return value
  }

  return {
    async currentBranch(directory) {
      return (await run(directory, "git branch --show-current")).trim() || undefined
    },
    async pullRequests(directory, branch) {
      const { owner, name } = await repo(directory)
      const out = await run(
        directory,
        `gh api graphql -f query="$WORKFLOW_QUERY" -f owner="$WORKFLOW_OWNER" -f name="$WORKFLOW_NAME" -f branch="$WORKFLOW_BRANCH"`,
        { WORKFLOW_QUERY: PR_QUERY, WORKFLOW_OWNER: owner, WORKFLOW_NAME: name, WORKFLOW_BRANCH: branch },
      )
      return parsePullRequests(JSON.parse(out))
    },
  }
}
