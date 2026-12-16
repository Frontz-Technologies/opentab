"use client";

import { Component, type ComponentType, type ReactNode } from "react";
import type { z } from "zod";
import { ClientsCard } from "./clients-card";
import { ExpenseCard } from "./expense-card";
import { GenericToolCard } from "./generic-card";
import {
  checklistView,
  exceptionsView,
  searchView,
  syncView,
  taxView,
  vatView,
} from "./generic-views";
import { RevenueCard } from "./revenue-card";
import { UnpaidCard } from "./unpaid-card";
import { clientsView, expenseView, revenueView, unpaidView } from "./views";

type Entry = {
  view: z.ZodType;
  Card: ComponentType<{ data: never }>;
};

/** Card per catalogue tool name. A tool without an entry has no card yet. */
export const TOOL_CARDS: Record<string, Entry> = {
  get_revenue_summary: { view: revenueView, Card: RevenueCard as never },
  list_top_clients: { view: clientsView, Card: ClientsCard as never },
  list_unpaid_invoices: { view: unpaidView, Card: UnpaidCard as never },
  get_expense_breakdown: { view: expenseView, Card: ExpenseCard as never },
  list_expense_exceptions: {
    view: exceptionsView,
    Card: GenericToolCard as never,
  },
  get_vat_position: { view: vatView, Card: GenericToolCard as never },
  get_sync_status: { view: syncView, Card: GenericToolCard as never },
  search_documents: { view: searchView, Card: GenericToolCard as never },
  get_tax_set_aside: { view: taxView, Card: GenericToolCard as never },
  get_accountant_checklist: {
    view: checklistView,
    Card: GenericToolCard as never,
  },
};

/** One bad card must not take the thread down: it renders `fallback`. */
class CardBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

/**
 * The card for a stored or fresh tool result, or `fallback` when the tool
 * has no card, the output no longer matches what the card reads (an older or
 * newer tool version) or the card fails to render.
 */
export function ToolResultCard({
  toolName,
  output,
  fallback,
}: {
  toolName: string;
  output: unknown;
  fallback: ReactNode;
}) {
  const entry = Object.hasOwn(TOOL_CARDS, toolName)
    ? TOOL_CARDS[toolName]
    : undefined;
  const parsed = entry?.view.safeParse(output);
  if (!entry || !parsed?.success) return fallback;
  const { Card } = entry;
  return (
    <CardBoundary fallback={fallback}>
      <Card data={parsed.data as never} />
    </CardBoundary>
  );
}
