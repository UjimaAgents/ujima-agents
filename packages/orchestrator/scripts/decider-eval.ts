// Scores who the decider wakes on labelled channel messages (decider-test-set.json).
//   bun packages/orchestrator/scripts/decider-eval.ts --kind anthropic-claude-code --model claude-haiku-4-5
// A provider with a key reads it from DECIDER_API_KEY. --rules asks no model and shows what the rules alone settle.
// The bar on clear cases: at most 1 in 20 missed, at least half of the unneeded wakes removed.
import { readFileSync } from 'node:fs';
import type { AgentTeamHandle } from '@ujima/framework';
import { selectLanguageModel } from '@ujima/llm';
import type { Message } from '@ujima/shared';
import { answerDecider, askChatModel, type Decisions } from '../src/services/decisions.js';

interface Case {
  id: string;
  kind: string;
  confidence: 'clear' | 'judgement' | 'ambiguous';
  expected: string[];
  anyOneOf?: string[];
  agents: { id: string; name: string; role: string; roleDescription: string }[];
  others: Record<string, string>;
  reportsTo: Record<string, string>;
  message: Message;
  before: Message[];
}

const flag = (name: string) => process.argv.includes(`--${name}`);
const arg = (name: string) => (flag(name) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined);
const kind = arg('kind') ?? '';
const model = flag('rules')
  ? null
  : selectLanguageModel({
      kind: kind as never,
      modelId: arg('model') ?? '',
      apiKey: process.env.DECIDER_API_KEY,
      // The same as in askDecisions.
      reasoningEffort: kind === 'anthropic-claude-code' ? ('none' as never) : undefined,
    });
const { cases } = JSON.parse(readFileSync(new URL('./decider-test-set.json', import.meta.url), 'utf8')) as { cases: Case[] };

const NOT_ASKED = new Error('not asked');
const times: number[] = [];

async function wake(c: Case): Promise<{ woken: string[]; by: string }> {
  const agents = new Map(c.agents.map((agent) => [agent.id, agent]));
  const all = [...c.before, c.message];
  const name = (id: string) => agents.get(id)?.name ?? c.others[id];
  const repo = {
    getMember: (_org: string, id: string) => (name(id) ? { id, name: name(id), roleName: id } : null),
    getMessage: (_org: string, id: string) => all.find((item) => item.id === id) ?? null,
    getOrganization: () => ({ organizationChart: { reportsTo: c.reportsTo } }),
    listMessages: () => ({ data: all }),
  };
  const team = {
    getRole: (id: string) => ({ title: agents.get(id)?.role, description: agents.get(id)?.roleDescription }),
  } as unknown as AgentTeamHandle;
  let by = 'rule';
  const decisions = {
    ask: async (_org: string, _event: string, state: object, questions: string[], names: string[] = []) => {
      by = 'model';
      if (!model) throw NOT_ASKED;
      const started = performance.now();
      const chances = await askChatModel(model, state, questions, names);
      times.push(performance.now() - started);
      // askDecisions refuses anything else, and then every agent wakes.
      if (chances.some((chance) => typeof chance !== 'number' || chance < 0 || chance > 1)) throw new Error('no answer');
      return chances as number[];
    },
  } as unknown as Decisions;
  const ids = [...agents.keys()];
  // The dispatcher: a mention of an agent wakes only that agent, and one agent alone needs no decision.
  const mentioned = c.message.mentions.filter((id) => agents.has(id) || (c.others[id] && c.others[id] !== 'Owner'));
  if (mentioned.length) return { woken: mentioned.map(name), by: 'mention' };
  if (ids.length === 1) return { woken: ids.map(name), by: 'one agent' };
  try {
    const decide = answerDecider(repo as never, { getTeam: () => team } as never, decisions);
    return { woken: ((await decide(c.message, ids)) ?? ids).map(name), by };
  } catch (error) {
    if (error === NOT_ASKED) return { woken: [], by: 'model (not asked)' };
    return { woken: ids.map(name), by: `failure: ${String(error)}` };
  }
}

const print = console.log;
console.log = () => undefined; // answerDecider logs every decision
const blank = () => ({ cases: 0, missed: 0, unneeded: 0, asleep: 0 });
const score = { clear: blank(), judgement: blank() };
const by: Record<string, number> = {};
for (const c of cases) {
  const result = await wake(c);
  by[result.by] = (by[result.by] ?? 0) + 1;
  if (c.confidence === 'ambiguous' || result.by === 'model (not asked)') continue;
  const s = score[c.confidence];
  const woke = (agent: string) => result.woken.includes(agent);
  const oneOf = c.anyOneOf ?? [];
  const missed = c.expected.some((agent) => !oneOf.includes(agent) && !woke(agent)) || (oneOf.length > 0 && !oneOf.some(woke));
  const unneeded = c.agents.map((agent) => agent.name).filter((agent) => !c.expected.includes(agent) && !oneOf.includes(agent));
  s.cases += 1;
  s.missed += Number(missed);
  s.unneeded += unneeded.length;
  s.asleep += unneeded.filter((agent) => !woke(agent)).length;
  if (missed || flag('verbose') || flag('rules')) {
    print(`${missed ? 'MISS' : 'ok  '} ${c.id} [${c.kind}] by ${result.by}: ${JSON.stringify(c.message.content.slice(0, 60))}`);
    print(`     want ${JSON.stringify(oneOf.length ? { anyOneOf: oneOf } : c.expected)} got ${JSON.stringify(result.woken)}`);
  }
}
for (const [name, s] of Object.entries(score)) {
  print(`${name.padEnd(9)} cases ${s.cases} | missed ${s.missed} | unneeded wakes removed ${s.asleep}/${s.unneeded}`);
}
times.sort((a, b) => a - b);
const at = (part: number) => Math.round(times[Math.min(times.length - 1, Math.floor(part * times.length))] ?? 0);
print(`decided by ${JSON.stringify(by)} | model ms: median ${at(0.5)}, 95 of 100 under ${at(0.95)}`);
