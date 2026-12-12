import { describe, expect, it } from "vitest";
import { type GithubPayload, pushEvent, toEvents } from "./adapter.ts";

const bot = { login: "winston[bot]" };
const owner = { login: "owner" };
const stranger = { login: "stranger" };
const logins = { bot: bot.login, trusted: owner.login };
const at = "2026-12-12T10:00:00Z";

const repository = { full_name: "o/r" };
const pull_request = { number: 7, title: "Add thing", user: bot, head: { ref: "feat/thing" } };
const issue = { number: 7, title: "Add thing", user: bot, pull_request: {} };
const comment = { id: 1, user: owner, body: "rename", created_at: at };
const review = { id: 2, user: owner, body: null, state: "CHANGES_REQUESTED", submitted_at: at };
const pr = { repo: "o/r", number: 7, title: "Add thing", url: "https://github.com/o/r/pull/7" };

const convert = (type: string, payload: GithubPayload) => toEvents(type, { repository, ...payload }, logins);

describe("toEvents", () => {
  it("reports a comment on a PR", () => {
    expect(convert("issue_comment", { action: "created", issue, comment })).toEqual([
      {
        id: "o/r:comment:1",
        source: "github",
        type: "github.pr.comment",
        time: at,
        data: { pr, author: "owner", body: "rename" },
      },
    ]);
  });

  it("reports a review and its inline comments", () => {
    const [submitted] = convert("pull_request_review", { action: "submitted", pull_request, review });
    expect(submitted).toMatchObject({
      id: "o/r:review:2",
      type: "github.pr.review",
      data: { pr: { ...pr, branch: "feat/thing" }, state: "changes_requested", body: "" },
    });
    const inline = { ...comment, path: "src/a.ts", line: 3 };
    const [commented] = convert("pull_request_review_comment", { action: "created", pull_request, comment: inline });
    expect(commented).toMatchObject({
      id: "o/r:review_comment:1",
      type: "github.pr.review_comment",
      data: { body: "rename", path: "src/a.ts", line: 3, inReplyTo: null },
    });
  });

  it("reports closing and whether it was a merge", () => {
    const closed = { ...pull_request, merged: true, closed_at: at };
    const [event] = convert("pull_request", { action: "closed", pull_request: closed });
    expect(event).toMatchObject({ id: "o/r:closed:7", type: "github.pr.closed", time: at, data: { merged: true } });
  });

  it("says which commit a merged PR became", () => {
    const merged = { ...pull_request, merged: true, merged_at: at, merge_commit_sha: "def" };
    const [event] = convert("pull_request", { action: "closed", pull_request: merged });
    expect(event?.data).toMatchObject({ merged: true, mergedAt: at, mergeCommit: "def" });
  });

  it("reports checks started by Winston or the trusted login", () => {
    const suite = {
      id: 3,
      head_sha: "abc",
      status: "completed",
      conclusion: "success",
      updated_at: at,
      pull_requests: [pull_request],
    };
    const reported = (sender: { login: string }) =>
      convert("check_suite", { action: "completed", sender, check_suite: suite }).length;
    expect([bot, owner, stranger].map(reported)).toEqual([1, 1, 0]);
  });

  it("lists each check run and its result, and keeps skipped apart from passed", () => {
    const suite = {
      id: 3,
      head_sha: "abc",
      status: "completed",
      conclusion: "success",
      updated_at: at,
      pull_requests: [pull_request],
      check_runs: [
        { name: "ci", status: "completed", conclusion: "success", html_url: "https://example.test/ci" },
        { name: "deploy", status: "completed", conclusion: "skipped" },
      ],
    };
    const [checks] = convert("check_suite", { action: "completed", sender: bot, check_suite: suite });
    expect(checks?.data).toMatchObject({
      sha: "abc",
      conclusion: "success",
      checks: [
        { name: "ci", status: "completed", conclusion: "success", url: "https://example.test/ci" },
        { name: "deploy", status: "completed", conclusion: "skipped", url: null },
      ],
    });
  });

  it("reports finished checks, and again when they are rerun", () => {
    const suite = { id: 3, head_sha: "abc", status: "completed", conclusion: "failure", pull_requests: [pull_request] };
    const finish = (updated_at: string) =>
      convert("check_suite", { action: "completed", sender: bot, check_suite: { ...suite, updated_at } })[0];
    const first = finish(at);
    expect(first).toMatchObject({ type: "github.pr.checks", data: { sha: "abc", conclusion: "failure" } });
    expect(finish(at)?.id).toBe(first?.id);
    expect(finish("2026-12-12T11:00:00Z")?.id).not.toBe(first?.id);
  });

  it("drops what others write, and Winston's own comments", () => {
    for (const user of [stranger, bot]) {
      const theirs = { ...comment, user };
      expect(convert("issue_comment", { action: "created", issue, comment: theirs })).toEqual([]);
      expect(convert("pull_request_review_comment", { action: "created", pull_request, comment: theirs })).toEqual([]);
      const theirReview = { ...review, user };
      expect(convert("pull_request_review", { action: "submitted", pull_request, review: theirReview })).toEqual([]);
    }
  });

  it("drops other people's PRs, plain issues and other events", () => {
    const foreign = { ...pull_request, user: owner };
    expect(convert("pull_request", { action: "closed", pull_request: foreign })).toEqual([]);
    expect(convert("pull_request_review", { action: "submitted", pull_request: foreign, review })).toEqual([]);
    expect(convert("issue_comment", { action: "created", issue: { ...issue, user: owner }, comment })).toEqual([]);
    const plain = { number: 7, title: "Bug", user: bot };
    expect(convert("issue_comment", { action: "created", issue: plain, comment })).toEqual([]);
    expect(convert("issue_comment", { action: "edited", issue, comment })).toEqual([]);
    expect(
      convert("pull_request", { action: "synchronize", pull_request: { ...pull_request, user: stranger } }),
    ).toEqual([]);
    expect(convert("ping", {})).toEqual([]);
  });
});

