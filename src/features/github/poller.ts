import type { EventPublisher, WinstonEvent } from "../../shared/events.ts";
import { log } from "../../shared/log.ts";
import { type Github, GithubError } from "./client.ts";
import type { GithubConfig } from "./config.ts";

// Subsets of the GitHub REST shapes the poller reads.
type User = {
  readonly login: string;
};
export type Pull = {
  readonly number: number;
  readonly title: string;
  readonly state: "open" | "closed";
  readonly merged_at: string | null;
  readonly closed_at: string | null;
  readonly html_url: string;
  readonly user: User;
  readonly head: { readonly ref: string; readonly sha: string };
  readonly base: { readonly repo: { readonly full_name: string } };
};
type IssueComment = {
  readonly id: number;
  readonly user: User;
  readonly body: string;
  readonly created_at: string;
};
type Review = {
  readonly id: number;
  readonly user: User;
  readonly body: string;
  readonly state: string;
  readonly submitted_at?: string;
};
type ReviewComment = {
  readonly id: number;
  readonly user: User;
  readonly body: string;
  readonly path: string;
  readonly line: number | null;
  readonly in_reply_to_id?: number;
  readonly created_at: string;
};
export type CheckRun = {
  readonly name: string;
  readonly status: string;
  readonly conclusion: string | null;
  readonly completed_at: string | null;
  readonly html_url: string;
};

/** Everything the poller fetched about one PR. */
export type PullSnapshot = {
  readonly pull: Pull;
  readonly comments: readonly IssueComment[];
  readonly reviews: readonly Review[];
  readonly reviewComments: readonly ReviewComment[];
  readonly checkRuns: readonly CheckRun[];
};

/**
 * Security bots whose reviews arrive without an author login. They are trusted by name because they are GitHub Apps the
 * repo owner enabled, not accounts a stranger can post as.
 */
const SECURITY_BOT_LOGINS = new Set(["copilot-pull-request-reviewer", "github-code-scanning"]);

/**
 * The events a PR's current state implies. Stateless: the same snapshot gives the same events with the same ids, so
 * callers skip ids they already published. Comments and reviews count only from `trustedLogin`, and reviews from the
 * security bots above; bots get no other events.
 */
export const pullEvents = (
  { pull, comments, reviews, reviewComments, checkRuns }: PullSnapshot,
  trustedLogin: string,
): WinstonEvent[] => {
  const repo = pull.base.repo.full_name;
  const pr = { repo, number: pull.number, title: pull.title, branch: pull.head.ref, url: pull.html_url };
  const trusted = (user: User) => user.login === trustedLogin;
  // Ids are prefixed with the repo: GitHub ids are global, but SHAs and PR numbers are not.
  const event = (id: string, type: string, time: string, data: Record<string, unknown>): WinstonEvent => ({
    id: `${repo}:${id}`,
    source: "github",
    type,
    time,
    data: { pr, ...data } as WinstonEvent["data"],
  });
  const events: WinstonEvent[] = [];

  for (const c of comments.filter((item) => trusted(item.user))) {
    events.push(event(`comment:${c.id}`, "github.pr.comment", c.created_at, { author: c.user.login, body: c.body }));
  }
  // PENDING reviews are drafts the author has not submitted.
  const reviewers = (item: Review) => trusted(item.user) || SECURITY_BOT_LOGINS.has(item.user.login);
  for (const r of reviews.filter((item) => reviewers(item) && item.state !== "PENDING")) {
    if (!r.submitted_at) continue;
    events.push(
      event(`review:${r.id}`, "github.pr.review", r.submitted_at, {
        author: r.user.login,
        state: r.state.toLowerCase(),
        body: r.body,
      }),
    );
  }
  for (const c of reviewComments.filter((item) => trusted(item.user))) {
    events.push(
      event(`review_comment:${c.id}`, "github.pr.review_comment", c.created_at, {
        author: c.user.login,
        body: c.body,
        path: c.path,
        line: c.line,
        inReplyTo: c.in_reply_to_id ?? null,
      }),
    );
  }
  if (checkRuns.length > 0 && checkRuns.every((run) => run.status === "completed")) {
    const time = checkRuns
      .map((run) => run.completed_at ?? "")
      .toSorted()
      .at(-1);
    events.push(
      event(`checks:${pull.head.sha}`, "github.pr.checks", time ?? "", {
        sha: pull.head.sha,
        checks: checkRuns.map((run) => ({ name: run.name, conclusion: run.conclusion, url: run.html_url })),
      }),
    );
  }
  if (pull.state === "closed") {
    events.push(
      event(`closed:${pull.number}`, "github.pr.closed", pull.closed_at ?? new Date().toISOString(), {
        merged: pull.merged_at !== null,
      }),
    );
  }
  return events;
};

