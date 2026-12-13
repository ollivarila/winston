import { access, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Until the agent writes his own. Says nothing about the owner: what is particular to them belongs in the file. */
const DEFAULT_PROMPT = `Yes:
- Major world events: wars, disasters, elections, big political decisions
- Important news about Finland
- Vulnerabilities in widely used software that are exploited now or critical
- New AI models and other big releases from AI labs
- Central bank decisions and large market moves

No:
- Opinion, analysis, interviews, live blogs, sport, celebrities, lifestyle
- Small updates to a known story
- Routine company disclosures, single papers, ordinary CVEs`;

/** What decides which news reaches the agent, in plain words. He writes it, and the news reader reads it. */
export type NewsFilter = {
  read(): Promise<string>;
  write(prompt: string): Promise<void>;
  /** Whether news is judged and sent at all. On until it is turned off, and kept over restarts. */
  isOn(): Promise<boolean>;
  turn(on: boolean): Promise<void>;
};

export const newsFilterPath = (dataDir: string): string => join(dataDir, "news-filter.md");

/** The filter kept in the file at `path`, and turned off by a file next to it. Read every time, since the two sides are separate processes. */
export const openNewsFilter = (path: string): NewsFilter => ({
  read: () =>
    readFile(path, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return DEFAULT_PROMPT;
      throw error;
    }),
  write: async (prompt) => {
    // Renamed into place, so the other process never reads half of it.
    await writeFile(`${path}.tmp`, prompt);
    await rename(`${path}.tmp`, path);
  },
  isOn: () =>
    access(`${path}.off`).then(
      () => false,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return true;
        throw error;
      },
    ),
  turn: (on) => (on ? rm(`${path}.off`, { force: true }) : writeFile(`${path}.off`, "")),
});
