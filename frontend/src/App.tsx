import { CSSProperties, useCallback, useEffect, useState } from "react";
import { fetchRunSummaries } from "./api";
import { Benchmark } from "./Benchmark";
import { Count } from "./Count";
import { Field } from "./Field";
import { MarkSheet, questionsIn } from "./MarkSheet";

export type Summary = Awaited<ReturnType<typeof fetchRunSummaries>>[number];

// A run counts as a result only once it has finished and scored something.
const isResult = (s: Summary) => s.finished && s.scored > 0;

// The systems that answer the same 8 questions, so their runs can share this page.
const SYSTEMS = [
  { target: "supabase_docs", name: "Docs agent", hash: "#docs-agent" },
  { target: "openclaw_agent", name: "OpenClaw", hash: "#openclaw" },
];

// The sheet has a column per run, so it holds the most recent ones only.
const MAX_COLUMNS = 10;

const formatDate = (iso: string) =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// Links carry the start of the run's id beside its number (#run-19-a6af9836),
// because numbers shift if an older run is deleted. Number-only links still work.
const hashFor = (s: Summary) => `#run-${s.runNumber}-${s.run.id.slice(0, 8)}`;

function matchHash(summaries: Summary[], hash: string) {
  const match = /^#run-(\d+)(?:-([0-9a-f]{8}))?$/.exec(hash);
  if (!match) return undefined;
  const [, number, id] = match;
  return summaries.find((s) => (id ? s.run.id.startsWith(id) : s.runNumber === Number(number)));
}

export default function App() {
  const [summaries, setSummaries] = useState<Summary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setError(null);
    fetchRunSummaries()
      .then(setSummaries)
      .catch((e) => setError(e.message ?? String(e)));
  }, []);
  useEffect(load, [load]);

  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const onHash = () => setHash(window.location.hash);
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  const go = useCallback((next: string) => {
    setHash(next);
    window.history.replaceState(null, "", next || window.location.pathname + window.location.search);
  }, []);

  // The benchmark ships with the site, so it shows even while Supabase can't.
  if (!hash.startsWith("#run-") && !SYSTEMS.some((s) => s.hash === hash)) {
    return (
      <div className="desk">
        <Benchmark nav={<Nav current="" onGo={go} />} />
      </div>
    );
  }

  return (
    <div className="desk">
      {error ? (
        <main className="message" role="alert">
          <h1>The eval results didn’t load</h1>
          <p>Supabase returned: {error}</p>
          <p className="quiet">
            Running this locally? Check VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in frontend/.env.
          </p>
          <button type="button" className="button" onClick={load}>
            Try again
          </button>
          <p><a href="#">Back to the benchmark</a></p>
        </main>
      ) : !summaries ? (
        <Loading />
      ) : summaries.length === 0 ? (
        <main className="message">
          <h1>No eval runs logged yet</h1>
          <p>
            Run <code>python backend/run_eval.py</code> to log the first one.
          </p>
        </main>
      ) : (
        <Dashboard summaries={summaries} hash={hash} onGo={go} />
      )}
    </div>
  );
}

function Nav({ current, onGo }: { current: string; onGo: (hash: string) => void }) {
  return (
    <div className="systems" role="group" aria-label="Results to show">
      {[{ name: "Benchmark", hash: "" }, ...SYSTEMS].map((s) => (
        <button key={s.name} type="button" aria-pressed={s.hash === current} onClick={() => s.hash !== current && onGo(s.hash)}>
          <span>{s.name}</span>
        </button>
      ))}
    </div>
  );
}

// Same shape as the page it stands in for, so nothing jumps when data lands.
function Loading() {
  return (
    <main className="page" aria-busy="true">
      <p className="visually-hidden" role="status">
        Loading eval runs
      </p>
      <div className="bar" aria-hidden="true">
        <span className="wordmark">supabase-ai-eval</span>
      </div>
      <div className="lede" aria-hidden="true">
        <span className="ghost ghost-title" />
        <span className="ghost ghost-line" />
      </div>
      <div className="field" aria-hidden="true" />
      <div className="sheet sheet-ghost" aria-hidden="true">
        {Array.from({ length: 8 }, (_, i) => (
          <span key={i} className="ghost ghost-row" style={{ "--i": i } as CSSProperties} />
        ))}
      </div>
    </main>
  );
}

const percentage = (n: number | null) => `${Math.round((n ?? 0) * 100)}%`;

