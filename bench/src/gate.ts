import { findGaps, type Results } from "./results.ts";
import { BASELINE, SETUPS } from "./setups.ts";
import { mean, pairedDifference, passRates } from "./stats.ts";

export const LIMITS = {
  /** A drop has to be at least this big AND clear of noise to fail. */
  maxDrop: 0.05,
  confidence: 0.9,
  maxCostIncrease: 0.5,
  minRuns: 3,
};

export interface GateReport {
  failures: string[];
  notes: string[];
}

const points = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(1)} points`;

/** Compares new results with the ones on main. Reads files only, so it runs on every pull request with no API key. */
export function gate(next: Results, previous: Results | undefined, expectedFingerprint: string): GateReport {
  const failures: string[] = [];
  const notes: string[] = [];

  if (next.fingerprint !== expectedFingerprint) {
    failures.push(
      "The stored results are out of date: a question, prompt, tool version or setting changed after they were made. Run the benchmark again and publish it.",
    );
  }
  const gaps = findGaps(next);
  if (gaps.length > 0) failures.push(`The results are incomplete: ${gaps.length} problems, for example ${gaps[0]}.`);
  const setups = SETUPS.filter((s) => next.rows.some((r) => r.setup === s));
  for (const setup of setups) {
    const runs = next.runs[setup] ?? 0;
    if (runs < LIMITS.minRuns) failures.push(`${setup}: each question needs at least ${LIMITS.minRuns} runs, found ${runs}.`);
  }
  if (!setups.includes(BASELINE)) failures.push(`The ${BASELINE} baseline is missing.`);

  const noTools = passRates(next.rows, BASELINE);
  for (const setup of setups) {
    if (setup === BASELINE) continue;
    const d = pairedDifference(noTools, passRates(next.rows, setup), LIMITS.confidence);
    if (d.mean <= -LIMITS.maxDrop && d.high < 0) failures.push(`${setup} is worse than having no tools (${points(d.mean)}).`);
  }

  if (!previous) {
    notes.push("There are no earlier results to compare with. These become the first ones.");
    return { failures, notes };
  }
  if (previous.judgeModel !== next.judgeModel) {
    notes.push(`Not compared with main: the judge changed (${previous.judgeModel} -> ${next.judgeModel}).`);
    return { failures, notes };
  }

  const oldHash = new Map(previous.questions.map((q) => [q.id, q.hash]));
  const same = new Set(next.questions.filter((q) => oldHash.get(q.id) === q.hash).map((q) => q.id));
  notes.push(`Compared on the ${same.size} questions that did not change.`);
  const only = (r: Results) => r.rows.filter((row) => same.has(row.id));
  const [before, after] = [only(previous), only(next)];

  for (const setup of SETUPS.filter((s) => previous.rows.some((r) => r.setup === s))) {
    if (!setups.includes(setup)) {
      failures.push(`${setup} was measured on main but is missing here.`);
      continue;
    }
    if (same.size === 0) continue;
    const d = pairedDifference(passRates(before, setup), passRates(after, setup), LIMITS.confidence);
    if (d.mean <= -LIMITS.maxDrop && d.high < 0) failures.push(`${setup} got worse: ${points(d.mean)}.`);
    else notes.push(`${setup}: ${points(d.mean)}${d.mean <= -LIMITS.maxDrop ? ", but within noise" : ""}.`);

    const cost = (rows: typeof before) => mean(rows.filter((r) => r.setup === setup).map((r) => r.costUsd));
    const increase = cost(before) > 0 ? cost(after) / cost(before) - 1 : 0;
    if (increase > LIMITS.maxCostIncrease) failures.push(`${setup} costs ${(increase * 100).toFixed(0)}% more per answer.`);
  }
  return { failures, notes };
}

/** One model per results file. Each is compared with the same model on main. */
export function gateAll(next: Results[], previous: Results[], expected: (model: string) => string): GateReport {
  const report: GateReport = { failures: [], notes: [] };
  if (next.length === 0) report.failures.push("No results are published.");
  for (const r of next) {
    const { failures, notes } = gate(r, previous.find((p) => p.model === r.model), expected(r.model));
    report.failures.push(...failures.map((f) => `${r.model}: ${f}`));
    report.notes.push(...notes.map((n) => `${r.model}: ${n}`));
  }
  for (const p of previous)
    if (!next.some((r) => r.model === p.model)) report.failures.push(`${p.model}: its results were removed.`);
  return report;
}
