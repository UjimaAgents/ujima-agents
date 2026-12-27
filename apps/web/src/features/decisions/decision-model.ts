import { DIRECT_BILLING, ROUTERS, type DiscoveredModel } from "@ujima/shared/browser";

/** `face` is from `agentIndex`. */
export type DecidedAgent = { id: string; name: string; face: number };

const billing = Object.entries({ ...ROUTERS, ...DIRECT_BILLING });

/** Where to add credit, when a problem says that there is none. */
export const creditUrl = (problem: string, provider?: string) =>
  billing.find(([, { label }]) => problem.startsWith(`${label} has no credit`))?.[1].creditPage ??
  billing.find(([kind]) => kind === provider)?.[1].creditPage;

/** "TypeSafe: Jev Latest" is the model Jev of TypeSafe. */
export function modelTitle({ id, name = id }: Pick<DiscoveredModel, "id" | "name">) {
  const [maker, title] = name.includes(": ") ? name.split(": ", 2) : ["", name];
  return { maker: maker!, title: title!.replace(/ (Latest|\(free\))$/i, "") };
}

/** What a model reads for one message: the message, a few earlier ones and one question for each agent. */
const TOKENS_PER_MESSAGE = 1_500;

export function pricePerThousandMessages({ inputPrice }: Pick<DiscoveredModel, "inputPrice">): string {
  if (inputPrice === undefined) return "";
  if (inputPrice === 0) return "Free";
  const cents = (inputPrice * TOKENS_PER_MESSAGE) / 10;
  if (cents >= 100) return `$${(cents / 100).toFixed(2)}`;
  return cents < 1.5 ? "1 cent" : `${Math.round(cents)} cents`;
}
