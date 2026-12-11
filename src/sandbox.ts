import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { RemoteExecutionEnv, type SshTarget, sshConnection } from "@earendil-works/pi-env";

export type ToolEnv = {
  /** Builds the environment for one tool call. */
  readonly create: (cwd: string | undefined) => ExecutionEnv;
  readonly close: () => Promise<void>;
};

/**
 * Where tools run: a pi-env daemon started over SSH as the sandbox user, so tools never share the harness's UID,
 * files or environment.
 */
export const openToolEnv = (workspace: string, sandbox: SshTarget): ToolEnv => {
  // Lazy: connects on the first tool call; a failure is that call's error and the next one retries.
  const { connection } = sshConnection(sandbox);
  return {
    create: (cwd) => new RemoteExecutionEnv({ connection, id: "pi-env:winston-sandbox", cwd: cwd ?? workspace }),
    close: () => connection.close(),
  };
};
