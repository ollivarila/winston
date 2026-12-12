import type { WinstonEvent } from "../../shared/events.ts";

/** Event names for the `pull_request` actions that report the PR's own life, in the event type's suffix. */
const LIFECYCLE_NAMES: Readonly<Record<string, string>> = {
  opened: "opened",
  reopened: "opened",
  ready_for_review: "ready",
  converted_to_draft: "draft",
  synchronize: "synchronize",
};

/** The parts of GitHub's webhook payloads we read; which ones are there depends on the event. */
export type GithubPayload = {
  readonly action?: string;
  readonly repository?: { readonly full_name: string };
  /** Who caused the webhook. */
  readonly sender?: User;
  readonly pull_request?: Pull;
  /** PR comments come as comments on an issue, which has `pull_request` when it is a PR. */
  readonly issue?: Pick<Pull, "number" | "title" | "user"> & { readonly pull_request?: unknown };
  readonly comment?: Comment & {
    readonly path?: string;
    readonly line?: number | null;
    readonly in_reply_to_id?: number;
  };
  /** A push carries the ref and the commits, not a PR; PRs are matched by branch. */
  readonly ref?: string;
  readonly before?: string;
  readonly after?: string;
  /**
   * Present on a push, empty when GitHub truncates it. `head_commit` is there even then, and is what to time a push of
   * no commits by; a branch's first push has no commits and 40 zeros as `before`.
   */
  readonly commits?: readonly { readonly id: string; readonly message: string; readonly timestamp: string }[];
  readonly head_commit?: { readonly id?: string; readonly message?: string; readonly timestamp?: string } | null;
  readonly review?: {
    readonly id: number;
    readonly user: User;
    readonly body: string | null;
    readonly state: string;
    readonly submitted_at: string;
    readonly html_url?: string | null;
  };
  /** A review thread: the root comment and its replies, as the webhook and the GraphQL API shape them. */
  readonly thread?: {
    readonly id?: string;
    readonly node_id?: string;
    readonly path?: string;
    readonly line?: number | null;
    readonly comments?: readonly {
      readonly id: number;
      readonly user: User;
      readonly body: string;
      readonly created_at?: string;
    }[];
  };
  readonly check_suite?: {
    readonly id: number;
    readonly head_sha: string;
    readonly status: string;
    readonly conclusion: string | null;
    readonly updated_at: string;
    readonly pull_requests: readonly { readonly number: number; readonly head: { readonly ref: string } }[];
    /** Present only on some deliveries; the per-check detail when it is, one event per suite otherwise. */
    readonly check_runs?: readonly {
      readonly name: string;
      readonly status: string;
      readonly conclusion: string | null;
      readonly details_url?: string | null;
      readonly html_url?: string | null;
    }[];
  };
};

/**
 * Turns a GitHub webhook into our events; none for what we do not report. Ids come from GitHub's own ids, so a webhook
 * that is delivered again gives the same event.
 */
