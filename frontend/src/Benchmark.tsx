import { CSSProperties, ReactNode, useState } from "react";
import data from "./bench-summary.json";
import { Count } from "./Count";
import { Field } from "./Field";

type Model = (typeof data.models)[number];
type Setup = Model["setups"][number];

const SETUP_NAMES: Record<string, string> = {
  "no-tools": "No tools",
  "docs-search": "Docs search",
  skills: "Agent skills",
  "docs-and-skills": "Docs and skills",
};
const SETUP_NOTES: Record<string, string> = {
  "no-tools": "What the model already knows",
  "docs-search": "Supabase’s MCP server",
  skills: "Supabase’s published skills",
  "docs-and-skills": "Both together",
};
const AREA_NAMES: Record<string, string> = {
  "access-rules": "Access rules",
  auth: "Auth",
  "functions-storage-realtime": "Functions, Storage, Realtime",
  migrations: "Migrations and branches",
  pooling: "Connections and pooling",
  vectors: "Vector search",
};

const MODEL_NAMES: Record<string, string> = {
  "claude-haiku-5-5": "Haiku 5.5",
  "claude-sonnet-5-6": "Sonnet 5.6",
  "claude-opus-5-6": "Opus 5.6",
};
const nameOf = (m: Model) => MODEL_NAMES[m.model] ?? m.model;

const percent = (n: number | null) => `${Math.round((n ?? 0) * 100)}%`;
const points = (n: number) => {
  const rounded = Math.round(n * 100);
  return rounded === 0 ? "0" : `${rounded < 0 ? "−" : "+"}${Math.abs(rounded)}`;
};
const gainOf = (s: Setup) => ("gain" in s ? s.gain : undefined);
// The whole interval on one side of zero: a difference the runs can vouch for.
const isClear = (g: { low: number; high: number }) => g.low > 0 || g.high < 0;

function LineHead({ gain }: { gain: boolean }) {
  return (
    <li className="setup setup-head" aria-hidden="true">
      <span />
      <span className="scale"><span>0%</span><span>50%</span><span>100%</span></span>
      {gain && <span className="fact">vs no tools</span>}
      <span className="fact">Wrong advice</span>
      <span className="fact">1,000 answers</span>
      <span className="fact">Typical time</span>
    </li>
  );
}

interface LineProps {
  setup: Setup;
  name: string;
  note: string;
  lead?: boolean;
  /** Whether this table compares setups with the baseline. */
  compared?: boolean;
}

function SetupLine({ setup: s, name, note, lead, compared }: LineProps) {
  const gain = gainOf(s);
  return (
    <li className={lead ? "setup is-best" : "setup"}>
      <span className="setup-name">
        <strong>{name}</strong>
        <span className="quiet">{note}</span>
      </span>
      <span
        className="track"
        style={{ "--mean": s.passRate.mean, "--low": s.passRate.low, "--high": s.passRate.high } as CSSProperties}
        title={`95% interval: ${percent(s.passRate.low)} to ${percent(s.passRate.high)}`}
      >
        <span className="interval" />
        <span className="mean" />
        <span className="track-value">
          {percent(s.passRate.mean)}
          <span className="visually-hidden">
            {" "}right, 95% interval {percent(s.passRate.low)} to {percent(s.passRate.high)}
          </span>
        </span>
      </span>
      {compared && (
        <span className="fact" data-label="vs no tools">
          {gain ? points(gain.mean) : "–"}
          {gain && !isClear(gain) && <small>could be chance</small>}
        </span>
      )}
      <span className="fact" data-label="Wrong advice">{percent(s.wrongRate)}</span>
      <span className="fact" data-label="1,000 answers">${(s.costPerAnswer * 1000).toFixed(2)}</span>
      <span className="fact" data-label="Typical time">{s.medianSeconds.toFixed(1)} s</span>
    </li>
  );
}

// Models measured in more than one setup can show what the tools add.
const COMPARED = data.models.filter((m) => m.setups.length > 1);
// The single most useful tool on the smallest model, beside every model on its own.
const SMALL = data.models[0];
const SMALL_DOCS = SMALL.setups.find((s) => s.setup === "docs-search");
const ALONE = data.models.map((m) => ({ model: m, setup: m.setups[0] }));

