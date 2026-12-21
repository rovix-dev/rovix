'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { evaluate, type PolicyState } from '@/lib/policy';
import { feeFor, formatUsd } from '@/lib/money';

/**
 * The mark as a working machine. The disc is an agent's money, drawn to scale by area.
 * Each payment splits a coin off it. Coins the rules allow leave through the notch;
 * the rest are turned back and rejoin the disc. The decision is made by the same
 * function the API uses.
 */
const U = { x: 0.664, y: -0.747 }, V = { x: 0.747, y: 0.664 }; // Along the notch, and across it.
const INNER = 0.642, LANE = 0.503, SHUT = 0.568, OPEN = 0.33, K = 0.0335, HOME = { x: 0.143, y: -0.12 };
const START = 80;

interface Buy { id: string; name: string; price: number; known: boolean }
const BUYS: Buy[] = [
  { id: 'search', name: 'Search query', price: 0.05, known: true }, { id: 'model', name: 'Model call', price: 1.2, known: true }, { id: 'data', name: 'Dataset', price: 9, known: true },
  { id: 'gpu', name: 'GPU hour', price: 16, known: true }, { id: 'odd', name: 'Unknown address', price: 4, known: false },
];
const micro = (n: number) => BigInt(Math.round(n * 1e6));
const cents = (n: number) => BigInt(Math.round(n * 100)) * 10_000n;
const radius = (dollars: number) => K * Math.sqrt(Math.max(dollars, 0));
interface Coin { r: number; ok: boolean; t: number; total: number; done?: boolean }
interface Line { text: string; ok: boolean; why: string }

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const clamp = (v: number, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const at = (u: number, v: number) => ({ x: U.x * u + V.x * v, y: U.y * u + V.y * v });

export function Gate() {
  const canvas = useRef<HTMLCanvasElement>(null), wrap = useRef<HTMLDivElement>(null);
  const [per, setPer] = useState(12), [day, setDay] = useState(30), [only, setOnly] = useState(true);
  const [left, setLeft] = useState(START), [spent, setSpent] = useState(0), [last, setLast] = useState<Line | null>(null);
  const sim = useRef({ coins: [] as Coin[], money: START, shown: START, spent: 0, shownSpent: 0, slot: 0, gate: 0, per, day, raf: 0, last: 0, n: 0, still: false });
  sim.current.per = per; sim.current.day = day;

  const paint = useCallback((now: number) => {
    const s = sim.current, el = canvas.current, box = wrap.current; if (!el || !box) return;
    const dt = Math.min(48, now - s.last || 16); s.last = now;
    const dpr = Math.min(window.devicePixelRatio || 1, 2), w = box.clientWidth, h = box.clientHeight;
    if (el.width !== Math.round(w * dpr) || el.height !== Math.round(h * dpr)) { el.width = Math.round(w * dpr); el.height = Math.round(h * dpr); }
    const g = el.getContext('2d')!, css = getComputedStyle(box), col = (n: string) => css.getPropertyValue(n).trim();
    const R = Number(css.getPropertyValue('--r')) * Math.min(w, h * 1.5), cx = Number(css.getPropertyValue('--cx')) * w, cy = Number(css.getPropertyValue('--cy')) * h;
    const px = (p: { x: number; y: number }) => [cx + p.x * R, cy + p.y * R] as const;

    // Ease every reading toward its target, so changes look mechanical rather than sudden.
    const k = s.still ? 1 : 1 - Math.exp(-dt / 110), want = radius(s.per) * 1.16;
    const passing = s.coins.some((c) => c.ok && c.t > 0.24 && c.t < 0.8);
    s.slot += (want - s.slot) * k; s.gate += ((passing ? 1 : 0) - s.gate) * (s.still ? 1 : 1 - Math.exp(-dt / 70)); s.shown += (s.money - s.shown) * k; s.shownSpent += (s.spent - s.shownSpent) * k;

    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    const depth = R * 0.12, reach = mix(SHUT, OPEN, s.gate), slotW = Math.max(s.slot, 0.018);
    const ring = (dx: number, dy: number) => {
      // Trace the ring with its notch: around the outside, into the notch, and (when open) through to the middle.
      const edge = (v: number, r: number) => Math.sqrt(Math.max(r * r - v * v, 0)), a = LANE - slotW, b = LANE + slotW;
      const ang = (u: number, v: number) => { const p = at(u, v); return Math.atan2(p.y, p.x); };
      g.beginPath(); g.arc(cx + dx, cy + dy, R, ang(edge(b, 1), b), ang(edge(a, 1), a) + Math.PI * 2);
      const pt = (u: number, v: number) => { const [x, y] = px(at(u, v)); g.lineTo(x + dx, y + dy); };
      const ia = edge(a, INNER), ib = b < INNER ? edge(b, INNER) : 0;
      if (reach < Math.max(ia, ib) && b < INNER) {
        pt(ia, a); g.arc(cx + dx, cy + dy, R * INNER, ang(ia, a), ang(ib, b), true); pt(edge(b, 1), b); g.closePath(); return true;
      }
      pt(Math.max(reach, ia), a); pt(Math.max(reach, ib), b); g.closePath();
      g.moveTo(cx + dx + R * INNER, cy + dy); g.arc(cx + dx, cy + dy, R * INNER, 0, Math.PI * 2, true); return false;
    };
    const slab = (draw: (dx: number, dy: number) => void, d: number, side: string, top: string) => {
      g.fillStyle = side; const n = Math.max(1, Math.ceil(d / 1.5));
      for (let i = n; i >= 1; i--) { draw((-U.x * d * i) / n, (-U.y * d * i) / n); g.fill('evenodd'); }
      draw(0, 0); g.fillStyle = top; g.fill('evenodd');
    };
    const coin = (p: { x: number; y: number }, r: number, side: string, top: string) => slab((dx, dy) => { const [x, y] = px(p); g.beginPath(); g.arc(x + dx, y + dy, Math.max(r * R, 2), 0, Math.PI * 2); }, Math.max(3, depth * 0.34), side, top);

    // Today's budget, as a dial around the outside.
    const from = Math.PI * 0.62, span = Math.PI * 0.98, dial = R * 1.055, dx0 = cx - U.x * depth, dy0 = cy - U.y * depth, used = clamp(s.shownSpent / s.day);
    g.lineCap = 'butt'; g.strokeStyle = col('--ink'); g.lineWidth = 1.25;
    for (let i = 0; i <= 40; i++) { const t = from + (span * i) / 40, big = i % 10 === 0; g.beginPath(); g.moveTo(dx0 + Math.cos(t) * dial, dy0 + Math.sin(t) * dial); g.lineTo(dx0 + Math.cos(t) * (dial + (big ? 16 : 8)), dy0 + Math.sin(t) * (dial + (big ? 16 : 8))); g.stroke(); }
    if (used > 0.002) { g.lineWidth = 9; g.strokeStyle = col(used > 0.98 ? '--orange' : '--blue'); g.beginPath(); g.arc(dx0, dy0, dial + 4.5, from, from + span * used); g.stroke(); }

    // Money, then the coins in flight, then the ring on top so coins pass between its walls.
    const wayOut = at(OPEN - 0.02, LANE);
    for (const c of s.coins) {
      c.t += s.still ? 1 : dt / (c.ok ? 1750 : 1900);
      let p = HOME, tint = 0;
      if (c.ok) {
        const a = ease(clamp(c.t / 0.34)), b = clamp((c.t - 0.34) / 0.66);
        p = { x: mix(HOME.x, wayOut.x, a), y: mix(HOME.y, wayOut.y, a) };
        if (b > 0) { const d = b * b * 1.9; p = { x: wayOut.x + U.x * d, y: wayOut.y + U.y * d }; }
      } else {
        // Out to the closed gate, stop against it, and back.
        const entry = at(Math.sqrt(INNER * INNER - LANE * LANE), LANE), reachR = Math.max(INNER - 0.095 - c.r, 0.1) / INNER, wall = { x: entry.x * reachR, y: entry.y * reachR };
        const a = c.t < 0.42 ? ease(clamp(c.t / 0.42)) : c.t < 0.6 ? 1 : 1 - ease(clamp((c.t - 0.6) / 0.4));
        p = { x: mix(HOME.x, wall.x, a), y: mix(HOME.y, wall.y, a) }; tint = c.t > 0.38 && c.t < 0.9 ? 1 : 0;
      }
      if (c.t < 1) coin(p, c.r, tint ? col('--orange-ink') : col('--blue-deep'), tint ? col('--orange') : col('--blue')); else c.done = true;
    }
    if (s.shown > 0.05) coin(HOME, radius(s.shown), col('--blue-deep'), col('--blue'));
    slab((dx, dy) => { ring(dx, dy); }, depth, col('--concrete'), col('--ink'));
    s.coins = s.coins.filter((c) => !c.done);

    const moving = s.coins.length || Math.abs(s.slot - want) > 0.0004 || Math.abs(s.shown - s.money) > 0.02 || Math.abs(s.shownSpent - s.spent) > 0.02 || s.gate > 0.004;
    s.raf = moving && !s.still ? requestAnimationFrame(paint) : 0;
  }, []);
  const wake = useCallback(() => { const s = sim.current; if (!s.raf) { s.last = performance.now(); s.raf = requestAnimationFrame(paint); } }, [paint]);

  const buy = useCallback((b: Buy) => {
    const s = sim.current, amount = micro(b.price), fee = feeFor(amount, 150), total = Number(amount + fee) / 1e6;
    const state: PolicyState = { status: 'active', frozen: false, hold: null, signatureValid: true, allocated: micro(s.money), reserved: 0n, perPayment: micro(s.per), daily: micro(s.day), monthly: micro(1000), spentToday: micro(s.spent), spentThisMonth: micro(s.spent), approvedPayeesOnly: only, payeeApproved: b.known, categories: null };
    const d = evaluate(state, { amount, fee });
    if (d.ok) { s.money -= total; s.spent += total; setLeft(s.money); setSpent(s.spent); }
    s.coins.push({ r: Math.max(radius(b.price), 0.02), ok: d.ok, t: 0, total });
    s.n++; setLast({ ok: d.ok, text: `${b.name}, ${formatUsd(amount)}`, why: d.ok ? `Paid, plus a ${formatUsd(fee)} fee` : d.message });
    wake();
  }, [only, wake]);
  const reset = () => { const s = sim.current; s.spent = 0; s.money = START; setSpent(0); setLeft(START); setLast(null); wake(); };

  useEffect(() => {
    const s = sim.current; s.still = matchMedia('(prefers-reduced-motion: reduce)').matches; s.slot = radius(s.per) * 1.16; s.money = s.shown = START;
    const ro = new ResizeObserver(() => wake()); ro.observe(wrap.current!); wake();
    const first = s.still ? 0 : window.setTimeout(() => { if (s.n === 0) buy(BUYS[1]); }, 1100);
    return () => { ro.disconnect(); clearTimeout(first); cancelAnimationFrame(s.raf); s.raf = 0; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { wake(); }, [per, day, wake]);

  return (
    <section className="gate" aria-label="Agents that pay. Limits that hold.">
      <div className="gate-stage" ref={wrap}><canvas ref={canvas} aria-hidden="true" /></div>
      <h1 className="gate-head d">Agents that&nbsp;pay. <br />Limits that&nbsp;hold.</h1>
      <div className="gate-say">
        <p className="lede">Rovix gives each AI agent its own spending account on Base. You put in USDC and set the limits. The agent pays for APIs, models and tools by itself.</p>
        <div className="gate-go"><a className="btn blue" href="/app">Open an account</a><a className="btn quiet" href="/docs/getting-started">Read the guide</a></div>
      </div>
      <div className="gate-desk">
        <div className="gate-read" aria-live="polite">
          <p><span className="m">With the agent</span><b>{formatUsd(cents(left))}</b></p>
          <p><span className="m">Spent today</span><b>{formatUsd(cents(spent))}</b></p>
          <p className={last && !last.ok ? 'no' : ''}><span className="m">{last ? last.text : 'Last payment'}</span><b>{last ? last.why : 'None yet'}</b></p>
        </div>
        <fieldset className="gate-buys"><legend>Make the agent buy something</legend>
          <div>{BUYS.map((b) => <button key={b.id} type="button" onClick={() => buy(b)}><span>{b.name}</span><span className="m">{formatUsd(micro(b.price))}</span></button>)}</div>
        </fieldset>
        <fieldset className="gate-set"><legend>Change its limits</legend>
          <label><span>One payment</span><output className="m">{formatUsd(micro(per))}</output><input type="range" min={1} max={24} value={per} onChange={(e) => setPer(+e.target.value)} /></label>
          <label><span>One day</span><output className="m">{formatUsd(micro(day))}</output><input type="range" min={5} max={60} step={5} value={day} onChange={(e) => setDay(+e.target.value)} /></label>
          <label className="gate-only"><input type="checkbox" checked={only} onChange={(e) => setOnly(e.target.checked)} /><span>Approved payees only</span></label>
          <button type="button" className="link gate-reset" onClick={reset}>Start over</button>
        </fieldset>
        <p className="gate-note m">A working model. It uses the same rules as the product and moves no real money.</p>
      </div>
    </section>
  );
}
