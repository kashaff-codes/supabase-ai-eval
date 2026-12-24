import { CSSProperties, useEffect, useState } from "react";
import type { EvalResult } from "./api";
import type { Summary } from "./App";
import { Count } from "./Count";

type Props = {
  columns: Summary[];
  current: Summary;
  onSelect: (runNumber: number) => void;
  // What the judge's first score measures for this system.
  firstScore: string;
};

type Question = { id: string; text: string; category: string | null };

const score = (n: number | null | undefined) => (n == null ? "–" : n.toFixed(2));
const seconds = (ms: number | null | undefined) =>
  ms == null ? "–" : `${(ms / 1000).toFixed(1)} s`;

const percent = (n: number | null) => (n === null ? "no" : `${Math.round(n * 100)}%`);

// Every question asked in the runs on the sheet, in the order first asked.
export function questionsIn(columns: Summary[]): Question[] {
  const seen = new Map<string, Question>();
  for (const { results } of columns) {
    for (const r of results) {
      if (!seen.has(r.eval_query_id)) {
        seen.set(r.eval_query_id, {
          id: r.eval_query_id,
          text: r.eval_queries?.query ?? "Unknown question",
          category: r.eval_queries?.category ?? null,
        });
      }
    }
  }
  return [...seen.values()];
}

// Pen strokes, not icons: the tick and cross differ in shape as well as colour.
function Mark({ result }: { result: EvalResult | undefined }) {
  if (!result || result.passed === null) {
    return (
      <>
        <span className="mark-none" aria-hidden="true" />
        <span className="visually-hidden">Not scored</span>
      </>
    );
  }
  return (
    <>
      <svg className={result.passed ? "mark mark-pass" : "mark mark-fail"} viewBox="0 0 24 24" aria-hidden="true">
        {result.passed ? (
          <path pathLength={1} d="M4.5 13.2c1.7 1.3 3.2 3.2 4.4 5.3C11.3 12.9 15 8 20 4.6" />
        ) : (
          <>
            <path pathLength={1} d="M5.2 5.6c4.3 3.7 8.9 8.3 13.3 13.2" />
            <path pathLength={1} d="M18.9 5C14.3 9 9.4 14 5.5 19.3" />
          </>
        )}
      </svg>
      <span className="visually-hidden">{result.passed ? "Passed" : "Failed"}</span>
    </>
  );
}

// A run that scored under half the questions is a spot check, not a result to
// read a trend from, so the line marks it with a hollow point.
const isPartial = (run: Summary, questionCount: number) => run.scored < questionCount / 2;

// Shares its x-axis with the run columns below: each point sits over its run.
function Trend({ columns, current }: { columns: Summary[]; current: Summary }) {
  const n = columns.length;
  const line = (pick: (s: Summary) => number | null) =>
    columns
      .map((s, i) => ({ x: i + 0.5, v: pick(s) }))
      .filter((p): p is { x: number; v: number } => p.v !== null)
      .map((p) => `${p.x},${100 - p.v * 100}`)
      .join(" ");
  const index = columns.indexOf(current);
  const questionCount = questionsIn(columns).length;
  // Moves a layer the size of the plot, so the points glide without relayout.
  const at = (v: number): CSSProperties => ({
    transform: `translate(${((index + 0.5) / n) * 100}%, ${100 - v * 100}%)`,
  });
  return (
    <div className="trend">
      {[100, 50, 0].map((t) => (
        <span key={t} className="tick" style={{ top: `${100 - t}%` }} aria-hidden="true">
          {t}%
        </span>
      ))}
      <svg
        className="trend-lines"
        viewBox={`0 0 ${n} 100`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`Pass rate and average answer accuracy by run. ${columns
          .map((s) => `Run ${s.runNumber}: ${percent(s.passRate)} passed, ${percent(s.avgAccuracy)} accuracy, ${s.scored} scored`)
          .join(". ")}.`}
      >
        {[0, 50, 100].map((y) => (
          <line key={y} className="grid" x1={0} x2={n} y1={y} y2={y} />
        ))}
        <g className="ink">
          <polyline className="line-accuracy" points={line((s) => s.avgAccuracy)} />
          <polyline className="line-pass" points={line((s) => s.passRate)} />
        </g>
      </svg>
      {columns.map(
        (s, i) =>
          s !== current &&
          s.passRate !== null &&
          isPartial(s, questionCount) && (
            <span
              key={s.run.id}
              className="dot dot-partial"
              style={{ left: `${((i + 0.5) / n) * 100}%`, top: `${100 - s.passRate * 100}%` }}
              aria-hidden="true"
            />
          )
      )}
      {index >= 0 && current.avgAccuracy !== null && (
        <span className="point" style={at(current.avgAccuracy)} aria-hidden="true">
          <span className="dot dot-accuracy" />
        </span>
      )}
      {index >= 0 && current.passRate !== null && (
        <span className="point" style={at(current.passRate)} aria-hidden="true">
          <span className="dot dot-pass" />
        </span>
      )}
    </div>
  );
}

