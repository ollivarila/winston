import { join, resolve } from "node:path";
import type { SshTarget } from "@earendil-works/pi-env";

export type Config = {
  readonly dataDir: string;
  readonly workspace: string;
  readonly model: string;
  /** Tools run as another user over SSH. */
  readonly sandbox: SshTarget;
};

export const loadConfig = (env: NodeJS.ProcessEnv = process.env): Config => {
  const dataDir = resolve(env.WINSTON_DATA_DIR ?? "data");
  const model = env.WINSTON_MODEL ?? "deepseek/deepseek-v4.1-flash-1017";
  const { WINSTON_SANDBOX_HOST: host, WINSTON_WORKSPACE: workspace } = env;
  // The workspace is a path on the sandbox side, so it has no local default.
  if (!host || !workspace) throw new Error("WINSTON_SANDBOX_HOST and WINSTON_WORKSPACE are required");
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
