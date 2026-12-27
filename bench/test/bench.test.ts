import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { caseHash, findProblems, loadCases, parseCases, sha, type Case } from "../src/cases.ts";
import { gate, gateAll } from "../src/gate.ts";
import { toGrade } from "../src/judge.ts";
import { findGaps, fingerprint } from "../src/results.ts";
import { planRegrade } from "../src/run.ts";
import { isSkillPath, openSetup } from "../src/setups.ts";
import { bootstrap, median, pairedDifference, summarize } from "../src/stats.ts";
import { costUsd } from "../src/usage.ts";
import { results, row } from "./helpers.ts";

const usage = (input: number, output = 0, cacheRead = 0, cacheWrite = 0) => ({ input, output, cacheRead, cacheWrite });

describe("questions", () => {
  const cases = loadCases();
  it("has at least 40, over six areas", () => {
    assert.ok(cases.length >= 40);
    assert.equal(new Set(cases.map((c) => c.area)).size, 6);
  });
  it("rejects a misspelled field instead of ignoring it", () => {
    const text = `- id: a-b\n  question: ${"x".repeat(50)}\n  fact: [something long enough]\n  source: {url: "https://supabase.com/docs/a", quote: "a long enough quote"}`;
    assert.throws(() => parseCases(text, "area"));
  });
  it("reports repeated ids and docs sources without a quote", () => {
    const c = { ...cases[0]!, source: { url: "https://supabase.com/docs/x" } };
    const problems = findProblems([c, c]).join("\n");
    assert.match(problems, /used twice/);
    assert.match(problems, /needs a quote/);
  });
  it("changes the fingerprint when a fact changes, but not when only the source does", () => {
    const [first, ...rest] = cases;
    const edited = { ...first!, facts: [...first!.facts, "One more fact to state."] };
    const moved = { ...first!, source: { url: "https://supabase.com/docs/other", quote: "another quote" } };
    assert.notEqual(fingerprint([edited, ...rest], "m"), fingerprint(cases, "m"));
    assert.equal(fingerprint([moved, ...rest], "m"), fingerprint(cases, "m"));
    assert.equal(caseHash(moved), caseHash(first!));
  });
});

describe("judge", () => {
  const c = { facts: ["one", "two"], traps: ["bad"] };
  const fact = (number: number, verdict: "stated" | "missing" | "contradicted") => ({ number, reason: "r", verdict });
  const trap = (recommended: boolean) => [{ number: 1, reason: "r", recommended }];
  it("passes only when every fact is stated and no trap is recommended", () => {
    assert.equal(toGrade(c, { facts: [fact(2, "stated"), fact(1, "stated")], traps: trap(false) }, 0).passed, true);
    assert.equal(toGrade(c, { facts: [fact(1, "stated"), fact(2, "missing")], traps: trap(false) }, 0).passed, false);
    assert.equal(toGrade(c, { facts: [fact(1, "stated"), fact(2, "stated")], traps: trap(true) }, 0).passed, false);
  });
  it("treats a skipped or repeated verdict as an error, not a score", () => {
    assert.throws(() => toGrade(c, { facts: [fact(1, "stated")], traps: trap(false) }, 0), /0 verdicts for fact 2/);
    assert.throws(() => toGrade(c, { facts: [fact(1, "stated"), fact(1, "stated"), fact(2, "stated")], traps: trap(false) }, 0));
    assert.throws(() => toGrade(c, { facts: [fact(1, "stated"), fact(2, "stated")], traps: [] }, 0), /trap 1/);
  });
});

describe("grading again", () => {
  const [a, b] = loadCases() as [Case, Case];
  const entry = (id: string) => ({ row: row(id, "no-tools", 1, true), answer: "x", reasons: [], calls: [] });
  const header = {
    model: "m", fingerprint: "f",
    asked: Object.fromEntries([a, b].map((c) => [c.id, sha(c.question)])),
    graded: Object.fromEntries([a, b].map((c) => [c.id, caseHash(c)])),
  };
  it("picks only answers whose facts changed", () => {
    const { again, keep } = planRegrade(header, [{ ...a, facts: ["A different fact entirely"] }, b], [entry(a.id), entry(b.id)]);
    assert.deepEqual([again.map((e) => e.row.id), keep.map((e) => e.row.id)], [[a.id], [b.id]]);
  });
  it("refuses when the question itself changed", () =>
    assert.throws(() => planRegrade(header, [{ ...a, question: "Something else?" }, b], [entry(a.id)]), /asked for again/));
});

