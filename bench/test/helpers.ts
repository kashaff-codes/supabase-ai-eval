import type { Results, Row } from "../src/results.ts";
import type { SetupName } from "../src/setups.ts";

export function row(id: string, setup: SetupName, run: number, passed: boolean, extra: Partial<Row> = {}): Row {
  return {
    id, setup, run, passed,
    outcome: "answered",
    facts: [passed ? "stated" : "missing"],
    traps: [],
    toolCalls: 0,
    costUsd: 0.01,
    judgeUsd: 0.001,
    latencyMs: 1000,
    tokens: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 },
    ...extra,
  };
}

/** `score(question, run)` says whether that answer passed. */
export function results(
  scores: Partial<Record<SetupName, (q: number, run: number) => boolean>>,
  { questions = 20, runs = 5, costUsd = 0.01, hash = (_: number): string => "same" } = {},
): Results {
  const ids = Array.from({ length: questions }, (_, i) => i);
  return {
    date: "2026-01-01", model: "m", judgeModel: "j", mcpServerVersion: "1", skillsCommit: "c", runs: Object.fromEntries(Object.keys(scores).map((s) => [s, runs])), fingerprint: "now",
    questions: ids.map((i) => ({ id: `q-${i}`, area: i % 2 ? "odd" : "even", hash: hash(i) })),
    rows: Object.entries(scores).flatMap(([setup, score]) =>
      ids.flatMap((q) => Array.from({ length: runs }, (_, r) => row(`q-${q}`, setup as SetupName, r + 1, score(q, r + 1), { costUsd }))),
    ),
  };
}
