// One-time: pin the sandbox host's SSH key. Compare the fingerprints with `ssh-keygen -lf` on the host's
// /etc/ssh/ssh_host_*_key.pub before accepting.
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { createInterface } from "node:readline/promises";
import { acceptHostKey, scanHostKey } from "@earendil-works/pi-env";
import { loadDataDir } from "../shared/data-dir.ts";
import { loadSandboxConfig } from "../features/sandbox/config.ts";

const { target: sandbox } = loadSandboxConfig(loadDataDir());

const { lines, fingerprints } = await scanHostKey(sandbox);
console.log(`Host keys of ${sandbox.host}:\n${fingerprints.map((f) => `  ${f}`).join("\n")}`);
const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question("Trust these keys? [y/N] ");
rl.close();
if (answer.trim().toLowerCase() !== "y") {
  console.log("Not trusted.");
  process.exit(1);
}
await mkdir(dirname(sandbox.knownHostsFile), { recursive: true, mode: 0o700 });
await acceptHostKey(sandbox, lines);
console.log(`Trusted, saved to ${sandbox.knownHostsFile}`);
