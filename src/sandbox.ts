import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { RemoteExecutionEnv, type SshTarget, sshConnection } from "@earendil-works/pi-env";

export type ToolEnv = {
  /** Builds the environment for one tool call. */
  readonly create: (cwd: string | undefined) => ExecutionEnv;
  readonly close: () => Promise<void>;
};

/**
 * Where tools run. With a sandbox target, a pi-env daemon started over SSH as the sandbox user, so tools never share
 * the harness's UID, files or environment. Without one, in-process (dev only).
 */
export const openToolEnv = (workspace: string, sandbox: SshTarget | undefined): ToolEnv => {
  if (!sandbox) {
    return { create: (cwd) => new NodeExecutionEnv({ cwd: cwd ?? workspace }), close: async () => {} };
  }
  // Lazy: connects on the first tool call; a failure is that call's error and the next one retries.
  const { connection } = sshConnection(sandbox);
  return {
    create: (cwd) => new RemoteExecutionEnv({ connection, id: "pi-env:winston-sandbox", cwd: cwd ?? workspace }),
    close: () => connection.close(),
  };
};
