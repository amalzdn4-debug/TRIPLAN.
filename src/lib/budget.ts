/**
 * Budget tracker maths (pure, unit-tested). Works only with the traveller's own numbers: the budget
 * they set and the costs they enter. Nothing is estimated and no currency is converted.
 * Money is handled in integer cents to avoid rounding errors.
 */
export const EXPENSE_CATEGORIES = ["accommodation", "food", "activities", "transport", "shopping", "other"] as const;
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number];

export interface Expense {
  id: string;
  amount: number; // in the trip currency
  category: ExpenseCategory;
  dayIndex: number | null;
  note: string;
  paidBy: string | null; // participant id
  createdAt: string;
}
export interface Participant {
  id: string;
  name: string;
}

export interface BudgetInput {
  budgetTotal: number | null;
  budgetPerPerson?: number | null;
  budgetSplit?: { accommodation?: number | null; food?: number | null; activities?: number | null; transport?: number | null } | null;
  travellers: number;
  days: number;
}

const cents = (x: number) => Math.round(x * 100);
const money = (c: number) => c / 100;

export function budgetPlan(b: BudgetInput) {
  const travellers = Math.max(1, b.travellers);
  const total = b.budgetTotal != null && b.budgetTotal > 0 ? b.budgetTotal : b.budgetPerPerson != null && b.budgetPerPerson > 0 ? money(cents(b.budgetPerPerson) * travellers) : null;
  const categories: Partial<Record<ExpenseCategory, number>> = {};
  for (const k of ["accommodation", "food", "activities", "transport"] as const) {
    const v = b.budgetSplit?.[k];
    if (v != null && v > 0) categories[k] = v;
  }
  return {
    total,
    perDay: total != null && b.days > 0 ? money(Math.round(cents(total) / b.days)) : null,
    perPerson: total != null ? money(Math.round(cents(total) / travellers)) : null,
    categories,
  };
}

export interface Settlement {
  from: string; // participant id
  to: string;
  amount: number;
}

export function summarize(expenses: Expense[], plan: ReturnType<typeof budgetPlan>, travellers: number, participants: Participant[]) {
  const spentC = expenses.reduce((a, e) => a + cents(e.amount), 0);
  const byCategory = Object.fromEntries(EXPENSE_CATEGORIES.map((c) => [c, 0])) as Record<ExpenseCategory, number>;
  for (const e of expenses) byCategory[e.category] += cents(e.amount);
  const remainingC = plan.total != null ? cents(plan.total) - spentC : null;
  const shareC = Math.round(spentC / Math.max(1, participants.length || travellers));

  // Who owes whom: expenses with a payer are shared equally by everyone named on the trip.
  const settlements: Settlement[] = [];
  if (participants.length > 1) {
    const ids = participants.map((p) => p.id);
    const balance = new Map(ids.map((id) => [id, 0]));
    for (const e of expenses) {
      if (!e.paidBy || !balance.has(e.paidBy)) continue;
      const c = cents(e.amount);
      balance.set(e.paidBy, balance.get(e.paidBy)! + c);
      // Split c into equal shares; the first (c mod n) people take one extra cent so it adds up exactly.
      const base = Math.floor(c / ids.length);
      const extra = c - base * ids.length;
      ids.forEach((id, i) => balance.set(id, balance.get(id)! - base - (i < extra ? 1 : 0)));
    }
    const debtors = ids.filter((id) => balance.get(id)! < 0).map((id) => ({ id, c: -balance.get(id)! })).sort((a, b) => b.c - a.c);
    const creditors = ids.filter((id) => balance.get(id)! > 0).map((id) => ({ id, c: balance.get(id)! })).sort((a, b) => b.c - a.c);
    let i = 0;
    let j = 0;
    while (i < debtors.length && j < creditors.length) {
      const pay = Math.min(debtors[i].c, creditors[j].c);
      if (pay > 0) settlements.push({ from: debtors[i].id, to: creditors[j].id, amount: money(pay) });
      debtors[i].c -= pay;
      creditors[j].c -= pay;
      if (debtors[i].c === 0) i++;
      if (creditors[j].c === 0) j++;
    }
  }
  return {
    spent: money(spentC),
    remaining: remainingC != null ? money(remainingC) : null,
    over: remainingC != null && remainingC < 0,
    byCategory: Object.fromEntries(Object.entries(byCategory).map(([k, v]) => [k, money(v)])) as Record<ExpenseCategory, number>,
    sharePerPerson: money(shareC),
    settlements,
  };
}
