export interface Usage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export const noUsage = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  };
}

interface ApiUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
}

export const fromApi = (u: ApiUsage): Usage => ({
  input: u.input_tokens,
  output: u.output_tokens,
  cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
});

/** US dollars per million tokens: https://platform.claude.com/docs/en/about-claude/pricing (read 2026-12-27). */
const PRICES: Record<string, Usage> = {
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 },
  "claude-sonnet-5": { input: 2, output: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
};

export const knownModels = Object.keys(PRICES);

/** Cost of ONE request. Price per request, not per answer: Haiku 5.5 costs five times more above 100k prompt tokens. */
export function costUsd(model: string, u: Usage): number {
  const price = PRICES[model];
  if (!price) throw new Error(`No price for ${model}. Add it to src/usage.ts. Known: ${knownModels.join(", ")}`);
  const prompt = u.input + u.cacheRead + u.cacheWrite;
  const tier = model === "claude-haiku-5-5" && prompt > 100_000 ? 5 : 1;
  const total =
    u.input * price.input + u.output * price.output + u.cacheRead * price.cacheRead + u.cacheWrite * price.cacheWrite;
  return (total * tier) / 1_000_000;
}
