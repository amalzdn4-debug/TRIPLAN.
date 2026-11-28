"use client";

import { useMemo, useState, useTransition } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Icon } from "@/components/ui/Icon";
import { formatMoney, formatDate } from "@/lib/format";
import { budgetPlan, summarize, EXPENSE_CATEGORIES, type ExpenseCategory } from "@/lib/budget";
import type { BudgetData } from "@/lib/expenses";
import { addExpenseAction, addParticipantAction, deleteExpenseAction, setBudgetAction } from "@/actions/trips";

/**
 * Budget: the traveller's own budget split per day / per person, the real costs they enter, and who
 * owes whom. TriPlan never fetches or guesses prices, and doesn't convert currencies.
 */
export function BudgetPanel({
  tripId,
  currency,
  travellers,
  days,
  budgetPerPerson,
  budgetSplit,
  initial,
}: {
  tripId: string;
  currency: string;
  travellers: number;
  days: { dayIndex: number; date: string | null }[];
  budgetPerPerson: number | null;
  budgetSplit: { accommodation?: number | null; food?: number | null; activities?: number | null; transport?: number | null } | null;
  initial: BudgetData;
}) {
  const t = useTranslations("budget");
  const locale = useLocale();
  const [data, setData] = useState<BudgetData>(initial);
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ amount: "", category: "food" as ExpenseCategory, dayIndex: "", note: "", paidBy: "" });
  const [budgetDraft, setBudgetDraft] = useState<string>(data.budgetTotal != null ? String(data.budgetTotal) : "");
  const [person, setPerson] = useState("");
  const money = (n: number) => formatMoney(n, currency, locale);

  const plan = useMemo(() => budgetPlan({ budgetTotal: data.budgetTotal, budgetPerPerson, budgetSplit, travellers, days: days.length }), [data.budgetTotal, budgetPerPerson, budgetSplit, travellers, days.length]);
  const sum = useMemo(() => summarize(data.expenses, plan, travellers, data.participants), [data, plan, travellers]);
  const nameOf = (id: string | null) => data.participants.find((p) => p.id === id)?.name ?? "";
  const dayLabel = (i: number | null) => {
    if (i == null) return t("noDay");
    const d = days.find((x) => x.dayIndex === i);
    return d?.date ? formatDate(d.date, locale, { day: "numeric", month: "short" }) : t("day", { n: i + 1 });
  };
  const apply = (r: { ok: boolean; error?: string; data?: BudgetData | null }) => {
    if (r.data) setData(r.data);
    setError(r.ok ? null : (r.error ?? "notAllowed"));
    return r.ok;
  };
  const pct = plan.total ? Math.min(100, Math.round((sum.spent / plan.total) * 100)) : 0;

  return (
    <section className="plan-card budget" aria-labelledby="budget-title">
      <h3 id="budget-title" className="plan-card__title"><Icon name="wallet" />{t("title")}</h3>

      {plan.total != null ? (
        <>
          <dl className="kv small">
            <dt>{t("total")}</dt><dd>{money(plan.total)}</dd>
            {plan.perDay != null ? (<><dt>{t("perDay")}</dt><dd>{money(plan.perDay)}</dd></>) : null}
            {travellers > 1 && plan.perPerson != null ? (<><dt>{t("perPerson")}</dt><dd>{money(plan.perPerson)}</dd></>) : null}
          </dl>
          <div className="budget__bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={t("spentOf", { spent: money(sum.spent), total: money(plan.total) })}>
            <span style={{ inlineSize: `${pct}%` }} className={sum.over ? "is-over" : undefined} />
          </div>
          <p className="small" role="status">
            {t("spentOf", { spent: money(sum.spent), total: money(plan.total) })} ·{" "}
            <strong className={sum.over ? "budget__over" : undefined}>{sum.over ? t("over", { amount: money(-(sum.remaining ?? 0)) }) : t("left", { amount: money(sum.remaining ?? 0) })}</strong>
          </p>
        </>
      ) : (
        <p className="small muted">{t("noBudget")}</p>
      )}
      <form
        className="cluster budget__set"
        onSubmit={(e) => {
          e.preventDefault();
          start(async () => void apply(await setBudgetAction(tripId, budgetDraft)));
        }}
      >
        <label className="visually-hidden" htmlFor="budget-total">{t("setLabel", { currency })}</label>
        <input id="budget-total" className="input input--sm" inputMode="decimal" placeholder={t("setLabel", { currency })} value={budgetDraft} onChange={(e) => setBudgetDraft(e.target.value.replace(",", "."))} />
        <button type="submit" className="btn btn--sm" disabled={pending}>{plan.total != null ? t("update") : t("set")}</button>
      </form>

      {data.expenses.length ? (
        <>
          <h4 className="budget__h">{t("byCategory")}</h4>
          <ul className="budget__cats small">
            {EXPENSE_CATEGORIES.filter((c) => sum.byCategory[c] > 0 || plan.categories[c] != null).map((c) => (
              <li key={c}>
                <span>{t(`categories.${c}`)}</span>
                <span>{money(sum.byCategory[c])}{plan.categories[c] != null ? <span className="muted"> / {money(plan.categories[c]!)}</span> : null}</span>
              </li>
            ))}
          </ul>
          {travellers > 1 || data.participants.length > 1 ? <p className="small">{t("share", { amount: money(sum.sharePerPerson), n: Math.max(data.participants.length, travellers) })}</p> : null}
          {sum.settlements.length ? (
            <>
              <h4 className="budget__h">{t("settle")}</h4>
              <ul className="small budget__settle">
                {sum.settlements.map((s, i) => <li key={i}>{t("owes", { from: nameOf(s.from), to: nameOf(s.to), amount: money(s.amount) })}</li>)}
              </ul>
            </>
          ) : null}
          <details className="budget__list">
            <summary className="small">{t("expenses", { n: data.expenses.length })}</summary>
            <ul className="small">
              {data.expenses.map((e) => (
                <li key={e.id}>
                  <span>
                    <strong>{money(e.amount)}</strong> · {t(`categories.${e.category}`)} · {dayLabel(e.dayIndex)}
                    {e.note ? <> · {e.note}</> : null}
                    {e.paidBy ? <> · {t("paidByName", { name: nameOf(e.paidBy) })}</> : null}
                  </span>
                  <button type="button" className="btn btn--sm btn--ghost" aria-label={t("remove")} disabled={pending} onClick={() => start(async () => void apply(await deleteExpenseAction(tripId, e.id)))}>
                    <Icon name="trash" />
                  </button>
                </li>
              ))}
            </ul>
          </details>
        </>
      ) : null}

      <details className="budget__add">
        <summary className="small"><Icon name="plus" className="inline-icon" /> {t("add")}</summary>
        <form
          className="stack"
          style={{ gap: 8, marginBlockStart: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              if (apply(await addExpenseAction(tripId, form))) setForm((f) => ({ ...f, amount: "", note: "" }));
            });
          }}
        >
          <div className="field">
            <label htmlFor="exp-amount">{t("amount", { currency })}</label>
            <input id="exp-amount" className="input" inputMode="decimal" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(",", ".") })} aria-invalid={error === "amount" ? true : undefined} />
          </div>
          <div className="field">
            <label htmlFor="exp-cat">{t("category")}</label>
            <select id="exp-cat" className="select" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value as ExpenseCategory })}>
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{t(`categories.${c}`)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="exp-day">{t("dayLabel")}</label>
            <select id="exp-day" className="select" value={form.dayIndex} onChange={(e) => setForm({ ...form, dayIndex: e.target.value })}>
              <option value="">{t("noDay")}</option>
              {days.map((d) => <option key={d.dayIndex} value={d.dayIndex}>{dayLabel(d.dayIndex)}</option>)}
            </select>
          </div>
          <div className="field">
            <label htmlFor="exp-note">{t("note")}</label>
            <input id="exp-note" className="input" maxLength={120} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
          </div>
          {data.participants.length ? (
            <div className="field">
              <label htmlFor="exp-paid">{t("paidBy")}</label>
              <select id="exp-paid" className="select" value={form.paidBy} onChange={(e) => setForm({ ...form, paidBy: e.target.value })}>
                <option value="">{t("notSaid")}</option>
                {data.participants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            </div>
          ) : null}
          {error ? <p className="field-error" role="alert">{t(`errors.${["amount", "budget", "name"].includes(error) ? error : "generic"}`)}</p> : null}
          <div><button type="submit" className="btn btn--primary btn--sm" disabled={pending}>{t("save")}</button></div>
        </form>
      </details>

      <details className="budget__people">
        <summary className="small">{t("people", { n: data.participants.length })}</summary>
        <p className="small muted">{t("peopleHint")}</p>
        {data.participants.length ? <p className="small">{data.participants.map((p) => p.name).join(", ")}</p> : null}
        <form
          className="cluster"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              if (apply(await addParticipantAction(tripId, person))) setPerson("");
            });
          }}
        >
          <label className="visually-hidden" htmlFor="budget-person">{t("personName")}</label>
          <input id="budget-person" className="input input--sm" placeholder={t("personName")} maxLength={80} value={person} onChange={(e) => setPerson(e.target.value)} />
          <button type="submit" className="btn btn--sm" disabled={pending}>{t("addPerson")}</button>
        </form>
      </details>
      <p className="small muted">{t("honest", { currency })}</p>
    </section>
  );
}
