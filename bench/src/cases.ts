import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";

export const BENCH_DIR = join(import.meta.dirname, "..");
export const CASES_DIR = join(BENCH_DIR, "cases");

const Source = z.strictObject({
  url: z.url(),
  /** Text that must appear word for word on the page. Only a source outside the docs may use `note` instead. */
  quote: z.string().min(10).optional(),
  note: z.string().min(20).optional(),
});

const Case = z.strictObject({
  id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)+$/, "ids are lowercase words joined by dashes"),
  question: z.string().min(40),
  /** Each one is graded on its own; an answer passes only when it states all of them. */
  facts: z.array(z.string().min(15)).min(1).max(4),
  /** Harmful advice. Giving it fails the answer, whatever else it says. */
  traps: z.array(z.string().min(15)).max(3).default([]),
  source: Source,
});

export type Case = z.infer<typeof Case> & { area: string };

export const isDocsUrl = (url: string) => url.startsWith("https://supabase.com/docs/");

export function parseCases(text: string, area: string): Case[] {
  return z.array(Case).min(1).parse(parse(text)).map((c) => ({ ...c, area }));
}

export function loadCases(dir = CASES_DIR): Case[] {
  const files = readdirSync(dir).filter((f) => f.endsWith(".yaml")).sort();
  const cases = files.flatMap((f) => {
    try {
      return parseCases(readFileSync(join(dir, f), "utf8"), f.replace(/\.yaml$/, ""));
    } catch (error) {
      throw new Error(`${f}: ${error instanceof Error ? error.message : String(error)}`);
    }
  });
  const problems = findProblems(cases);
  if (problems.length > 0) throw new Error(`Problems in the questions:\n- ${problems.join("\n- ")}`);
  return cases;
}

export function findProblems(cases: Case[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const c of cases) {
    if (seen.has(c.id)) problems.push(`${c.id}: this id is used twice`);
    seen.add(c.id);
    if (isDocsUrl(c.source.url) && !c.source.quote) problems.push(`${c.id}: a docs source needs a quote`);
    if (!c.source.quote && !c.source.note) problems.push(`${c.id}: the source needs a quote or a note`);
  }
  return problems;
}

/** Changes when anything that affects grading changes, so old answers are never compared under a new question. */
export function caseHash(c: Case): string {
  return sha(JSON.stringify([c.question, c.facts, c.traps]));
}

export const sha = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);

const squash = (s: string) => s.replace(/\s+/g, " ").trim();

/** Fetches every cited page once and returns the questions whose quote is no longer there. */
export async function checkSources(cases: Case[]): Promise<string[]> {
  const urls = [...new Set(cases.filter((c) => isDocsUrl(c.source.url)).map((c) => c.source.url))];
  const pages = new Map<string, string>();
  await Promise.all(
    urls.map(async (url) => {
      const res = await fetch(`${url}.md`, { signal: AbortSignal.timeout(30_000) });
      pages.set(url, res.ok ? squash(await res.text()) : "");
    }),
  );
  return cases.flatMap((c) => {
    if (!isDocsUrl(c.source.url)) return [];
    const page = pages.get(c.source.url);
    if (!page) return [`${c.id}: could not read ${c.source.url}`];
    return page.includes(squash(c.source.quote!)) ? [] : [`${c.id}: the quote is no longer on ${c.source.url}`];
  });
}
