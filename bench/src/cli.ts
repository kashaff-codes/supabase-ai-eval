import Anthropic from "@anthropic-ai/sdk";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { BENCH_DIR, caseHash, checkSources, loadCases } from "./cases.ts";
import { gate } from "./gate.ts";
import { judge, JUDGE_MODEL } from "./judge.ts";
import { findGaps, fingerprint, Results } from "./results.ts";
import { readLog, runBenchmark } from "./run.ts";
import { MCP_VERSION, SETUPS, SKILLS_COMMIT, type SetupName } from "./setups.ts";
import { summarize } from "./stats.ts";
import { knownModels } from "./usage.ts";

const HELP = `Usage: npm run bench -- <command> [options]

  check [--sources]          Check the questions; --sources also checks every quote against the live docs
  run --max-usd <n>          Ask the agent. Stops at the spending limit and continues where it left off next time
      --model <id>           ${knownModels.join(", ")}  (default claude-sonnet-5-6)
      --runs <n>             Times each question is asked (default 5)
      --setups <a,b>         ${SETUPS.join(", ")}  (default all)
      --only <text,text>     Only questions whose id contains one of these
      --name <name>          Name of the log in .runs/ (default: the model)
      --concurrency <n>      Answers in flight at once (default 6)
  report [--name <name>]     Print a log, or the published results when no name is given
  publish --name <name>      Turn a complete log into results/current.json, plus the summary the website reads
  gate [--against <file>]    Fail when the published results are out of date or worse than <file>
  check-judge --max-usd <n>  Give the judge answers that must pass and answers that must fail`;

const CURRENT = join(BENCH_DIR, "results", "current.json");
const SUMMARY = join(BENCH_DIR, "..", "frontend", "src", "bench-summary.json");
const logPath = (name: string) => join(BENCH_DIR, ".runs", `${name}.jsonl`);

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    sources: { type: "boolean" },
    model: { type: "string", default: "claude-sonnet-5-6" },
    runs: { type: "string", default: "5" },
    setups: { type: "string", default: SETUPS.join(",") },
    only: { type: "string" },
    name: { type: "string" },
    concurrency: { type: "string", default: "6" },
    "max-usd": { type: "string" },
    against: { type: "string" },
  },
});

function client() {
  const env = join(BENCH_DIR, "..", ".env");
  if (existsSync(env)) process.loadEnvFile(env);
  return new Anthropic({ maxRetries: 6 });
}

function positive(name: "runs" | "concurrency" | "max-usd"): number {
  const n = Number(opt[name]);
  if (!(n > 0)) throw new Error(`--${name} needs a number above 0`);
  return n;
}

const readResults = (path: string): Results => Results.parse(JSON.parse(readFileSync(path, "utf8")));

function fromLog(name: string): Results {
  const { header, entries } = readLog(logPath(name));
  const cases = loadCases();
  if (header.fingerprint !== fingerprint(cases, header.model)) throw new Error("The questions or settings changed since this log was made.");
  const rows = entries.map((e) => e.row).sort((a, b) => a.id.localeCompare(b.id) || a.setup.localeCompare(b.setup) || a.run - b.run);
  const used = new Set(rows.map((r) => r.id));
  return {
    date: new Date().toISOString().slice(0, 10),
    model: header.model,
    judgeModel: JUDGE_MODEL,
    mcpServerVersion: MCP_VERSION,
    skillsCommit: SKILLS_COMMIT,
    runs: Math.max(...rows.map((r) => r.run)),
    fingerprint: header.fingerprint,
    questions: cases.filter((c) => used.has(c.id)).map((c) => ({ id: c.id, area: c.area, hash: caseHash(c) })),
    rows,
  };
}

function printReport(r: Results) {
  const pct = (x: number) => `${(x * 100).toFixed(0)}%`;
  const signed = (x: number) => `${x >= 0 ? "+" : ""}${(x * 100).toFixed(0)}`;
  console.log(`${r.model}, ${r.questions.length} questions, ${r.runs} runs each, judged by ${r.judgeModel}\n`);
  console.table(
    Object.fromEntries(
      summarize(r).map((s) => [
        s.setup,
        {
          passed: `${pct(s.passRate.mean)} (${pct(s.passRate.low)}-${pct(s.passRate.high)})`,
          "vs no tools": s.gain ? `${signed(s.gain.mean)} (${signed(s.gain.low)} to ${signed(s.gain.high)})` : "",
          unstable: s.unstable,
          "gave wrong advice": pct(s.wrongRate),
          unfinished: s.unfinished,
          "cost/answer": `$${s.costPerAnswer.toFixed(4)}`,
          "median time": `${s.medianSeconds.toFixed(1)}s`,
          "tool calls": s.toolCallsPerAnswer.toFixed(1),
        },
      ]),
    ),
  );
  const sum = (pick: (row: Results["rows"][number]) => number) => r.rows.reduce((a, row) => a + pick(row), 0);
  console.log(`Answers cost $${sum((x) => x.costUsd).toFixed(2)}, judging $${sum((x) => x.judgeUsd).toFixed(2)}`);
}

