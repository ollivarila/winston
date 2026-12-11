import { createSign } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { GithubConfig } from "./config.ts";

type GithubAuth = Pick<GithubConfig, "appId" | "privateKeyFile" | "installationId">;

export type Token = {
  readonly token: string;
  /** Epoch ms. */
  readonly expiresAt: number;
};

/** Hands out a cached token, minting a new one once it is within `marginMs` of expiring. Concurrent callers share a mint. */
export class TokenCache {
  private readonly mint: () => Promise<Token>;
  private readonly now: () => number;
  private readonly marginMs: number;
  private current: Token | undefined;
  private minting: Promise<Token> | undefined;

  constructor(mint: () => Promise<Token>, { now = Date.now, marginMs = 5 * 60_000 } = {}) {
    this.mint = mint;
    this.now = now;
    this.marginMs = marginMs;
  }

  async get(): Promise<string> {
    if (this.current && this.current.expiresAt - this.now() > this.marginMs) return this.current.token;
    this.minting ??= this.mint().finally(() => (this.minting = undefined));
    this.current = await this.minting;
    return this.current.token;
  }
}

const API = "https://api.github.com";

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

export class GithubError extends Error {
  readonly status: number;
  /** Epoch ms when the rate limit resets, when the response was rate limited. */
  readonly rateLimitResetAt: number | undefined;

  constructor(message: string, response: Response) {
    super(message);
    this.status = response.status;
    const reset = response.headers.get("x-ratelimit-reset");
    const limited = response.status === 429 || response.headers.get("x-ratelimit-remaining") === "0";
    this.rateLimitResetAt = limited && reset ? Number(reset) * 1000 : undefined;
  }
}

/** Minimal REST client authenticated as the App's installation; its token covers every repo the installation has. */
export class Github {
  private readonly config: GithubAuth;
  readonly tokens: TokenCache;
  private privateKey: string | undefined;
  private installationId: number | undefined;
  private cachedBotLogin: string | undefined;

  constructor(config: GithubAuth) {
    this.config = config;
    this.tokens = new TokenCache(() => this.mintInstallationToken());
  }

  /** The App's own login, e.g. `winston[bot]`. */
  async botLogin(): Promise<string> {
    if (!this.cachedBotLogin) {
      const app = (await this.request(`/app`, `Bearer ${await this.jwt()}`)) as { slug: string };
      this.cachedBotLogin = `${app.slug}[bot]`;
    }
    return this.cachedBotLogin;
  }

  /** GET an API path as the installation. */
  async get<T>(path: string): Promise<T> {
    return (await this.request(path, `Bearer ${await this.tokens.get()}`)) as T;
  }

  /** `owner/name` of every repo the installation can access. */
  async installationRepos(): Promise<string[]> {
    const page = await this.get<{ repositories: { full_name: string }[] }>(`/installation/repositories?per_page=100`);
    return page.repositories.map((repo) => repo.full_name);
  }

  private async mintInstallationToken(): Promise<Token> {
    const auth = `Bearer ${await this.jwt()}`;
    this.installationId ??= this.config.installationId ?? (await this.onlyInstallation(auth));
    const minted = (await this.request(`/app/installations/${this.installationId}/access_tokens`, auth, "POST")) as {
      token: string;
      expires_at: string;
    };
    return { token: minted.token, expiresAt: Date.parse(minted.expires_at) };
  }

  private async onlyInstallation(auth: string): Promise<number> {
    const installations = (await this.request(`/app/installations`, auth)) as { id: number }[];
    const [only] = installations;
    if (!only) throw new Error("App is not installed anywhere; install it on the repos winston may use");
    if (installations.length > 1) {
      throw new Error(`App has ${installations.length} installations; set GITHUB_INSTALLATION_ID`);
    }
    return only.id;
  }

  /** App JWT: valid 9 min, backdated 1 min for clock drift. */
  private async jwt(): Promise<string> {
    this.privateKey ??= await readFile(this.config.privateKeyFile, "utf8");
    const now = Math.floor(Date.now() / 1000);
    const unsigned = `${encode({ alg: "RS256", typ: "JWT" })}.${encode({ iat: now - 60, exp: now + 540, iss: this.config.appId })}`;
    const signature = createSign("RSA-SHA256").update(unsigned).sign(this.privateKey, "base64url");
    return `${unsigned}.${signature}`;
  }

  private async request(path: string, authorization: string, method = "GET"): Promise<unknown> {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        accept: "application/vnd.github+json",
        authorization,
        "x-github-api-version": "2022-11-28",
        "user-agent": "winston",
      },
    });
    if (!response.ok) {
      throw new GithubError(`${method} ${path}: ${response.status} ${await response.text()}`, response);
    }
    return response.json();
  }
}