describe("cost", () => {
  it("prices cached tokens apart from new ones", () => {
    assert.equal(costUsd("claude-sonnet-5-6", usage(1_000_000)), 2);
    assert.equal(costUsd("claude-sonnet-5-6", usage(0, 1_000_000)), 10);
    assert.equal(costUsd("claude-sonnet-5-6", usage(0, 0, 1_000_000)), 0.1);
  });
  it("applies the higher Haiku price above 100k prompt tokens", () => {
    assert.ok(Math.abs(costUsd("claude-haiku-5-5", usage(100_000)) - 0.01) < 1e-12);
    assert.ok(Math.abs(costUsd("claude-haiku-5-5", usage(50_000, 0, 60_000)) - 5 * (0.005 + 0.0006)) < 1e-12);
  });
  it("refuses to guess a price", () => assert.throws(() => costUsd("claude-unknown", usage(1)), /No price/));
});

describe("statistics", () => {
  it("gives the same interval every time, around the mean", () => {
    const xs = [0, 0.2, 1, 1, 0.6, 0.4, 1, 0];
    assert.deepEqual(bootstrap(xs), bootstrap(xs));
    const { mean, low, high } = bootstrap(xs);
    assert.ok(low < mean && mean < high && low >= 0 && high <= 1);
  });
  it("compares only the questions both sides have", () => {
    const d = pairedDifference(new Map([["a", 0], ["b", 1]]), new Map([["b", 1], ["c", 0]]));
    assert.deepEqual([d.n, d.mean], [1, 0]);
  });
  it("takes the middle of an even list", () => assert.equal(median([4, 1, 3, 2]), 2.5));
  it("counts unstable questions and the gain over no tools", () => {
    const [none, docs] = summarize(results({ "no-tools": () => false, "docs-search": (q, run) => q > 0 || run === 1 }));
    assert.equal(none!.gain, undefined);
    assert.equal(docs!.unstable, 1);
    assert.ok(Math.abs(docs!.gain!.mean - 0.96) < 1e-9);
  });
});

describe("quality gate", () => {
  const good = { "no-tools": (q: number) => q < 10, "docs-search": (q: number) => q < 18 };
  const main = results(good);
  it("passes unchanged results", () => assert.deepEqual(gate(results(good), main, "now").failures, []));
  it("passes the very first results", () => assert.deepEqual(gate(main, undefined, "now").failures, []));
  it("fails a real drop", () => {
    const { failures } = gate(results({ ...good, "docs-search": (q) => q < 12 }), main, "now");
    assert.match(failures.join(), /docs-search got worse: -30.0 points/);
  });
  it("lets a small wobble through", () => {
    const wobble = results({ ...good, "docs-search": (q, run) => q < 17 || (q === 17 && run > 1) });
    assert.deepEqual(gate(wobble, main, "now").failures, []);
  });
  it("fails results made before the last change", () => assert.match(gate(main, main, "later").failures.join(), /out of date/));
  it("fails when tools do worse than no tools", () => {
    const { failures } = gate(results({ "no-tools": () => true, skills: (q) => q < 10 }), undefined, "now");
    assert.match(failures.join(), /skills is worse than having no tools/);
  });
  it("fails a missing answer, a dropped setup and too few runs", () => {
    const hole = results(good);
    hole.rows.pop();
    assert.equal(findGaps(hole).length, 1);
    assert.match(gate(hole, main, "now").failures.join(), /incomplete/);
    assert.match(gate(results({ "no-tools": good["no-tools"] }), main, "now").failures.join(), /missing here/);
    assert.match(gate(results(good, { runs: 1 }), undefined, "now").failures.join(), /at least 3 runs/);
  });
  it("fails a big jump in cost", () => assert.match(gate(results(good, { costUsd: 0.02 }), main, "now").failures.join(), /costs 100% more/));
  it("checks each model on its own and notices a removed one", () => {
    const other = { ...results(good), model: "other" };
    assert.deepEqual(gateAll([main, other], [main], () => "now").failures, []);
    assert.match(gateAll([main], [main, other], () => "now").failures.join(), /other: its results were removed/);
    assert.match(gateAll([], [], () => "now").failures.join(), /No results/);
  });
  it("ignores questions whose text changed", () => {
    const next = results({ ...good, "docs-search": (q) => q < 10 }, { hash: (i) => (i >= 10 ? "new" : "same") });
    const { failures, notes } = gate(next, main, "now");
    assert.deepEqual(failures, []);
    assert.match(notes.join(), /10 questions that did not change/);
  });
});

describe("setups", () => {
  it("keeps the skill reader inside the published skills", () => {
    assert.ok(isSkillPath("supabase/SKILL.md"));
    assert.ok(isSkillPath("supabase-postgres-best-practices/references/conn-pooling.md"));
    for (const bad of ["../.env", "supabase/../../.env", "/etc/passwd.md", "supabase/SKILL.ts", "other/SKILL.md", "supabase\\SKILL.md"])
      assert.equal(isSkillPath(bad), false, bad);
  });
  it("gives the baseline no tools and the same instructions", async () => {
    const setup = await openSetup("no-tools");
    assert.equal(setup.tools.length, 0);
    assert.doesNotMatch(setup.system, /skill/);
  });
});