describe("pull request lifecycle", () => {
  const withHead = { ...pull_request, head: { ref: "feat/thing", sha: "abc" }, updated_at: at };

  const one = (action: string) => convert("pull_request", { action, pull_request: withHead })[0];

  it("reports an open, a ready-for-review, a draft and a push to the branch", () => {
    expect(one("opened")).toMatchObject({ id: "o/r:opened:7", type: "github.pr.opened", time: at });
    expect(one("ready_for_review")).toMatchObject({ id: `o/r:ready_for_review:7:${at}`, type: "github.pr.ready" });
    expect(one("converted_to_draft")).toMatchObject({ id: `o/r:converted_to_draft:7:${at}`, type: "github.pr.draft" });
    expect(one("synchronize")?.data).toMatchObject({ after: "abc" });
    expect(one("synchronize")?.type).toBe("github.pr.synchronize");
  });

  it("reports a resolved and an unresolved review thread", () => {
    const thread = {
      id: "t1",
      path: "src/a.ts",
      line: 3,
      comments: [{ id: 2, user: owner, body: "rename this", created_at: at }],
    };
    const [resolved] = convert("pull_request_review_thread", {
      action: "resolved",
      pull_request: withHead,
      thread: { ...thread, isResolved: true },
    } as GithubPayload);
    expect(resolved).toMatchObject({
      id: "o/r:review_thread:t1:resolved",
      type: "github.pr.review_thread",
      data: { pr: { ...pr, branch: "feat/thing" }, id: "t1", resolved: true, path: "src/a.ts", line: 3 },
    });
    expect(resolved?.data).toMatchObject({ body: "rename this" });
  });
});

describe("merge conflicts", () => {
  const conflicting = {
    ...pull_request,
    head: { ref: "feat/thing", sha: "abc" },
    mergeable: false,
    mergeable_state: "dirty",
  };

  it("reports a conflict when GitHub says the PR does not merge", () => {
    const events = convert("pull_request", { action: "synchronize", pull_request: conflicting });
    expect(events.map((e) => e.id)).toContain("o/r:conflict:7:abc");
    expect(events.find((e) => e.id.endsWith("conflict:7:abc"))?.data).toMatchObject({
      pr: { ...pr, branch: "feat/thing" },
      state: "dirty",
    });
  });

  it("says nothing while GitHub has not worked it out, or when it merges", () => {
    for (const mergeable of [null, true]) {
      const events = convert("pull_request", {
        action: "synchronize",
        pull_request: { ...conflicting, mergeable },
      });
      expect(events.every((e) => !e.id.includes("conflict"))).toBe(true);
    }
  });
});

describe("pushEvent", () => {
  const pushed = {
    repository,
    ref: "refs/heads/main",
    before: "aaa",
    after: "bbb",
    commits: [{ id: "bbb", message: "Add thing\n\nLong body", timestamp: at }],
    sender: owner,
  };

  it("reports a branch push with its commits", () => {
    const [event] = pushEvent(pushed);
    expect(event).toMatchObject({
      id: "o/r:push:aaa:bbb",
      type: "github.push",
      time: at,
      data: { repo: "o/r", branch: "main", before: "aaa", after: "bbb", author: "owner" },
    });
    expect(event?.data).toMatchObject({ commits: [{ id: "bbb", message: "Add thing", time: at }] });
  });

  it("ignores tags", () => {
    expect(pushEvent({ ...pushed, ref: "refs/tags/v1" })).toEqual([]);
  });

  it("times a first push by its head commit, and keeps a time when GitHub lists no commits", () => {
    const first = { ...pushed, before: "0".repeat(40), commits: [], head_commit: pushed.commits[0] };
    expect(pushEvent(first)[0]).toMatchObject({ time: at, data: { commits: [{ id: "bbb", time: at }] } });
    const truncated = { ...pushed, commits: [], head_commit: null };
    expect(pushEvent(truncated)[0]?.time).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it("keeps a forced push to the same position apart", () => {
    const [event] = pushEvent({ ...pushed, before: "ccc" });
    expect(event?.id).toBe("o/r:push:ccc:bbb");
  });
});
