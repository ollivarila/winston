import type { WinstonEvent } from "../../shared/events.ts";

type User = { readonly login: string };
type Pull = {
  readonly number: number;
  readonly title: string;
  readonly user: User;
  readonly head: { readonly ref: string };
  readonly merged?: boolean;
  readonly draft?: boolean;
  readonly closed_at?: string | null;
};
type Comment = { readonly id: number; readonly user: User; readonly body: string; readonly created_at: string };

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
  readonly commits?: readonly { readonly id: string; readonly message: string; readonly timestamp: string }[];
  readonly deployment_status?: {
    readonly state: string;
    readonly environment: string;
    readonly environment_url?: string | null;
    readonly created_at: string;
  };
  readonly review?: {
    readonly id: number;
    readonly user: User;
    readonly body: string | null;
    readonly state: string;
    readonly submitted_at: string;
  };
  readonly check_suite?: {
    readonly id: number;
    readonly head_sha: string;
    readonly conclusion: string | null;
    readonly updated_at: string;
    readonly pull_requests: readonly { readonly number: number; readonly head: { readonly ref: string } }[];
  };
};

export type GithubLogins = {
  /** The App's own login; only its PRs are reported. */
  readonly bot: string;
  /** The one other user whose actions are reported. Anyone else's text could be a prompt injection. */
  readonly trusted: string;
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
      const data = { author: review.user.login, state: review.state.toLowerCase(), body: review.body ?? "" };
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
      const { id, updated_at: time, head_sha: sha, conclusion } = suite;
      // The time tells a rerun, which keeps the suite's id, from the first run.
      return suite.pull_requests.map(({ number, head }) =>
        event(`checks:${id}:${number}:${time}`, "checks", time, { number, branch: head.ref }, { sha, conclusion }),
      );
    }
    case "pull_request.closed":
      if (!pull || !pr) return [];
      return [event(`closed:${pull.number}`, "closed", pull.closed_at ?? "", pr, { merged: pull.merged ?? false })];
    // Where a push goes from here is decided by the caller, which knows the run's branch: a push to `main` is a
    // deploy, a push to a PR's branch tells it what it now holds.
    default:
      return [];
  }
};

/** The branch a ref points at, `main` for `refs/heads/main`; undefined for tags. */
const branchOf = (ref: string): string | undefined =>
  ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : undefined;

/**
 * Events for a push: `github.push` for a branch, with the new head and the commits the push brought. Truncated pushes
 * report `commits` as given, which GitHub caps.
 */
export const pushEvent = (
  payload: Pick<GithubPayload, "repository" | "ref" | "before" | "after" | "commits" | "sender">,
): WinstonEvent[] => {
  const repo = payload.repository?.full_name;
  const ref = payload.ref ?? "";
  const branch = branchOf(ref);
  if (!repo || !branch) return [];
  const after = payload.after ?? "";
  return [
    {
      // `before`+`after` identify the push; a forced push to the same position is still a different history.
      id: `${repo}:push:${payload.before ?? ""}:${after}`,
      source: "github",
      type: "github.push",
      time: payload.commits?.at(-1)?.timestamp ?? "",
      data: {
        repo,
        branch,
        before: payload.before ?? null,
        after,
        commits: (payload.commits ?? []).map(({ id, message, timestamp }) => ({
          id,
          message: message.split("\n")[0] ?? "",
          time: timestamp,
        })),
        author: payload.sender?.login ?? null,
      },
    },
  ];
};
