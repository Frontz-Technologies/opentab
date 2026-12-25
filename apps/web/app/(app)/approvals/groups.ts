import type { CardModel } from "@/components/ai/proposal-model";

export interface AppGroup {
  clientId: string;
  host: string | null;
  /** False when the client id is no address: nothing vouches for the host. */
  hostVerified: boolean;
  name: string | null;
  cards: CardModel[];
}

/**
 * One group per connected app, in the order of its newest suggestion; the
 * `focus` suggestion (from `?id=`) is first, and so is its app. Items come
 * newest first.
 */
export function groupByApp(
  items: { id: string; clientId: string }[],
  cards: Map<string, CardModel>,
  focus: string | null,
): AppGroup[] {
  const ordered = [...items].sort(
    (a, b) => Number(b.id === focus) - Number(a.id === focus),
  );
  const groups = new Map<string, AppGroup>();
  for (const item of ordered) {
    const card = cards.get(item.id);
    if (!card) continue;
    const group = groups.get(item.clientId);
    if (group) {
      group.cards.push(card);
      continue;
    }
    const source = card.source.kind === "app" ? card.source : null;
    groups.set(item.clientId, {
      clientId: item.clientId,
      host: source?.host ?? null,
      hostVerified: source?.verified ?? false,
      name: source?.name ?? null,
      cards: [card],
    });
  }
  return [...groups.values()];
}
