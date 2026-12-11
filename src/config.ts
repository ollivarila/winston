import { join, resolve } from "node:path";
import type { SshTarget } from "@earendil-works/pi-env";

export type Config = {
  readonly dataDir: string;
  readonly workspace: string;
  readonly model: string;
  /** Tools run as another user over SSH when set; otherwise in this process's user (dev only). */
  readonly sandbox?: SshTarget;
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const dataDir = resolve(env.WINSTON_DATA_DIR ?? "data");
  const model = env.WINSTON_MODEL ?? "deepseek/deepseek-v4.1-flash-1017";
  const host = env.WINSTON_SANDBOX_HOST;
  if (!host) {
    return { dataDir, model, workspace: resolve(env.WINSTON_WORKSPACE ?? `${dataDir}/workspace`) };
  }
  // The workspace is a path on the sandbox side, so it has no local default.
  const workspace = env.WINSTON_WORKSPACE;
  if (!workspace) throw new Error("WINSTON_WORKSPACE is required with WINSTON_SANDBOX_HOST");
  const sshDir = join(dataDir, "ssh");
  return {
    dataDir,
    model,
    workspace,
    sandbox: {
      host,
      user: env.WINSTON_SANDBOX_USER,
      port: env.WINSTON_SANDBOX_PORT ? Number(env.WINSTON_SANDBOX_PORT) : undefined,
      identityFile: env.WINSTON_SANDBOX_KEY ?? join(sshDir, "id_ed25519"),
      knownHostsFile: join(sshDir, "known_hosts"),
      hostKeyAlias: "winston-sandbox",
    },
  };
};
