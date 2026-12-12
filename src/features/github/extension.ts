import { defineExtension, type Extension, section } from "@earendil-works/pi-durable";
import { type BashPrepare, createBashTool } from "@earendil-works/pi-durable/tools";
import { log } from "../../shared/log.ts";
import type { TokenCache } from "./client.ts";

/**
 * Bash `prepare` hook: gives every bash command a fresh installation token, as `GH_TOKEN` for `gh` and through a git
 * credential helper for HTTPS pushes. Nothing is written in the sandbox. If minting fails the command runs
 * unauthenticated.
 */
const githubBashPrepare =
  (tokens: Pick<TokenCache, "get">): BashPrepare =>
  async (execution) => {
    try {
      Object.assign(execution.env, githubEnv(await tokens.get()));
    } catch (error) {
      log.error("github.token_failed", { error });
    }
  };

/** Env for one command: the token plus a git config entry (via GIT_CONFIG_*) that serves it as HTTPS credentials. */
const githubEnv = (token: string): Record<string, string> => ({
  GH_TOKEN: token,
  GIT_CONFIG_COUNT: "1",
  GIT_CONFIG_KEY_0: "credential.https://github.com.helper",
  GIT_CONFIG_VALUE_0: '!f() { echo username=x-access-token; echo "password=$GH_TOKEN"; }; f',
});

const PROMPT = `You have a GitHub identity: a GitHub App. git (over HTTPS) and gh are already authenticated as it for every repo the App is installed on; list them with \`gh api /installation/repositories --jq '.repositories[].full_name'\`.

To change a repo, work through a pull request:

- Clone it into your workspace if it is not there yet. Before new work, fetch and branch off the default branch.
- Always read the repo's AGENTS.md (or CLAUDE.md) before changing code, also in a clone you already have, and follow it. It is not loaded for you.
- Branch names: a prefix (feat, fix, chore, docs, maintenance) and a kebab-case summary, e.g. feat/github-labels. Commit messages: short and capitalized, e.g. "Add label tool".
- Push the branch and open the PR with \`gh pr create\`. If the repo has a PR template (e.g. .github/pull_request_template.md), write the description by it. To update a PR, push more commits to its branch.
- Never merge a PR, also not your own: the owner reviews and merges. Never approve PRs.
- Never push to the default branch and never force-push. Never reopen a closed PR unless asked.
- Never commit environment details (IPs, domains, ports, usernames, keys, absolute paths, personal info), above all in public repos.
- Never print GH_TOKEN or other credentials.
- You may lack a repo's toolchain here; rely on its CI, whose result arrives as a github.pr.checks event.

github.* events report reviews, comments, CI results and closing of your PRs; data.pr.repo says which repo. Act on review feedback by pushing fixes, and reply with \`gh pr comment\` when useful. Changes to .github/workflows are rejected on push; if a task needs one, tell the owner instead.`;

/**
 * The GitHub prompt, and a bash tool whose commands are authenticated as the App; it replaces CodingTools' bash when
 * installed after it. `sourceRepo`: the `owner/name` of Winston's own source, when he should know where it lives.
 */
export const createGithubExtension = (tokens: Pick<TokenCache, "get">, sourceRepo: string | undefined): Extension =>
  defineExtension({
    name: "github",
    tools: [createBashTool({ prepare: githubBashPrepare(tokens) })],
    sections: [
      section("github", () => PROMPT),
      section("source", () =>
        sourceRepo
          ? `Your own source code is the GitHub repo ${sourceRepo}. You can change yourself through pull requests on it like on any other repo; the owner reviews, merges and deploys.`
          : undefined,
      ),
    ],
  });
