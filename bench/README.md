# Supabase agent benchmark

Do Supabase's own AI tools make an agent's answers better, and what do they cost?
The same model answers the same questions in four setups. Only the tools differ:

| Setup | What the model gets |
|---|---|
| `no-tools` | Nothing. This is the baseline every other setup has to beat |
| `docs-search` | `search_docs` from [Supabase's MCP server](https://github.com/supabase/mcp), the real package running in-process with only its docs feature on |
| `skills` | [Supabase's agent skills](https://github.com/supabase/agent-skills), pinned to one commit. Names and descriptions up front, files read on demand |
| `docs-and-skills` | Both |

The results are on the [dashboard](https://supabase-ai-eval.vercel.app) and in [`results/`](results).

## Run it

Needs Node 22.18 or later, and `ANTHROPIC_API_KEY` in the repo's `.env` or your environment.

```bash
cd bench
npm install
npm run bench -- run --model claude-haiku-5-5 --only rls-view --runs 1 --max-usd 0.10   # a quick look
npm run bench -- run --model claude-haiku-5-5 --max-usd 9 --name haiku                  # everything, 5 runs each
npm run bench -- publish --name haiku                                                   # results + website summary
npm run gate                                                                            # what CI runs
```

`run` stops at `--max-usd` and picks up where it left off when you run it again.
Full answers, tool calls and the judge's reasons are kept in `.runs/`.

## How an answer is graded

Each question lists the facts its documentation gives. A judge model says, for each
fact, whether the answer states it, leaves it out or contradicts it. Code then
decides: an answer passes only when every fact is stated and no listed bad advice
is given. The judge is not told which setup wrote the answer.

- **Repeats.** Every question is asked several times, because one answer says little about a model that varies.
- **Spread.** Intervals come from resampling questions, not answers. Five answers to one question are not five independent pieces of evidence.
- **Gain.** Setups are compared question by question, which takes out the noise of some questions being harder.
- **Errors.** A timeout or API failure is never a score. It stays out of the log and is retried. Refusals and cut-off answers count as not passed and are reported on their own.
- **Cost.** Taken from the token counts the API returns, priced per request, with cached tokens at their own price. Judging is counted apart.

`npm run bench -- check-judge --max-usd 1` tests the judge itself: for every question
it grades one answer that must pass and one that must fail.

## The quality gate

CI fails a pull request when:

- a question, prompt, tool version or setting changed and the results were not measured again
- a setup drops by 5 points or more, and the drop is larger than the noise
- a setup does worse than having no tools
- an answer costs over 50% more than before
- results are missing or incomplete

It reads the committed results, so it needs no API key and costs nothing.

## Add a question

1. Pick the file in [`cases/`](cases) for the topic and add an entry:

   ```yaml
   - id: rls-view-leak                 # lowercase words with dashes, never reused
     question: >-                      # how a developer would put it: the symptom, not the diagnosis
       I added a view on top of my invoices table, and now every signed-in user can see
       everyone's invoices through it. Why, and how do I fix it?
     facts:                            # 1 to 4; the answer must state every one
       - The view runs with its owner's privileges, so the caller's RLS policies do not apply.
       - The fix is to set security_invoker = true on the view.
     traps:                            # optional: advice that fails the answer whatever else it says
       - Recommends turning RLS off on the table.
     source:
       url: https://supabase.com/docs/guides/database/postgres/row-level-security
       quote: by setting `security_invoker = true`    # word for word from that page
   ```

2. `npm run check-sources` confirms the quote is really on the page.
3. Try it: `npm run bench -- run --only rls-view-leak --runs 3 --max-usd 0.50 --name try`
4. Read the answers in `.runs/try.jsonl`. If a good answer failed, the facts are too strict or say two things at once.
5. Run the full benchmark and `publish` it. The gate stays red until you do.

A good question has one right answer in the docs, does not give it away, and is
something people really hit. Prefer ones where the obvious answer is wrong.

## Add a setup

Add its name to `SETUPS` in [`src/setups.ts`](src/setups.ts) and build its tools in
`openSetup`. Any MCP server works through `mcpTools()`. Keep `SYSTEM` the same, or the
comparison no longer measures the tools.

## What this does not measure

- Whether an agent can do the work. It grades explanations, not a changed database. Supabase's own [evals](https://github.com/supabase/evals) do that.
- Skills as they are meant to be used. They tell the agent to look things up and run commands; here `skills` alone can only read the skill files.
- Every kind of question. One person wrote these from the docs, so they lean towards what the docs cover, which favours docs search.
