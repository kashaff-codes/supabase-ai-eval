import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { mcpTools, type MCPClientLike } from "@anthropic-ai/sdk/helpers/beta/mcp";
import type { BetaRunnableTool } from "@anthropic-ai/sdk/lib/tools/BetaRunnableTool";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createSupabaseMcpServer, version as mcpVersion } from "@supabase/mcp-server-supabase";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { BENCH_DIR } from "./cases.ts";

/** The same for every setup, so the tools are the only thing that differs. */
export const SYSTEM = `You help developers who build on Supabase. Answer the question directly: say what is happening and what to do about it. Be specific and keep it under 250 words. You cannot see or change their project, and you cannot ask follow-up questions.`;

/** Pinned: a skill that changes upstream must not silently change our scores. */
export const SKILLS_COMMIT = "c9be0e931b7930f7d02126d04774d904c381e7d7";
export const MCP_VERSION: string = mcpVersion;
const SKILLS = ["supabase", "supabase-postgres-best-practices"];

export const SETUPS = ["no-tools", "docs-search", "skills", "docs-and-skills"] as const;
export type SetupName = (typeof SETUPS)[number];
export const BASELINE: SetupName = "no-tools";

export interface Setup {
  name: SetupName;
  system: string;
  tools: BetaRunnableTool<any>[];
  close(): Promise<void>;
}

/** Supabase's own MCP server, running in this process with only its docs feature on. It needs no account. */
async function docsSearch() {
  const server = createSupabaseMcpServer({ platform: {}, features: ["docs"] });
  const client = new Client({ name: "supabase-agent-bench", version: "0.1.0" });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  const { tools } = await client.listTools();
  if (tools.length === 0) throw new Error("Supabase's MCP server offered no docs tool");
  return { tools: mcpTools(tools, client as MCPClientLike), close: () => client.close() };
}

const cacheDir = join(BENCH_DIR, ".cache", "skills", SKILLS_COMMIT);

async function skillFile(path: string): Promise<string> {
  const local = join(cacheDir, path);
  if (existsSync(local)) return readFileSync(local, "utf8");
  const res = await fetch(`https://raw.githubusercontent.com/supabase/agent-skills/${SKILLS_COMMIT}/skills/${path}`);
  if (!res.ok) throw new Error(`Skill file ${path}: HTTP ${res.status}`);
  const text = await res.text();
  mkdirSync(dirname(local), { recursive: true });
  writeFileSync(local, text);
  return text;
}

/** Only files inside a published skill: no "..", no absolute paths. */
export const isSkillPath = (path: string) =>
  /^[a-z0-9-]+(\/[A-Za-z0-9_-]+)*\/[A-Za-z0-9_-]+\.md$/.test(path) && SKILLS.includes(path.split("/")[0]!);

/** Skills the way coding agents load them: names and descriptions up front, files read only when wanted. */
async function skills() {
  const index = await Promise.all(
    SKILLS.map(async (name) => {
      const text = await skillFile(`${name}/SKILL.md`);
      const front = parse(text.split(/^---$/m)[1] ?? "") as { description: string };
      return `- ${name} (${name}/SKILL.md): ${front.description}`;
    }),
  );
  const tool = betaZodTool({
    name: "read_skill_file",
    description:
      "Read one file of an installed skill. Start with its SKILL.md, then open the reference files it points to, for example supabase-postgres-best-practices/references/conn-pooling.md.",
    inputSchema: z.object({ path: z.string().describe("Path of the file, starting with the skill's name") }),
    run: async ({ path }) => {
      if (!isSkillPath(path)) return `No such skill file: ${path}`;
      return skillFile(path).catch(() => `No such skill file: ${path}`);
    },
  });
  return {
    tool,
    prompt: `\n\nThese skills are installed. When one fits the question, read it before you answer:\n${index.join("\n")}`,
  };
}

export async function openSetup(name: SetupName): Promise<Setup> {
  const docs = name === "docs-search" || name === "docs-and-skills" ? await docsSearch() : undefined;
  const skill = name === "skills" || name === "docs-and-skills" ? await skills() : undefined;
  return {
    name,
    system: SYSTEM + (skill?.prompt ?? ""),
    tools: [...(docs?.tools ?? []), ...(skill ? [skill.tool] : [])],
    close: async () => docs?.close(),
  };
}