export function Benchmark({ nav }: { nav: ReactNode }) {
  const [index, setIndex] = useState(0);
  const model = COMPARED[index];
  const setups = model.setups;
  const baseline = setups[0];
  // Leads with one tool, not the pair: "both" is only ever a hair away from the better half.
  const tools = setups.filter((s) => s !== baseline && s.setup !== "docs-and-skills");
  const lead = tools.reduce((a, b) => (b.passRate.mean > a.passRate.mean ? b : a));
  const answers = data.models.reduce((n, m) => n + m.answers, 0);
  const leadGain = gainOf(lead)!;
  const helps = leadGain.mean > 0 && isClear(leadGain);
  const counts = [...new Set(data.models.flatMap((m) => m.setups.map((s) => s.runs)))].sort();
  const rounds = counts.length > 1 ? `${counts[0]} to ${counts[counts.length - 1]}` : counts[0];
  const style = { "--setups": setups.length } as CSSProperties;

  return (
    <main className="page">
      <div className="bar">
        <span className="wordmark">supabase-ai-eval</span>
        <span className="quiet">
          {data.questions.length} questions, {answers.toLocaleString("en-US")} graded answers
        </span>
      </div>
      {nav}

      <header className="lede" aria-live="polite" aria-atomic="true">
        <h1>
          <span>{nameOf(model)}</span> <span>with {SETUP_NAMES[lead.setup].toLowerCase()}</span>
        </h1>
        <p className="rate">
          <strong><Count value={lead.passRate.mean} format={percent} /></strong> of answers fully right
        </p>
        <div className="about">
          <p>
            <strong>Without tools it gets {percent(baseline.passRate.mean)}.</strong>{" "}
            {helps
              ? "That gap is larger than chance explains."
              : "That difference is small enough to be chance."}
          </p>
        </div>
      </header>

      <Field rates={setups.map((s) => s.passRate.mean)} index={setups.indexOf(lead)} />

      <section className="sheet" style={style} aria-labelledby="setups-title">
        <div className="sheet-head">
          <h2 id="setups-title">Same model, same questions, different tools</h2>
          {COMPARED.length > 1 && (
            <div className="systems models" role="group" aria-label="Model">
              {COMPARED.map((m, i) => (
                <button key={m.model} type="button" aria-pressed={i === index} onClick={() => setIndex(i)}>
                  <span>{nameOf(m)}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <ul className="setups">
          <LineHead gain />
          {setups.map((s) => (
            <SetupLine key={s.setup} setup={s} name={SETUP_NAMES[s.setup]} note={SETUP_NOTES[s.setup]} lead={s === lead} compared />
          ))}
        </ul>
      </section>

      {SMALL_DOCS && ALONE.length > 1 && (
        <section className="sheet" aria-labelledby="models-title">
          <div className="sheet-head">
            <h2 id="models-title">A small model with docs, or a bigger one without?</h2>
          </div>
          <ul className="setups setups-plain">
            <LineHead gain={false} />
            <SetupLine setup={SMALL_DOCS} name={nameOf(SMALL)} note="With docs search" lead />
            {ALONE.map(({ model: m, setup }) => (
              <SetupLine key={m.model} setup={setup} name={nameOf(m)} note="No tools" />
            ))}
          </ul>
        </section>
      )}

      <section className="sheet areas" style={style} aria-labelledby="areas-title">
        <h2 id="areas-title">Where the tools help, by topic</h2>
        <div className="area-line area-head">
          <span />
          {setups.map((s) => <span key={s.setup}>{SETUP_NAMES[s.setup]}</span>)}
        </div>
        {baseline.byArea.map(({ area, questions }) => (
          <details key={area}>
            <summary className="area-line">
              <span className="area-name">
                <svg className="chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" /></svg>
                <span>{AREA_NAMES[area] ?? area} <span className="quiet">{questions}</span></span>
              </span>
              {setups.map((s) => (
                <span key={s.setup} className="fact" data-label={SETUP_NAMES[s.setup]}>
                  {percent(s.byArea.find((a) => a.area === area)?.passRate ?? 0)}
                </span>
              ))}
            </summary>
            <ul>
              {data.questions.filter((q) => q.area === area).map((q) => (
                <li key={q.id} className="area-line">
                  <span className="asked">
                    {q.question}{" "}
                    <a href={q.source} target="_blank" rel="noreferrer">Source</a>
                  </span>
                  {setups.map((s) => {
                    const share = (s.byQuestion as Record<string, number>)[q.id] ?? 0;
                    return (
                      <span key={s.setup} className={share === 0 ? "fact is-zero" : "fact"} data-label={SETUP_NAMES[s.setup]}>
                        {Math.round(share * s.runs)} of {s.runs}
                      </span>
                    );
                  })}
                </li>
              ))}
            </ul>
          </details>
        ))}
      </section>

      <footer className="notes">
        <p>
          Each question was asked {rounds} times per setup. An answer counts as right only if it states every fact
          the documentation gives for that question. The bars show the 95% interval. Wrong advice means the answer
          contradicted the documentation or recommended something harmful.
        </p>
        <p>
          Judged by {model.judgeModel}, which never sees which setup wrote the answer. Supabase MCP server{" "}
          {model.mcpServerVersion}, skills at commit {model.skillsCommit.slice(0, 7)}. Measured {model.date}.{" "}
          <a href="https://github.com/kashaff-codes/supabase-ai-eval/tree/main/bench">Questions, grades and code</a>
        </p>
      </footer>
    </main>
  );
}
