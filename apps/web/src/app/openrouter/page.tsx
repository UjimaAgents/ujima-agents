import { OpenRouterReturn } from "@/features/providers/openrouter-return";

/** Where OpenRouter sends the owner back after the sign-in. */
export default async function OpenRouterPage({ searchParams }: { searchParams: Promise<{ code?: string }> }) {
  return <OpenRouterReturn code={(await searchParams).code} />;
}
