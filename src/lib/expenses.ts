import "server-only";
import { and, asc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/db";
import type { Expense, ExpenseCategory, Participant } from "@/lib/budget";

export interface BudgetData {
  expenses: Expense[];
  participants: Participant[];
  budgetTotal: number | null;
}

/** The trip's id if it belongs to this user (every budget read/write goes through this check). */
async function ownTrip(userId: string, tripId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(tripId)) return null;
  const db = await getDb();
  const [t] = await db.select({ id: schema.trips.id, budgetTotal: schema.trips.budgetTotal }).from(schema.trips).where(and(eq(schema.trips.id, tripId), eq(schema.trips.userId, userId)));
  return t ?? null;
}

export async function getBudgetData(userId: string, tripId: string): Promise<BudgetData | null> {
  const t = await ownTrip(userId, tripId);
  if (!t) return null;
  const db = await getDb();
  const [rows, people] = await Promise.all([
    db.select().from(schema.tripExpenses).where(eq(schema.tripExpenses.tripId, tripId)).orderBy(asc(schema.tripExpenses.createdAt)),
    db.select({ id: schema.tripParticipants.id, name: schema.tripParticipants.name }).from(schema.tripParticipants).where(eq(schema.tripParticipants.tripId, tripId)).orderBy(asc(schema.tripParticipants.name)),
  ]);
  return {
    budgetTotal: t.budgetTotal == null ? null : Number(t.budgetTotal),
    participants: people,
    expenses: rows.map((r) => ({ id: r.id, amount: Number(r.amount), category: r.category as ExpenseCategory, dayIndex: r.dayIndex, note: r.note, paidBy: r.paidBy, createdAt: r.createdAt.toISOString() })),
  };
}

export async function addExpense(userId: string, tripId: string, e: { amount: number; category: ExpenseCategory; dayIndex: number | null; note: string; paidBy: string | null }) {
  if (!(await ownTrip(userId, tripId))) return false;
  const db = await getDb();
  // The payer must be one of this trip's people.
  if (e.paidBy) {
    const [p] = await db.select({ id: schema.tripParticipants.id }).from(schema.tripParticipants).where(and(eq(schema.tripParticipants.id, e.paidBy), eq(schema.tripParticipants.tripId, tripId)));
    if (!p) return false;
  }
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.tripExpenses).where(eq(schema.tripExpenses.tripId, tripId));
  if (Number(n) >= 500) return false;
  await db.insert(schema.tripExpenses).values({ tripId, amount: e.amount.toFixed(2), category: e.category, dayIndex: e.dayIndex, note: e.note, paidBy: e.paidBy });
  return true;
}

export async function deleteExpense(userId: string, tripId: string, expenseId: string) {
  if (!(await ownTrip(userId, tripId)) || !/^[0-9a-f-]{36}$/i.test(expenseId)) return false;
  const db = await getDb();
  const rows = await db.delete(schema.tripExpenses).where(and(eq(schema.tripExpenses.id, expenseId), eq(schema.tripExpenses.tripId, tripId))).returning({ id: schema.tripExpenses.id });
  return rows.length > 0;
}

export async function addParticipant(userId: string, tripId: string, name: string) {
  if (!(await ownTrip(userId, tripId))) return false;
  const db = await getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.tripParticipants).where(eq(schema.tripParticipants.tripId, tripId));
  if (Number(n) >= 20) return false;
  await db.insert(schema.tripParticipants).values({ tripId, name: name.slice(0, 80) });
  return true;
}

export async function setBudgetTotal(userId: string, tripId: string, total: number | null) {
  if (!(await ownTrip(userId, tripId))) return false;
  const db = await getDb();
  await db
    .update(schema.trips)
    .set({ budgetTotal: total == null ? null : total.toFixed(2), preferences: sql`jsonb_set(${schema.trips.preferences}, '{budgetTotal}', ${total == null ? "null" : String(total)}::jsonb)`, updatedAt: new Date() })
    .where(and(eq(schema.trips.id, tripId), eq(schema.trips.userId, userId)));
  return true;
}
