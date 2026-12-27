import { z } from "zod";
import { EFFORT, MAX_TURNS } from "./agent.ts";
import { caseHash, sha, type Case } from "./cases.ts";
import { JUDGE_MODEL, JUDGE_SYSTEM } from "./judge.ts";
import { MCP_VERSION, SETUPS, SKILLS_COMMIT, SYSTEM } from "./setups.ts";

export const Row = z.object({
  id: z.string(),
  setup: z.enum(SETUPS),
  run: z.int().min(1),
  outcome: z.enum(["answered", "cut-off", "refused"]),
  passed: z.boolean(),
  facts: z.array(z.enum(["stated", "missing", "contradicted"])),
  traps: z.array(z.boolean()),
  toolCalls: z.int(),
  costUsd: z.number(),
  judgeUsd: z.number(),
  latencyMs: z.number(),
  tokens: z.object({ input: z.number(), output: z.number(), cacheRead: z.number(), cacheWrite: z.number() }),
});
export type Row = z.infer<typeof Row>;

export const Results = z.object({
  date: z.string(),
  model: z.string(),
  judgeModel: z.string(),
  mcpServerVersion: z.string(),
  skillsCommit: z.string(),
  /** Rounds per setup. Every question got the same number within a setup. */
  runs: z.partialRecord(z.enum(SETUPS), z.int().min(1)),
  fingerprint: z.string(),
  /** The hash decides which questions two result files may be compared on. */
  questions: z.array(z.object({ id: z.string(), area: z.string(), hash: z.string() })),
  rows: z.array(Row),
});
export type Results = z.infer<typeof Results>;

/** Everything that can move a score. If this changed, the stored results no longer describe the code. */
export function fingerprint(cases: Case[], model: string): string {
  const questions = cases.map((c) => `${c.id}:${caseHash(c)}`).sort();
  return sha(
    JSON.stringify([model, JUDGE_MODEL, JUDGE_SYSTEM, SYSTEM, EFFORT, MAX_TURNS, MCP_VERSION, SKILLS_COMMIT, questions]),
  );
}

/** Missing or repeated (question, setup, run) cells. A gap would quietly favour the setup that failed to answer. */
export function findGaps(r: Results): string[] {
  const count = new Map<string, number>();
  for (const row of r.rows) {
    const key = `${row.id} / ${row.setup} / run ${row.run}`;
    count.set(key, (count.get(key) ?? 0) + 1);
  }
  const problems: string[] = [];
  const setups = [...new Set(r.rows.map((row) => row.setup))];
  for (const q of r.questions)
    for (const setup of setups)
      for (let run = 1; run <= (r.runs[setup] ?? 0); run++) {
        const key = `${q.id} / ${setup} / run ${run}`;
        const n = count.get(key) ?? 0;
        if (n !== 1) problems.push(`${key}: ${n} results`);
        count.delete(key);
      }
  return [...problems, ...[...count.keys()].map((key) => `${key}: not part of this benchmark`)];
}
