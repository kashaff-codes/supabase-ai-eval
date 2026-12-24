import { useState } from "react";

const COLUMNS = 41;
const ROWS = 10;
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
function rowOf(rates: number[], row: number) {
  const runs: { tint: number; text: string }[] = [];
  const up = (ROWS - row) / ROWS;
  for (let c = 0; c < COLUMNS; c++) {
    const at = (c / (COLUMNS - 1)) * (rates.length - 1);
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

// The pass rate of each run, oldest to newest, as a skyline of characters. It
// is decoration: the chart below holds the figures.
export function Field({ rates }: { rates: number[] }) {
  // Hiding and showing it at the phone breakpoint would replay the reveal, so
  // the animation is removed once it has played.
  const [revealing, setRevealing] = useState(true);
  return (
    <pre
      className={revealing ? "field is-revealing" : "field"}
      onAnimationEnd={() => setRevealing(false)}
      aria-hidden="true"
    >
      {Array.from({ length: ROWS }, (_, row) => (
        <span key={row} className="field-row">
          {rowOf(rates, row).map((run, i) => (
            <span key={i} style={{ color: run.tint ? `var(--color-glyph-${run.tint})` : undefined }}>
              {run.text}
            </span>
          ))}
        </span>
      ))}
    </pre>
  );
}
