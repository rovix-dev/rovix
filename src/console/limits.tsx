'use client';
import { isAddress, getAddress, type Address } from 'viem';
import { parseUsd } from '@/lib/money';
import { CATEGORIES, CATEGORY_NAMES, type Category } from '@/lib/policy';
import { STEPS, amountsFor } from '@/lib/start';
import { useRovix } from './state';
import { Field, Money } from './ui';

export interface LimitForm { per: string; day: string; month: string; only: boolean; payees: string; categories: Category[] | null; models: boolean; /** The most it may spend on AI in a day. */ ai: string }
/** What the contract takes. Zero for AI means none at all. */
export const onChain = (f: LimitForm) => ({ perPayment: parseUsd(f.per)!, daily: parseUsd(f.day)!, monthly: parseUsd(f.month)!, approvedPayeesOnly: f.only, modelsDaily: f.models ? parseUsd(f.ai)! : 0n });
export const parsePayees = (t: string): { ok: Address[]; bad: string[] } => { const out = { ok: [] as Address[], bad: [] as string[] }; for (const x of t.split(/[\s,;]+/).filter(Boolean)) if (isAddress(x, { strict: false })) { const a = getAddress(x); if (!out.ok.includes(a)) out.ok.push(a); } else out.bad.push(x); return out; };
export function limitError(f: LimitForm): string {
  const p = parseUsd(f.per), d = parseUsd(f.day), m = parseUsd(f.month);
  if (!p || !d || !m) return 'Set all three limits, above zero.';
  if (p > d) return 'One payment cannot be more than one day.';
  if (d > m) return 'One day cannot be more than 30 days.';
  if (f.models && !parseUsd(f.ai)) return 'Set how much it may spend on AI in a day.';
  const { bad } = parsePayees(f.payees);
  if (f.only && bad.length) return `"${bad[0].slice(0, 20)}" is not an address.`;
  return '';
}

const near = (v: string) => { const n = Number((parseUsd(v) ?? 0n)) / 1e6; let b = 0; STEPS.forEach((s, i) => { if (Math.abs(Math.log(s) - Math.log(n || 0.1)) < Math.abs(Math.log(STEPS[b]) - Math.log(n || 0.1))) b = i; }); return b; };

export const START: LimitForm = { ...amountsFor(0n), only: false, payees: '', categories: null, models: true };

function Fader({ label, value, set }: { label: string; value: string; set(v: string): void }) {
  return <div className="fader"><Money label={label} value={value} set={set} /><input type="range" aria-label={`${label}, slider`} aria-valuetext={`$${value}`} min={0} max={STEPS.length - 1} value={near(value)} onChange={(e) => set(String(STEPS[+e.target.value]))} /></div>;
}

export function LimitFields({ f, set }: { f: LimitForm; set(f: LimitForm): void }) {
  const up = (p: Partial<LimitForm>) => set({ ...f, ...p }), all = f.categories === null, { health } = useRovix();
  return (
    <>
      <fieldset className="faders"><legend className="sr">Limits include fees</legend><Fader label="One payment" value={f.per} set={(per) => up({ per })} /><Fader label="One day" value={f.day} set={(day) => up({ day })} /><Fader label="30 days" value={f.month} set={(month) => up({ month })} /></fieldset>
      {(health.models || f.models) && <label className="check"><input type="checkbox" checked={f.models} onChange={(e) => up({ models: e.target.checked })} /><span>Can use AI models</span></label>}
      {f.models && <Money label="AI models, one day" value={f.ai} set={(ai) => up({ ai })} hint="The most Rovix can charge it for AI in a day. The contract keeps to this too." />}
      <label className="check"><input type="checkbox" checked={f.only} onChange={(e) => up({ only: e.target.checked })} /><span>Only pay addresses I approve</span></label>
      {f.only && <Field label="Approved addresses" hint="One per line.">{(p) => <textarea {...p} rows={3} spellCheck={false} className="m" value={f.payees} onChange={(e) => up({ payees: e.target.value })} />}</Field>}
      <label className="check"><input type="checkbox" checked={!all} onChange={(e) => up({ categories: e.target.checked ? [] : null })} /><span>Only buy certain types of service</span></label>
      {!all && <fieldset className="cats"><legend className="hint">Checked by Rovix, not by the contract.</legend>{CATEGORIES.map((c) => <label key={c} className="check"><input type="checkbox" checked={f.categories!.includes(c)} onChange={(e) => up({ categories: e.target.checked ? [...f.categories!, c] : f.categories!.filter((x) => x !== c) })} /><span>{CATEGORY_NAMES[c]}</span></label>)}</fieldset>}
    </>
  );
}
