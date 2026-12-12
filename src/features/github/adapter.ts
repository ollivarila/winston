import type { WinstonEvent } from "../../shared/events.ts";

type User = { readonly login: string };
type Pull = {
  readonly number: number;
  readonly title: string;
  readonly user: User;
  readonly head: { readonly ref: string };
  readonly merged?: boolean;
  readonly merged_at?: string | null;
  readonly merge_commit_sha?: string | null;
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
  readonly review?: {
    readonly id: number;
    readonly user: User;
    readonly body: string | null;
    readonly state: string;
    readonly submitted_at: string;
    readonly html_url?: string | null;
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
    case "pull_request.closed":
      if (!pull || !pr) return [];
      return [
        event(`closed:${pull.number}`, "closed", pull.closed_at ?? "", pr, {
          merged: pull.merged ?? false,
          mergedAt: pull.merged_at ?? null,
          mergeCommit: pull.merge_commit_sha ?? null,
        }),
      ];
    default:
      return [];
  }
};