const REPOS_REFRESH_MS = 10 * 60_000;

/** Epoch ms when a rate limit resets, if `error` is GitHub rate limiting. */
const rateLimitReset = (error: unknown): number | undefined =>
  error instanceof GithubError ? error.rateLimitResetAt : undefined;

/**
 * Producer: polls the App's open PRs (and ones that just closed) in the configured repos, or every repo of the
 * installation, and publishes their events. Published ids are kept in memory; after a restart everything is published
 * again and the gateway drops what it already admitted. Disposing stops polling.
 */
export const startGithubPoller = (
  github: Github,
  publisher: EventPublisher,
  { trustedLogin, pollRepos: configuredRepos }: Pick<GithubConfig, "trustedLogin" | "pollRepos">,
  intervalMs = 60_000,
): Disposable => {
  const published = new Set<string>();
  /** Open PRs seen last tick, by repo, so their closing is noticed. */
  let tracked = new Map<string, Set<number>>();
  let repos: { list: readonly string[]; at: number } | undefined;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;

  const pollRepos = async (): Promise<readonly string[]> => {
    if (configuredRepos) return configuredRepos;
    if (!repos || Date.now() - repos.at > REPOS_REFRESH_MS) {
      repos = { list: await github.installationRepos(), at: Date.now() };
    }
    return repos.list;
  };

  const snapshot = async (repo: string, pull: Pull): Promise<PullSnapshot> => {
    const base = `/repos/${repo}`;
    const n = pull.number;
    // Checks of a head commit are reported once; skip refetching them until a new commit is pushed.
    const checksDone = published.has(`${repo}:checks:${pull.head.sha}`);
    const [comments, reviews, reviewComments, checkRuns] = await Promise.all([
      github.get<IssueComment[]>(`${base}/issues/${n}/comments?per_page=100`),
      github.get<Review[]>(`${base}/pulls/${n}/reviews?per_page=100`),
      github.get<ReviewComment[]>(`${base}/pulls/${n}/comments?per_page=100`),
      checksDone
        ? []
        : github
            .get<{ check_runs: CheckRun[] }>(`${base}/commits/${pull.head.sha}/check-runs?per_page=100`)
            .then((checks) => checks.check_runs),
    ]);
    return { pull, comments, reviews, reviewComments, checkRuns };
  };

  const pollRepo = async (repo: string, bot: string): Promise<Set<number>> => {
    const open = (await github.get<Pull[]>(`/repos/${repo}/pulls?state=open&per_page=100`)).filter(
      (pull) => pull.user.login === bot,
    );
    const openNumbers = new Set(open.map((pull) => pull.number));
    const gone = await Promise.all(
      [...(tracked.get(repo) ?? [])]
        .filter((n) => !openNumbers.has(n))
        .map((n) => github.get<Pull>(`/repos/${repo}/pulls/${n}`)),
    );
    // Fetch all PRs at once, then publish in order.
    const snapshots = await Promise.all([...open, ...gone].map((pull) => snapshot(repo, pull)));
    for (const pullSnapshot of snapshots) {
      for (const event of pullEvents(pullSnapshot, trustedLogin)) {
        if (published.has(event.id)) continue;
        try {
          await publisher.publish(event);
          published.add(event.id);
        } catch (error) {
          log.error("github.publish_failed", { eventId: event.id, error });
        }
      }
    }
    return openNumbers;
  };

  const tick = async () => {
    const bot = await github.botLogin();
    const next = new Map<string, Set<number>>();
    for (const repo of await pollRepos()) {
      try {
        next.set(repo, await pollRepo(repo, bot));
      } catch (error) {
        // One bad repo (e.g. not in the installation) must not stop the others; rate limits stop the tick.
        if (rateLimitReset(error)) throw error;
        log.error("github.repo_poll_failed", { repo, error });
        const previous = tracked.get(repo);
        if (previous) next.set(repo, previous);
      }
    }
    tracked = next;
  };

  const loop = async () => {
    let delay = intervalMs;
    try {
      await tick();
    } catch (error) {
      log.error("github.poll_failed", { error });
      const reset = rateLimitReset(error);
      if (reset) delay = Math.max(intervalMs, reset - Date.now());
    }
    if (!stopped) timer = setTimeout(loop, delay);
  };
  void loop();

  return {
    [Symbol.dispose]: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
};
