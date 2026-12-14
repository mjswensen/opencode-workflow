import type { CheckState, PrSnapshot } from "./evaluate.js"
import { type Exec, execLoginShell } from "./exec.js"
import { PortError } from "./ports.js"

export interface GitHub {
  /** The worktree's current branch, or undefined while HEAD is detached. */
  currentBranch(directory: string): Promise<string | undefined>
  /** PRs whose head is `branch`, most recently updated first. */
  pullRequests(directory: string, branch: string): Promise<PrSnapshot[]>
  /** Converts a draft PR to one that's ready for review. */
  markReady(directory: string, prNumber: number): Promise<void>
}

const CONTEXTS = `
  pageInfo { hasNextPage endCursor }
  nodes {
    __typename
    ... on CheckRun {
      databaseId name status conclusion
      checkSuite { app { slug } workflowRun { workflow { name } } }
    }
    ... on StatusContext { context state }
  }`

/**
 * The commit's checks are read one by one, not from `statusCheckRollup.state`: for the same runs that state has been
 * seen to flip between SUCCESS and FAILURE from one request to the next.
 */
export const PR_QUERY = `
query($owner: String!, $name: String!, $branch: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $branch, first: 5, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        number url title state isDraft headRefOid createdAt mergeable reviewDecision
        latestOpinionatedReviews(first: 50) { nodes { state } }
        reviewThreads(first: 100) { nodes { isResolved } }
        commits(last: 1) {
          nodes { commit { id statusCheckRollup { contexts(first: 100) {${CONTEXTS}
          } } } }
        }
      }
    }
  }
}`

/** The next page of a commit's checks, for PRs with more than 100. */
export const CONTEXTS_QUERY = `
query($id: ID!, $after: String!) {
  node(id: $id) {
    ... on Commit { statusCheckRollup { contexts(first: 100, after: $after) {${CONTEXTS}
    } } }
  }
}`

/** Extra pages fetched per PR, so a runaway check list can't stall the poll loop. */
const MAX_EXTRA_PAGES = 20