async function main(): Promise<number> {
  const cases = loadCases();
  switch (positionals[0]) {
    case "check": {
      const areas = Map.groupBy(cases, (c) => c.area);
      console.log(`${cases.length} questions: ${[...areas].map(([a, cs]) => `${a} ${cs.length}`).join(", ")}`);
      if (!opt.sources) return 0;
      const broken = await checkSources(cases);
      for (const b of broken) console.error(b);
      if (broken.length === 0) console.log("Every docs quote is still on its page.");
      return broken.length === 0 ? 0 : 1;
    }
    case "run": {
      const setups = opt.setups.split(",") as SetupName[];
      const unknown = setups.filter((s) => !SETUPS.includes(s));
      if (unknown.length > 0) throw new Error(`Unknown setup: ${unknown.join(", ")}`);
      if (!knownModels.includes(opt.model)) throw new Error(`Unknown model ${opt.model}. Known: ${knownModels.join(", ")}`);
      const wanted = opt.only?.split(",");
      const only = wanted ? cases.filter((c) => wanted.some((w) => c.id.includes(w))) : cases;
      if (only.length === 0) throw new Error("--only matches no question");
      const name = opt.name ?? opt.model;
      const result = await runBenchmark({
        client: client(),
        model: opt.model,
        cases,
        only,
        setups,
        runs: positive("runs"),
        maxUsd: positive("max-usd"),
        concurrency: positive("concurrency"),
        log: logPath(name),
        say: console.log,
      });
      for (const e of result.errors) console.error(e);
      if (result.skipped > 0) console.error(`Stopped early with ${result.skipped} answers to go. Run the same command to continue.`);
      console.log(`Spent $${result.spent.toFixed(2)} in this run.`);
      printReport(fromLog(name));
      return result.errors.length + result.skipped > 0 ? 1 : 0;
    }
    case "report":
      printReport(opt.name ? fromLog(opt.name) : readResults(CURRENT));
      return 0;
    case "publish": {
      if (!opt.name) throw new Error("publish needs --name");
      const results = fromLog(opt.name);
      const missing = cases.length - results.questions.length;
      if (missing > 0) throw new Error(`${missing} questions have no answers in this log`);
      const gaps = findGaps(results);
      if (gaps.length > 0) throw new Error(`This log is incomplete, for example ${gaps[0]}`);
      const { rows, ...about } = results;
      writeFileSync(CURRENT, `${JSON.stringify(about, null, 2).slice(0, -2)},\n  "rows": [\n${rows.map((r) => `    ${JSON.stringify(r)}`).join(",\n")}\n  ]\n}\n`);
      const { questions, ...head } = about;
      writeFileSync(SUMMARY, `${JSON.stringify({ ...head, questions: questions.length, setups: summarize(results) }, null, 2)}\n`);
      printReport(results);
      return 0;
    }
    case "gate": {
      const next = readResults(CURRENT);
      const previous = opt.against && existsSync(opt.against) ? readResults(opt.against) : undefined;
      const { failures, notes } = gate(next, previous, fingerprint(cases, next.model));
      for (const n of notes) console.log(n);
      for (const f of failures) console.error(`FAILED: ${f}`);
      if (failures.length === 0) console.log("Quality gate passed.");
      return failures.length === 0 ? 0 : 1;
    }
    case "check-judge": {
      const api = client();
      const limit = positive("max-usd");
      let spent = 0;
      const wrong: string[] = [];
      const queue = cases.flatMap((c) => [
        { c, answer: c.facts.join(" "), shouldPass: true },
        { c, answer: "Check your configuration and the Supabase logs, make sure you are on the latest version, and contact support if it keeps happening.", shouldPass: false },
      ]);
      const total = queue.length;
      let judged = 0;
      await Promise.all(
        Array.from({ length: positive("concurrency") }, async () => {
          for (let job = queue.shift(); job && spent < limit; job = queue.shift()) {
            const g = await judge(api, job.c, job.answer);
            spent += g.costUsd;
            judged++;
            if (g.passed !== job.shouldPass) wrong.push(`${job.c.id}: should ${job.shouldPass ? "pass" : "fail"}. ${g.reasons.join(" | ")}`);
          }
        }),
      );
      for (const w of wrong) console.error(w);
      console.log(`The judge was right on ${judged - wrong.length} of ${judged} known answers (${total} planned). Spent $${spent.toFixed(2)}.`);
      return wrong.length === 0 && judged === total ? 0 : 1;
    }
    default:
      console.log(HELP);
      return positionals[0] ? 1 : 0;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
