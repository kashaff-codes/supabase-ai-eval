import { useEffect, useRef, useState } from "react";

const DURATION = 480;

// Runs from the last value to the new one when the selection changes. The first
// value shows at once, and screen readers only ever get the real figure.
export function Count({ value, format }: { value: number | null; format: (n: number | null) => string }) {
  const [shown, setShown] = useState(value);
  const from = useRef(value);

  useEffect(() => {
    const start = from.current;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (start === value) return;
    if (start === null || value === null || still) {
      from.current = value;
      setShown(value);
      return;
    }
    let frame = 0;
    let began: number | null = null;
    const tick = (now: number) => {
      began ??= now;
      const t = Math.min(1, (now - began) / DURATION);
      from.current = t === 1 ? value : start + (value - start) * (1 - (1 - t) ** 4);
      setShown(from.current);
      if (t < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [value]);

  return (
    <>
      <span aria-hidden="true">{format(shown)}</span>
      <span className="visually-hidden">{format(value)}</span>
    </>
  );
}