const FAILING_CONCLUSIONS = new Set(["FAILURE", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE"])

export type Context =
  | {
      __typename: "CheckRun"
      databaseId?: number
      name: string
      status: string
      conclusion: string | null
      checkSuite?: {
        app?: { slug?: string } | null
        workflowRun?: { workflow?: { name?: string } | null } | null
      } | null
    }
  | { __typename: "StatusContext"; context: string; state: string }

type Page = { pageInfo?: { hasNextPage?: boolean; endCursor?: string | null }; nodes?: Context[] } | undefined

const contextName = (c: Context) => (c.__typename === "CheckRun" ? c.name : c.context)

/**
 * Keeps the newest run of each check, as GitHub's checks list does. A commit can carry several runs of the same check,
 * for example when a workflow's concurrency setting cancels a run for a newer one, or when a job is re-run; only the
 * latest result counts. Check runs are grouped by app, workflow and name, and the highest `databaseId` is the newest.
 * Status contexts already hold only their latest state.
 */
export function latestChecks(contexts: Context[]): Context[] {
  const latest = new Map<string, Context>()
  for (const c of contexts) {
    if (!c || (c.__typename !== "CheckRun" && c.__typename !== "StatusContext")) continue
    const key =
      c.__typename === "CheckRun"
        ? ["run", c.checkSuite?.app?.slug ?? "", c.checkSuite?.workflowRun?.workflow?.name ?? "", c.name].join("\n")
        : `status\n${c.context}`
    const seen = latest.get(key)
    const newer =
      !seen ||
      (c.__typename === "CheckRun" && seen.__typename === "CheckRun" && (c.databaseId ?? 0) > (seen.databaseId ?? 0))
    if (newer) latest.set(key, c)
  }
  return [...latest.values()]
}

export function checkState(context: Context): CheckState {
  if (context.__typename === "CheckRun") {
    if (context.status !== "COMPLETED") return "pending"
    return FAILING_CONCLUSIONS.has(context.conclusion ?? "") ? "failing" : "passing"
  }
  if (context.state === "PENDING" || context.state === "EXPECTED") return "pending"
  return context.state === "FAILURE" || context.state === "ERROR" ? "failing" : "passing"
}

/** CI as a whole: pending while any check runs, even if others have already failed, then failing or passing. */
export function ciState(checks: { state: CheckState }[]): CheckState {
  if (checks.some((c) => c.state === "pending")) return "pending"
  return checks.some((c) => c.state === "failing") ? "failing" : "passing"
}

function pullRequestNodes(response: unknown): any[] {
  const nodes = (response as any)?.data?.repository?.pullRequests?.nodes
  if (!Array.isArray(nodes)) throw new PortError("Unexpected response from GitHub", JSON.stringify(response).slice(0, 2000))
  return nodes
}

const firstPage = (pr: any): Page => pr?.commits?.nodes?.[0]?.commit?.statusCheckRollup?.contexts

/**
 * Open PRs whose checks didn't fit on the first page, with where to continue. Merged and closed PRs are skipped:
 * their checks don't affect the status.
 */
export function unfinishedChecks(response: unknown): { number: number; commitID: string; after: string }[] {
  return pullRequestNodes(response).flatMap((pr) => {
    const page = firstPage(pr)
    const commitID = pr?.commits?.nodes?.[0]?.commit?.id
    const after = page?.pageInfo?.endCursor
    return pr?.state === "OPEN" && page?.pageInfo?.hasNextPage && commitID && after
      ? [{ number: pr.number, commitID, after }]
      : []
  })
}

/**
 * Converts the GraphQL response into snapshots. `moreChecks` holds each PR's checks beyond the first page, keyed by
 * PR number. Exported for tests.
 */
export function parsePullRequests(
  response: unknown,
  moreChecks: ReadonlyMap<number, Context[]> = new Map(),
): PrSnapshot[] {
  return pullRequestNodes(response).map((pr: any): PrSnapshot => {
    const checks = latestChecks([...(firstPage(pr)?.nodes ?? []), ...(moreChecks.get(pr.number) ?? [])]).map((c) => ({
      name: contextName(c),
      state: checkState(c),
    }))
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
      ci: ciState(checks),
      checks,
    }
  })
}

export function makeGitHub(exec: Exec = execLoginShell): GitHub {
  // Repository identity per worktree. gh resolves the base repo (not a fork), which is where PRs live.
  const repos = new Map<string, { owner: string; name: string }>()

  async function run(directory: string, command: string, env?: Record<string, string>) {
    // The output is JSON to parse, so it must arrive whole.
    const result = await exec({ command, cwd: directory, env, timeoutMs: 60_000, truncate: false })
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

  /** Pages through a commit's checks after the first page. */
  async function remainingChecks(directory: string, commitID: string, after: string) {
    const contexts: Context[] = []
    let cursor: string | null | undefined = after
    for (let pages = 0; cursor; pages++) {
      // Stopping early could hide a failing or pending check, so too many checks is an error rather than a guess.
      if (pages === MAX_EXTRA_PAGES) throw new PortError(`The PR has more than ${(MAX_EXTRA_PAGES + 1) * 100} checks`)
      const out = await run(
        directory,
        `gh api graphql -f query="$WORKFLOW_QUERY" -f id="$WORKFLOW_ID" -f after="$WORKFLOW_AFTER"`,
        { WORKFLOW_QUERY: CONTEXTS_QUERY, WORKFLOW_ID: commitID, WORKFLOW_AFTER: cursor },
      )
      const page: Page = JSON.parse(out)?.data?.node?.statusCheckRollup?.contexts
      if (!page) throw new PortError("Unexpected response from GitHub", out.slice(0, 2000))
      contexts.push(...(page.nodes ?? []))
      cursor = page.pageInfo?.hasNextPage ? page.pageInfo.endCursor : undefined
    }
    return contexts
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
      const response = JSON.parse(out)
      const moreChecks = new Map<number, Context[]>()
      for (const { number, commitID, after } of unfinishedChecks(response)) {
        moreChecks.set(number, await remainingChecks(directory, commitID, after))
      }
      return parsePullRequests(response, moreChecks)
    },
    async markReady(directory, prNumber) {
      await run(directory, `gh pr ready "$WORKFLOW_PR"`, { WORKFLOW_PR: String(prNumber) })
    },
  }
}