export const toEvents = (type: string, payload: GithubPayload, { bot, trusted }: GithubLogins): WinstonEvent[] => {
  const { repository, pull_request: pull, issue, comment, review, check_suite: suite } = payload;
  if (!repository) return [];
  const repo = repository.full_name;
  const event = (
    id: string,
    name: string,
    time: string,
    pr: { number: number; title?: string; branch?: string },
    data: Record<string, unknown>,
  ): WinstonEvent => ({
    // Prefixed with the repo, as PR numbers are not unique across repos.
    id: `${repo}:${id}`,
    source: "github",
    type: `github.pr.${name}`,
    time,
    data: { pr: { repo, url: `https://github.com/${repo}/pull/${pr.number}`, ...pr }, ...data } as WinstonEvent["data"],
  });

  // The trust boundary, for everything below: only Winston's PRs, and only what the trusted login wrote.
  const subject = pull ?? (issue?.pull_request ? issue : undefined);
  const written = comment ?? review;
  if (subject && subject.user.login !== bot) return [];
  if (written && written.user.login !== trusted) return [];
  const pr = subject && { number: subject.number, title: subject.title, branch: pull?.head.ref };

  switch (`${type}.${payload.action}`) {
    case "issue_comment.created": {
      if (!pr || !comment) return [];
      const data = { author: comment.user.login, body: comment.body };
      return [event(`comment:${comment.id}`, "comment", comment.created_at, pr, data)];
    }
    case "pull_request_review.submitted": {
      if (!pr || !review) return [];
      const data = {
        author: review.user.login,
        state: review.state.toLowerCase(),
        body: review.body ?? "",
        url: review.html_url ?? null,
      };
      return [event(`review:${review.id}`, "review", review.submitted_at, pr, data)];
    }
    case "pull_request_review_comment.created": {
      if (!pr || !comment) return [];
      const data = {
        author: comment.user.login,
        body: comment.body,
        path: comment.path,
        line: comment.line ?? null,
        inReplyTo: comment.in_reply_to_id ?? null,
      };
      return [event(`review_comment:${comment.id}`, "review_comment", comment.created_at, pr, data)];
    }
    case "check_suite.completed": {
      // The payload does not say whose PR it is, only who pushed the commit or started the rerun.
      const startedBy = payload.sender?.login;
      if (!suite || (startedBy !== bot && startedBy !== trusted)) return [];
      const { id, updated_at: time, head_sha: sha, status, conclusion } = suite;
      // A skipped check is not a pass: GitHub reports `skipped` for jobs a `needs` gate kept from running, such as
      // deploy off `main`. `neutral` likewise says nothing about the change.
      const checks = (suite.check_runs ?? []).map((run) => ({
        name: run.name,
        status: run.status,
        conclusion: run.conclusion,
        url: run.html_url ?? run.details_url ?? null,
      }));
      const data = {
        sha,
        status,
        conclusion,
        ...(checks.length > 0 ? { checks } : {}),
      };
      // The time tells a rerun, which keeps the suite's id, from the first run.
      return suite.pull_requests.map(({ number, head }) =>
        event(`checks:${id}:${number}:${time}`, "checks", time, { number, branch: head.ref }, data),
      );
    }
    case "pull_request.opened":
    case "pull_request.reopened":
    case "pull_request.ready_for_review":
    case "pull_request.converted_to_draft":
    case "pull_request.synchronize": {
      if (!pull || !pr) return [];
      const action = payload.action ?? "";
      const name = LIFECYCLE_NAMES[action];
      if (!name) return [];
      // Everything but `opened` is a move inside the PR's life, so its time keeps it apart from the next one.
      const moved = action !== "opened";
      const id = moved ? `${action}:${pull.number}:${pull.updated_at ?? ""}` : `opened:${pull.number}`;
      // The new head is what a review and CI then talk about, so it goes on the event that moved it.
      const data = action === "synchronize" ? { after: pull.head.sha ?? null } : { draft: pull.draft ?? false };
      const when = pull.updated_at ?? "";
      const events = [event(id, name, when, pr, data)];
      // Tells Winston to rebase before a merge is tried. `null` means GitHub has not worked it out yet, which is common
      // right after a push; then nothing is reported, and a failed merge says so later.
      if (pull.mergeable === false) {
        const conflict = { state: pull.mergeable_state ?? "dirty", base: pull.base?.ref ?? null };
        events.push(event(`conflict:${pull.number}:${pull.head.sha ?? ""}`, "conflict", when, pr, conflict));
      }
      return events;
    }
    case "pull_request.closed":
      if (!pull || !pr) return [];
      return [
        event(`closed:${pull.number}`, "closed", pull.closed_at ?? "", pr, {
          merged: pull.merged ?? false,
          mergedAt: pull.merged_at ?? null,
          mergeCommit: pull.merge_commit_sha ?? null,
        }),
      ];
    case "pull_request_review_thread.resolved":
    case "pull_request_review_thread.unresolved": {
      if (!pr) return [];
      const { thread } = payload;
      if (!thread) return [];
      // The root comment is the first in the thread; replies follow and are not repeated here.
      const [root] = thread.comments ?? [];
      if (root && root.user.login !== trusted) return [];
      const resolved = payload.action === "resolved";
      const id = thread.id ?? thread.node_id ?? "";
      return [
        event(`review_thread:${id}:${payload.action}`, "review_thread", root?.created_at ?? "", pr, {
          id,
          resolved,
          path: thread.path ?? null,
          line: thread.line ?? null,
          body: root?.body ?? "",
          by: payload.sender?.login ?? null,
        }),
      ];
    }
    // Where a push goes from here is decided by the caller, which knows the run's branch: a push to `main` is a
    // deploy, a push to a PR's branch tells it what it now holds.
    default:
      return [];
  }
};

/**
 * Events for a push: `github.push` for a branch, with the new head and the commits the push brought. Truncated pushes
 * report `commits` as given, which GitHub caps.
 */
export const pushEvent = (
  payload: Pick<GithubPayload, "repository" | "ref" | "before" | "after" | "commits" | "head_commit" | "sender">,
): WinstonEvent[] => {
  const repo = payload.repository?.full_name;
  const ref = payload.ref ?? "";
  const branch = branchOf(ref);
  if (!repo || !branch) return [];
  const after = payload.after ?? "";
  // A push that GitHub lists no commits for (its first page empty, or a truncated payload) still has a head.
  const head = payload.head_commit ?? undefined;
  const commits = payload.commits?.length ? payload.commits : head ? [head] : [];
  const time = commits.at(-1)?.timestamp ?? new Date().toISOString();
  return [
    {
      // `before`+`after` identify the push; a forced push to the same position is still a different history.
      id: `${repo}:push:${payload.before ?? ""}:${after}`,
      source: "github",
      type: "github.push",
      // The event schema needs a time; a payload without one is still good news for the branch.
      time,
      data: {
        repo,
        branch,
        before: payload.before ?? null,
        after,
        commits: commits.map(({ id, message, timestamp }) => ({
          id: id ?? "",
          message: message?.split("\n")[0] ?? "",
          time: timestamp ?? "",
        })),
        author: payload.sender?.login ?? null,
      },
    },
  ];
};

type User = { readonly login: string };

type Pull = {
  readonly number: number;
  readonly title: string;
  readonly user: User;
  readonly head: { readonly ref: string; readonly sha?: string };
  readonly merged?: boolean;
  readonly draft?: boolean;
  readonly base?: { readonly ref?: string };
  /** Whether it merges into its base; `null` while GitHub has not worked it out, which a fresh push often is not. */
  readonly mergeable?: boolean | null;
  /** `clean`, `dirty` (conflicts), `blocked`, `behind`, `unstable`, `unknown`. */
  readonly mergeable_state?: string;
  readonly updated_at?: string;
  readonly merged_at?: string | null;
  readonly merge_commit_sha?: string | null;
  readonly closed_at?: string | null;
};

type Comment = { readonly id: number; readonly user: User; readonly body: string; readonly created_at: string };

type GithubLogins = {
  /** The App's own login; only its PRs are reported. */
  readonly bot: string;
  /** The one other user whose actions are reported. Anyone else's text could be a prompt injection. */
  readonly trusted: string;
};

/** The branch a ref points at, `main` for `refs/heads/main`; undefined for tags. */
const branchOf = (ref: string): string | undefined =>
  ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined;
