import { CSSProperties, memo, useState } from "react";

const ROWS = 11;
const RAMP = ".:-=+*#%@";
const TINTS = 5;

// Repeatable value noise, so the texture is the same on every visit.
function hash(x: number, y: number) {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return s - Math.floor(s);
}
function noise(x: number, y: number) {
  const [xi, yi] = [Math.floor(x), Math.floor(y)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  const [u, v] = [ease(x - xi), ease(y - yi)];
  const top = hash(xi, yi) * (1 - u) + hash(xi + 1, yi) * u;
  const bottom = hash(xi, yi + 1) * (1 - u) + hash(xi + 1, yi + 1) * u;
  return top * (1 - v) + bottom * v;
}

// One row as runs of characters that share a tint (0 is blank).
function rowOf(rates: number[], row: number, columns: number) {
  const runs: { tint: number; text: string }[] = [];
  const up = (ROWS - row) / ROWS;
  for (let c = 0; c < columns; c++) {
    // Each run's peak sits in the middle of its share of the width.
    const at = Math.min(Math.max(((c + 0.5) / columns) * rates.length - 0.5, 0), rates.length - 1);
    const before = Math.floor(at);
    const after = Math.min(before + 1, rates.length - 1);
    const rate = rates[before] + (rates[after] - rates[before]) * (at - before);
    const n = noise(c * 0.09, row * 0.34) * 0.65 + noise(c * 0.31, row * 0.8) * 0.35;
    const density = Math.min(0.999, (rate - up) * 1.5 + 0.12 + (n - 0.5) * 0.5);
    const blank = density <= 0.04;
    const tint = blank ? 0 : Math.floor(density * TINTS) + 1;
    const char = blank ? " " : RAMP[Math.floor(density * RAMP.length)];
    const last = runs[runs.length - 1];
    if (last?.tint === tint) last.text += char;
    else runs.push({ tint, text: char });
  }
  return runs;
}

// `rates` is a comma-joined string so that picking a run doesn't redraw this.
const Skyline = memo(function Skyline({ rates, columns }: { rates: string; columns: number }) {
  const values = rates.split(",").map(Number);
  return (
    <>
      {Array.from({ length: ROWS }, (_, row) => (
        <span key={row} className="field-row">
          {rowOf(values, row, columns).map((run, i) => (
            <span key={i} className={run.tint ? `glyph-${run.tint}` : undefined}>
              {run.text}
            </span>
          ))}
        </span>
      ))}
    </>
  );
});

// The pass rate of each run, oldest to newest, as a skyline of characters lit
// over the selected run. It is decoration: the chart below holds the figures.
export function Field({ rates, index }: { rates: number[]; index: number }) {
  // Resizing across the phone breakpoint would replay the reveal, so the
  // animation is removed once it has played.
  const [revealing, setRevealing] = useState(true);
  if (rates.length === 0) return null;
  const key = rates.join();
  return (
    <div
      className={revealing ? "field is-revealing" : "field"}
      style={{ "--spot": `${((index + 0.5) / rates.length) * 100}%` } as CSSProperties}
      onAnimationEnd={() => setRevealing(false)}
      aria-hidden="true"
    >
      {[160, 56].map((columns) => (
        <div key={columns} className={columns === 160 ? "field-wide" : "field-narrow"}>
          <pre><Skyline rates={key} columns={columns} /></pre>
          {index >= 0 && <pre className="field-lit"><Skyline rates={key} columns={columns} /></pre>}
        </div>
      ))}
    </div>
  );
}
