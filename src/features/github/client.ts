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

/** Who the App is, and tokens for its installation, which cover every repo the installation has. */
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
      throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
    }
    return response.json();
  }
}