function Dashboard({ summaries, hash, onGo }: { summaries: Summary[]; hash: string; onGo: (hash: string) => void }) {
  const newestResult = (runs: Summary[]) => [...runs].reverse().find(isResult);
  const newestLogged = summaries[summaries.length - 1];
  // Only systems with a result to show. A picked run brings its own system with
  // it, so a link to an OpenClaw run opens on OpenClaw.
  const systems = SYSTEMS.flatMap((s) => {
    const latest = newestResult(summaries.filter((r) => r.run.target === s.target));
    return latest ? [{ ...s, latest }] : [];
  });
  const picked = matchHash(summaries, hash);
  const system =
    systems.find((s) => s.target === picked?.run.target) ?? systems.find((s) => s.hash === hash) ?? systems[0];
  const target = system
    ? system.target
    : (newestResult(summaries) ?? newestLogged).run.target;

  // Only results for one target. Runs that errored before writing any results
  // would otherwise read as 0%, and unfinished runs as whatever they had
  // written so far.
  const sameTarget = summaries.filter((s) => s.run.target === target);
  const results = sameTarget.filter(isResult);
  const columns = results.slice(-MAX_COLUMNS);
  // When a newer run exists that isn't a result (still running, interrupted, or
  // every query errored), the page says so instead of calling an older run latest.
  const newest = sameTarget[sameTarget.length - 1];
  const latest = newestResult(sameTarget) ?? newest;

  const select = (run: Summary) => onGo(hashFor(run));

  const current = columns.find((s) => s === picked) ?? latest;
  const passed = current.results.filter((r) => r.passed === true).length;
  // Said beside the pass rate, so "6 of 7" can't hide a question that errored.
  const noScore = questionsIn(columns).filter(
    (q) => !current.results.some((r) => r.eval_query_id === q.id && r.passed !== null)
  ).length;
  const missingRun = hash.startsWith("#run-") && picked !== current;

  const unscored = sameTarget.filter((s) => s.finished && s.scored === 0).length;
  const unfinished = sameTarget.filter((s) => !s.finished).length;
  const otherTargets = [
    ...new Set(
      summaries
        .map((s) => s.run.target)
        .filter((t): t is string => !!t && t !== target && !systems.some((s) => s.target === t))
    ),
  ];
  const leftOut = [
    results.length > columns.length &&
      `${plural(results.length - columns.length, "earlier run")} not shown.`,
    unscored > 0 && `${plural(unscored, "run")} with no scored questions left out.`,
    unfinished > 0 && `${plural(unfinished, "unfinished run")} left out.`,
    otherTargets.length > 0 && `Runs against ${otherTargets.join(" and ")} left out.`,
  ].filter(Boolean);

  return (
    <main className="page">
      <div className="bar">
        <span className="wordmark">supabase-ai-eval</span>
        <span className="quiet">
          {plural(summaries.length, "run")} logged, newest {formatDate(newestLogged.run.started_at)}
        </span>
      </div>

      <Nav current={system?.hash ?? ""} onGo={onGo} />

      <header className="lede" aria-live="polite" aria-atomic="true">
        <h1>
          <span>
            Run {current.runNumber} {current.scored > 0 && "passed"}
          </span>{" "}
          <span>
            {current.scored > 0
              ? `${passed} of ${plural(current.scored, "question")}`
              : current.finished
                ? "scored no questions"
                : "has not finished"}
          </span>
        </h1>
        {current.passRate !== null && (
          <p className="rate">
            <strong><Count value={current.passRate} format={percentage} /></strong> of scored questions
          </p>
        )}
        <div className="about">
          <p>
            {noScore > 0 && current.scored > 0 && (
              <strong>{plural(noScore, "more question")} without a score. </strong>
            )}
            {formatDate(current.run.started_at)}
            {current.run.run_label ? `, logged as “${current.run.run_label}”` : ""}.
          </p>
          {missingRun && (
            <p className="quiet">
              The run you linked to isn’t on this sheet, so this is run {current.runNumber}.
            </p>
          )}
          {newest !== latest && (
            <p className="quiet">
              Run {newest.runNumber} is newer but{" "}
              {newest.finished ? "scored no questions" : "has not finished"}.
            </p>
          )}
        </div>
      </header>

      <Field rates={columns.map((s) => s.passRate ?? 0)} index={columns.indexOf(current)} />

      {columns.length > 0 && (
        <MarkSheet
          columns={columns}
          current={current}
          onSelect={select}
          // OpenClaw is judged on whether it stuck to the passages it was given.
          firstScore={target === "openclaw_agent" ? "Grounding" : "Retrieval"}
        />
      )}

      <footer className="notes">
        <p>
          {target === "supabase_docs" &&
            "A retrieval agent answers questions about the Supabase docs, and a judge model marks each answer. "}
          {target === "openclaw_agent" &&
            "OpenClaw answers the same questions with a skill that searches the same docs, and a judge model marks each answer. "}
          Open a question, or click a mark, to read why the judge passed or failed it. A dash
          means the question has no score in that run. {leftOut.join(" ")}
        </p>
        <p>
          {/* OpenClaw writes its reply with its own model, which the run doesn't record. */}
          {target === "openclaw_agent" ? "Skill and judge" : "Answers"} by {current.run.model_used}. Embeddings by {current.run.embed_model}.
          {current.run.git_commit ? ` Commit ${current.run.git_commit.slice(0, 7)}.` : ""}
        </p>
      </footer>
    </main>
  );
}
