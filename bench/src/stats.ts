import type { Results, Row } from "./results.ts";
import { BASELINE, SETUPS, type SetupName } from "./setups.ts";

export interface Interval {
  mean: number;
  low: number;
  high: number;
}

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

export function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length === 0 ? 0 : s.length % 2 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

/** Small seeded generator, so the same results always print the same intervals. */
function seeded(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Bootstrap interval for the mean of one number per question. Questions are resampled, not answers: five answers
 * to one question are not five independent pieces of evidence, and treating them so makes intervals far too narrow.
 */
export function bootstrap(perQuestion: number[], level = 0.95, draws = 4000): Interval {
  const n = perQuestion.length;
  if (n === 0) return { mean: 0, low: 0, high: 0 };
  const random = seeded(20261227);
  const means = Array.from({ length: draws }, () => {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += perQuestion[Math.floor(random() * n)]!;
    return sum / n;
  }).sort((a, b) => a - b);
  const tail = (1 - level) / 2;
  const at = (p: number) => means[Math.min(draws - 1, Math.max(0, Math.round(p * (draws - 1))))]!;
  return { mean: mean(perQuestion), low: at(tail), high: at(1 - tail) };
}

/** Share of runs passed, per question. */
export function passRates(rows: Row[], setup: SetupName): Map<string, number> {
  const byQuestion = new Map<string, number[]>();
  for (const r of rows) {
    if (r.setup !== setup) continue;
    byQuestion.set(r.id, [...(byQuestion.get(r.id) ?? []), r.passed ? 1 : 0]);
  }
  return new Map([...byQuestion].map(([id, xs]) => [id, mean(xs)]));
}

/** Compared question by question, which removes the noise of some questions simply being harder. */
export function pairedDifference(a: Map<string, number>, b: Map<string, number>, level = 0.95): Interval & { n: number } {
  const shared = [...a.keys()].filter((id) => b.has(id)).sort();
  return { ...bootstrap(shared.map((id) => b.get(id)! - a.get(id)!), level), n: shared.length };
}

export interface SetupSummary {
  setup: SetupName;
  runs: number;
  passRate: Interval;
  /** Difference from the no-tools baseline; undefined for the baseline itself. */
  gain?: Interval;
  /** Questions that passed in some runs and failed in others. */
  unstable: number;
  neverPassed: number;
  /** Answers that contradicted a documented fact or recommended a trap: worse than leaving something out. */
  wrongRate: number;
  unfinished: number;
  costPerAnswer: number;
  medianSeconds: number;
  toolCallsPerAnswer: number;
  byArea: { area: string; passRate: number; questions: number }[];
}

export function summarize(r: Results): SetupSummary[] {
  const baseline = passRates(r.rows, BASELINE);
  const areas = [...new Set(r.questions.map((q) => q.area))].sort();
  const areaOf = new Map(r.questions.map((q) => [q.id, q.area]));
  return SETUPS.filter((s) => r.rows.some((row) => row.setup === s)).map((setup) => {
    const rows = r.rows.filter((row) => row.setup === setup);
    const rates = passRates(r.rows, setup);
    const values = [...rates.values()];
    return {
      setup,
      runs: r.runs[setup] ?? 0,
      passRate: bootstrap(values),
      ...(setup !== BASELINE && baseline.size > 0 ? { gain: pairedDifference(baseline, rates) } : {}),
      unstable: values.filter((v) => v > 0 && v < 1).length,
      neverPassed: values.filter((v) => v === 0).length,
      wrongRate: mean(rows.map((x) => (x.facts.includes("contradicted") || x.traps.includes(true) ? 1 : 0))),
      unfinished: rows.filter((x) => x.outcome !== "answered").length,
      costPerAnswer: mean(rows.map((x) => x.costUsd)),
      medianSeconds: median(rows.map((x) => x.latencyMs)) / 1000,
      toolCallsPerAnswer: mean(rows.map((x) => x.toolCalls)),
      byArea: areas.map((area) => {
        const inArea = [...rates].filter(([id]) => areaOf.get(id) === area).map(([, v]) => v);
        return { area, passRate: mean(inArea), questions: inArea.length };
      }),
    };
  });
}
