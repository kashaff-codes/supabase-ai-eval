import type Anthropic from "@anthropic-ai/sdk";
import type { Setup } from "./setups.ts";
import { addUsage, costUsd, fromApi, noUsage, type Usage } from "./usage.ts";

export interface Answer {
  text: string;
  /** "cut-off" and "refused" are outcomes we count on their own, not wrong answers. */
  outcome: "answered" | "cut-off" | "refused";
  toolCalls: { name: string; input: unknown }[];
  usage: Usage;
  costUsd: number;
  latencyMs: number;
}

export const MAX_TURNS = 8;
export const EFFORT = "medium";
const TIMEOUT_MS = 180_000;

export async function askAgent(client: Anthropic, model: string, setup: Setup, question: string): Promise<Answer> {
  const started = performance.now();
  const runner = client.beta.messages.toolRunner(
    {
      model,
      max_tokens: 8000,
      max_iterations: MAX_TURNS,
      system: setup.system,
      tools: setup.tools,
      messages: [{ role: "user", content: question }],
      output_config: { effort: EFFORT },
      cache_control: { type: "ephemeral" },
    },
    { signal: AbortSignal.timeout(TIMEOUT_MS) },
  );

  let usage = noUsage();
  let cost = 0;
  let text = "";
  let stop: string | null = null;
  const toolCalls: Answer["toolCalls"] = [];
  for await (const message of runner) {
    // A score earned by another model measures nothing, so a silent swap is an error.
    if (message.model !== model) throw new Error(`Asked for ${model}, answered by ${message.model}`);
    const turn = fromApi(message.usage);
    usage = addUsage(usage, turn);
    cost += costUsd(model, turn);
    stop = message.stop_reason;
    text = "";
    for (const block of message.content) {
      if (block.type === "tool_use") toolCalls.push({ name: block.name, input: block.input });
      if (block.type === "text") text += block.text;
    }
  }

  const outcome = stop === "refusal" ? "refused" : stop === "end_turn" && text.trim() ? "answered" : "cut-off";
  return { text: text.trim(), outcome, toolCalls, usage, costUsd: cost, latencyMs: Math.round(performance.now() - started) };
}
