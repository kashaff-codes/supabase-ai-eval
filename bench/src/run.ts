import type Anthropic from "@anthropic-ai/sdk";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { askAgent, type Answer } from "./agent.ts";
import { caseHash, sha, type Case } from "./cases.ts";
import { judge, type Grade } from "./judge.ts";
import { fingerprint, type Row } from "./results.ts";
import { openSetup, type SetupName } from "./setups.ts";

/** What the log keeps for each answer: the row that gets published, plus everything needed to explain it. */
export interface LogEntry {
  row: Row;
  answer: string;
  reasons: string[];
  calls: Answer["toolCalls"];
}
interface Header {
  model: string;
  fingerprint: string;
  /** What each question asked when it was answered, and what its answers are graded against now. */
  asked: Record<string, string>;
  graded: Record<string, string>;
}

const askedHash = (c: Case) => sha(c.question);
const hashes = (cases: Case[], hash: (c: Case) => string) => Object.fromEntries(cases.map((c) => [c.id, hash(c)]));

export function readLog(path: string): { header: Header; entries: LogEntry[] } {
  const [first, ...rest] = readFileSync(path, "utf8").split("\n").filter(Boolean);
  if (!first) throw new Error(`${path} is empty`);
  return { header: JSON.parse(first), entries: rest.map((line) => JSON.parse(line)) };
}

const ungraded = (c: Case): Grade => ({
  facts: c.facts.map(() => "missing"),
  traps: c.traps.map(() => false),
  reasons: [],
  passed: false,
  costUsd: 0,
});

export interface RunOptions {
  client: Anthropic;
  model: string;
  /** All questions define the fingerprint; `only` picks which of them to ask. */
  cases: Case[];
  only: Case[];
  setups: SetupName[];
  runs: number;
  maxUsd: number;
  concurrency: number;
  log: string;
  say(line: string): void;
}

export async function runBenchmark(o: RunOptions): Promise<{ spent: number; errors: string[]; skipped: number }> {
  const print = fingerprint(o.cases, o.model);
  mkdirSync(dirname(o.log), { recursive: true });
  let entries: LogEntry[] = [];
  if (existsSync(o.log)) {
    const old = readLog(o.log);
    if (old.header.fingerprint !== print) throw new Error(`${o.log} was made with other questions or settings. Use another --name.`);
    entries = old.entries;
  } else {
    writeFileSync(o.log, `${JSON.stringify({ model: o.model, fingerprint: print, asked: hashes(o.cases, askedHash), graded: hashes(o.cases, caseHash) } satisfies Header)}\n`);
  }

  const key = (id: string, setup: string, run: number) => `${id}|${setup}|${run}`;
  const done = new Set(entries.map(({ row }) => key(row.id, row.setup, row.run)));
  // Setups take turns, so a slow or flaky hour on the API hits all of them alike.
  const jobs: { c: Case; setup: SetupName; run: number }[] = [];
  for (let run = 1; run <= o.runs; run++)
    for (const c of o.only) for (const setup of o.setups) if (!done.has(key(c.id, setup, run))) jobs.push({ c, setup, run });

  const open = new Map(await Promise.all(o.setups.map(async (s) => [s, await openSetup(s)] as const)));
  const total = jobs.length;
  const errors: string[] = [];
  let spent = 0;
  let finished = 0;

  async function worker() {
    for (;;) {
      if (spent >= o.maxUsd) return;
      const job = jobs.shift();
      if (!job) return;
      const { c, setup, run } = job;
      try {
        const answer = await askAgent(o.client, o.model, open.get(setup)!, c.question);
        spent += answer.costUsd;
        const grade = answer.outcome === "answered" ? await judge(o.client, c, answer.text) : ungraded(c);
        spent += grade.costUsd;
        const row: Row = {
          id: c.id,
          setup,
          run,
          outcome: answer.outcome,
          passed: grade.passed,
          facts: grade.facts,
          traps: grade.traps,
          toolCalls: answer.toolCalls.length,
          costUsd: answer.costUsd,
          judgeUsd: grade.costUsd,
          latencyMs: answer.latencyMs,
          tokens: answer.usage,
        };
        appendFileSync(o.log, `${JSON.stringify({ row, answer: answer.text, reasons: grade.reasons, calls: answer.toolCalls } satisfies LogEntry)}\n`);
      } catch (error) {
        // Plumbing failures never become scores. They stay out of the log, so the next run tries them again.
        errors.push(`${key(c.id, setup, run)}: ${error instanceof Error ? error.message : String(error)}`);
        if (errors.length >= 20) jobs.length = 0;
      }
      if (++finished % 20 === 0) o.say(`${finished} of ${total} done, $${spent.toFixed(2)} spent, ${errors.length} errors`);
    }
  }
  try {
    await Promise.all(Array.from({ length: o.concurrency }, worker));
  } finally {
    await Promise.all([...open.values()].map((s) => s.close()));
  }
  return { spent, errors, skipped: total - finished };
}

/** Rewrites a log with new grades for the questions whose facts or traps changed. The answers stay as they were. */
export function planRegrade(header: Header, cases: Case[], entries: LogEntry[]): { again: LogEntry[]; keep: LogEntry[] } {
  const now = new Map(cases.map((c) => [c.id, c]));
  const again: LogEntry[] = [];
  const keep: LogEntry[] = [];
  for (const e of entries) {
    const c = now.get(e.row.id);
    if (!c) throw new Error(`${e.row.id} is no longer a question`);
    if (askedHash(c) !== header.asked[c.id]) throw new Error(`${c.id}: the question itself changed, so its answers have to be asked for again`);
    (caseHash(c) !== header.graded[c.id] && e.row.outcome === "answered" ? again : keep).push(e);
  }
  return { again, keep };
}

export async function regrade(client: Anthropic, path: string, cases: Case[], maxUsd: number, concurrency: number) {
  const { header, entries } = readLog(path);
  const { again, keep } = planRegrade(header, cases, entries);
  const byId = new Map(cases.map((c) => [c.id, c]));
  const changed: string[] = [];
  let spent = 0;
  const queue = [...again];
  const done: LogEntry[] = [];
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      for (let e = queue.shift(); e; e = queue.shift()) {
        if (spent >= maxUsd) throw new Error(`Reached $${maxUsd}; the log was left as it was`);
        const g = await judge(client, byId.get(e.row.id)!, e.answer);
        spent += g.costUsd;
        if (g.passed !== e.row.passed) changed.push(`${e.row.id} ${e.row.setup} run ${e.row.run}: ${g.passed ? "now passes" : "now fails"}`);
        done.push({ ...e, reasons: g.reasons, row: { ...e.row, passed: g.passed, facts: g.facts, traps: g.traps, judgeUsd: e.row.judgeUsd + g.costUsd } });
      }
    }),
  );
  const next: Header = { ...header, fingerprint: fingerprint(cases, header.model), graded: hashes(cases, caseHash) };
  // Only written once everything is graded, so a failure halfway changes nothing.
  writeFileSync(path, [next, ...keep, ...done].map((x) => `${JSON.stringify(x)}\n`).join(""));
  return { spent, regraded: done.length, changed };
}