// The judge's own words, as run_eval.py stored them with the score.
function Why({ result, runNumber }: { result: EvalResult | undefined; runNumber: number }) {
  const scored = result && result.passed !== null;
  return (
    <div className="why-note">
      <p className="why-title">
        {scored
          ? `Why the judge ${result.passed ? "passed" : "failed"} it in run ${runNumber}`
          : `Not scored in run ${runNumber}`}
      </p>
      <p>
        {result?.judge_reasoning ||
          (scored ? "The judge left no note for this one." : "Without a score, there is no note from the judge.")}
      </p>
    </div>
  );
}

export function MarkSheet({ columns, current, onSelect, firstScore }: Props) {
  // On load the sheet is marked run by run, then rests. Picking a run ends that
  // early, so it never makes anyone wait, and re-marks only the picked column.
  const [marking, setMarking] = useState(true);
  const [picked, setPicked] = useState(false);
  // The question whose note from the judge is open.
  const [open, setOpen] = useState<string | null>(null);
  const questions = questionsIn(columns);
  // Time per run shrinks as runs are added, so the whole thing stays under 2s.
  const step = Math.min(170, 1360 / columns.length);
  const lastMark = (columns.length - 1) * step + (questions.length - 1) * 22 + 400;
  const duration = Math.max(lastMark, columns.length * step + 400) + 50;
  useEffect(() => {
    const timer = window.setTimeout(() => setMarking(false), duration);
    return () => window.clearTimeout(timer);
  }, [duration]);

  const pick = (runNumber: number) => {
    setMarking(false);
    setPicked(true);
    onSelect(runNumber);
  };

  // A click on a mark asks about that mark: its run, and why it passed or failed.
  const pickMark = (run: Summary, q: Question) => {
    if (run !== current) pick(run.runNumber);
    setOpen(run === current && open === q.id ? null : q.id);
  };

  const n = columns.length;
  const index = columns.indexOf(current);
  const resultFor = (run: Summary, q: Question) =>
    run.results.find((r) => r.eval_query_id === q.id);

  return (
    <div
      className={`sheet${marking ? " is-marking" : ""}${picked ? " is-picked" : ""}`}
      style={{ "--n": n, "--n3": n * 3, "--at": index, "--step": `${step}ms` } as CSSProperties}
    >
      {index >= 0 && <span className="band" aria-hidden="true" />}
      {/* Explicit roles: laying table rows out as a grid drops them in some browsers. */}
      <table role="table">
        <caption className="visually-hidden">
          Every question against every run, with scores for run {current.runNumber}
        </caption>
        <thead role="rowgroup">
          <tr role="row" className="row row-summary">
            <td role="cell" className="legend">
              <span><i className="key key-pass" />Pass rate</span>
              <span><i className="key key-accuracy" />Average answer accuracy</span>
              {columns.some((s) => isPartial(s, questions.length)) && (
                <span><i className="key-partial" />Under half the questions scored</span>
              )}
            </td>
            <td role="cell" className="trend-cell" colSpan={n} aria-colspan={n}>
              <Trend columns={columns} current={current} />
            </td>
            <td role="cell" className="average" data-label={`Avg ${firstScore.toLowerCase()}`}><Count value={current.avgRetrieval} format={score} /></td>
            <td role="cell" className="average" data-label="Avg accuracy"><Count value={current.avgAccuracy} format={score} /></td>
            <td role="cell" className="average" data-label="Avg latency"><Count value={current.avgLatency} format={seconds} /></td>
          </tr>
          <tr role="row" className="row row-head">
            <th role="columnheader" scope="col" className="question">
              Question <span className="run-label" aria-hidden="true">Run</span>
            </th>
            {columns.map((s) => (
              <th role="columnheader" scope="col" key={s.run.id} className="run">
                <button
                  type="button"
                  aria-pressed={s === current}
                  aria-label={`Run ${s.runNumber}, ${s.run.run_label || "unlabelled"}`}
                  title={s.run.run_label || undefined}
                  onClick={() => pick(s.runNumber)}
                >
                  <span>{s.runNumber}</span>
                </button>
              </th>
            ))}
            <th role="columnheader" scope="col" className="metric">{firstScore}</th>
            <th role="columnheader" scope="col" className="metric">Accuracy</th>
            <th role="columnheader" scope="col" className="metric">Latency</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          {questions.map((q, row) => {
            const r = resultFor(current, q);
            return (
              <tr role="row" key={q.id} className="row" style={{ "--row": row } as CSSProperties}>
                <th role="rowheader" scope="row" className="question">
                  <button
                    type="button"
                    aria-expanded={open === q.id}
                    aria-controls={`why-${q.id}`}
                    onClick={() => setOpen(open === q.id ? null : q.id)}
                  >
                    <span>
                      {q.text}
                      {q.category && <span className="category">{q.category}</span>}
                    </span>
                    <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true">
                      <path d="M4 6.2l4 4 4-4" />
                    </svg>
                  </button>
                </th>
                {columns.map((s, col) => (
                  <td
                    role="cell"
                    key={s.run.id}
                    className={s === current ? "cell is-current" : "cell"}
                    style={{ "--delay": `${col * step + row * 22}ms` } as CSSProperties}
                    onClick={() => pickMark(s, q)}
                  >
                    <Mark result={resultFor(s, q)} />
                  </td>
                ))}
                {r ? (
                  <>
                    <td role="cell" className="metric" data-label={firstScore}><span key={current.run.id} className="swap">{score(r.retrieval_relevance)}</span></td>
                    <td role="cell" className="metric" data-label="Accuracy"><span key={current.run.id} className="swap">{score(r.answer_accuracy)}</span></td>
                    <td role="cell" className="metric" data-label="Latency"><span key={current.run.id} className="swap">{seconds(r.latency_ms)}</span></td>
                  </>
                ) : (
                  <td role="cell" className="metric metric-none" colSpan={3} aria-colspan={3}>
                    <span key={current.run.id} className="swap">Not scored in run {current.runNumber}</span>
                  </td>
                )}
                <td
                  role="cell"
                  id={`why-${q.id}`}
                  className={open === q.id ? "why is-open" : "why"}
                  colSpan={n + 4}
                  aria-colspan={n + 4}
                >
                  <div>
                    <Why key={current.run.id} result={r} runNumber={current.runNumber} />
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot role="rowgroup">
          <tr role="row" className="row row-foot">
            <th role="rowheader" scope="row" className="question">Passed</th>
            {columns.map((s) => (
              <td role="cell" key={s.run.id} className={s === current ? "cell is-current" : "cell"} onClick={() => pick(s.runNumber)}>
                {s.results.filter((r) => r.passed === true).length}/{s.scored}
              </td>
            ))}
          </tr>
        </tfoot>
      </table>
    </div>
  );
}
