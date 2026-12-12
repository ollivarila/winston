import { join } from "node:path";
import type { SshTarget } from "@earendil-works/pi-env";

export type SandboxConfig = {
  /** Tools run as another user over SSH. */
  readonly target: SshTarget;
  /** The agent's cwd, a path on the sandbox side. */
  readonly workspace: string;
  /** The agent's time zone, so tools read times as the agent does; undefined when the process has none of its own. */
  readonly timeZone?: string;
};

export const loadSandboxConfig = (dataDir: string, env: NodeJS.ProcessEnv = process.env): SandboxConfig => {
  const { WINSTON_SANDBOX_HOST: host, WINSTON_WORKSPACE: workspace } = env;
  // The workspace is a path on the sandbox side, so it has no local default.
  if (!host || !workspace) throw new Error("WINSTON_SANDBOX_HOST and WINSTON_WORKSPACE are required");
  const sshDir = join(dataDir, "ssh");
  return {
    workspace,
    timeZone: env.TZ,
    target: {
      host,
      user: env.WINSTON_SANDBOX_USER,
      port: env.WINSTON_SANDBOX_PORT ? Number(env.WINSTON_SANDBOX_PORT) : undefined,
      identityFile: env.WINSTON_SANDBOX_KEY ?? join(sshDir, "id_ed25519"),
      knownHostsFile: join(sshDir, "known_hosts"),
      hostKeyAlias: "winston-sandbox",
    },
  };
};
