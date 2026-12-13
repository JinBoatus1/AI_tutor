import { useMemo, useState } from "react";
import {
  logLikelihoodRatio,
  lrtGoalReached,
  lrtOutcome,
  normCdf,
  normPdf,
  sizeAlphaThreshold,
} from "../../guide/normal";
import { M } from "../LessonShell";
import { EX } from "./example";


const W = 640;

function pct(x: number, digits = 1): string {
  return `${(x * 100).toFixed(digits)}%`;
}

/** Deterministic pseudo-random normals (mulberry32 + Box–Muller), so figures never change between renders. */
function seededNormals(seed: number, count: number): number[] {
  let a = seed >>> 0;
  const rand = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out: number[] = [];
  while (out.length < count) {
    const u = Math.max(rand(), 1e-12);
    const v = rand();
    out.push(Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v));
  }
  return out;
}

/** SVG path of a density curve; `closed` fills down to the axis between `from` and `to`. */
function densityPath(
  mu: number,
  se: number,
  from: number,
  to: number,
  sx: (x: number) => number,
  sy: (y: number) => number,
  closed: boolean,
): string {
  if (to <= from) return "";
  const steps = 140;
  const pts: string[] = [];
  for (let i = 0; i <= steps; i++) {
    const x = from + ((to - from) * i) / steps;
    pts.push(`${sx(x).toFixed(1)},${sy(normPdf((x - mu) / se) / se).toFixed(1)}`);
  }
  const line = `M${pts.join("L")}`;
  return closed ? `${line}L${sx(to).toFixed(1)},${sy(0).toFixed(1)}L${sx(from).toFixed(1)},${sy(0).toFixed(1)}Z` : line;
}

/* ================================================================ 1. returns */

/** 100 daily returns (σ = 1%) whose sample mean is exactly 0.21%: the edge is a sliver inside the noise. */
export function ReturnsFigure() {
  const H = 230;
  const data = useMemo(() => {
    const z = seededNormals(4709, EX.n);
    const m = z.reduce((s, v) => s + v, 0) / z.length;
    return z.map((v) => v - m + EX.xbar);
  }, []);
  const pad = { l: 40, r: 132, t: 14, b: 26 };
  const sx = (i: number) => pad.l + (i / (EX.n - 1)) * (W - pad.l - pad.r);
  const sy = (y: number) => pad.t + ((3 - y) / 6) * (H - pad.t - pad.b);
  const labelX = W - pad.r + 10;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="fx-svg" role="img" aria-label="100 simulated daily returns with sample mean 0.21%">
      {[-3, -2, -1, 0, 1, 2, 3].map((y) => (
        <g key={y}>
          <line x1={pad.l} x2={W - pad.r} y1={sy(y)} y2={sy(y)} className="fx-grid" />
          <text x={pad.l - 8} y={sy(y) + 4} textAnchor="end" className="fx-text">
            {y > 0 ? `+${y}` : y}%
          </text>
        </g>
      ))}
      {data.map((v, i) => (
        <line key={i} x1={sx(i)} x2={sx(i)} y1={sy(0)} y2={sy(v)} stroke="var(--ink-3)" strokeWidth={2} opacity={0.55} />
      ))}
      <line x1={pad.l} x2={W - pad.r} y1={sy(0)} y2={sy(0)} className="fx-h0" strokeDasharray="6 4" />
      <line x1={pad.l} x2={W - pad.r} y1={sy(EX.xbar)} y2={sy(EX.xbar)} stroke="var(--teal)" strokeWidth={2.5} />
      <text x={labelX} y={sy(EX.xbar) - 4} className="fx-text fx-text--teal">
        x̄ = 0.21%
      </text>
      <text x={labelX} y={sy(0) + 13} className="fx-text">
        H₀: μ = 0
      </text>
      <text x={pad.l} y={H - 6} className="fx-text">
        day 1
      </text>
      <text x={W - pad.r} y={H - 6} textAnchor="end" className="fx-text">
        day 100
      </text>
      <text x={labelX} y={sy(2.6)} className="fx-text">
        σ = 1% a day
      </text>
    </svg>
  );
}

/* ================================================================= 2. errors */

export function ErrorTable() {
  return (
    <div className="fx-errors" role="table" aria-label="The two errors of a test">
      <div className="fx-e-head" role="columnheader" />
      <div className="fx-e-head" role="columnheader">
        Truth: H₀ (μ = 0)
      </div>
      <div className="fx-e-head" role="columnheader">
        Truth: H₁ (μ = 0.1)
      </div>
      <div className="fx-e-head" role="rowheader">
        Reject H₀
      </div>
      <div className="fx-e-alpha">
        <b>Type I error</b>a false alarm: you back a strategy with no edge. Probability <M>{"\\alpha"}</M>.
      </div>
      <div>
        <b className="fx-e-ok">Correct</b>you catch a real edge. Probability <M>{"1-\\beta"}</M>, the power.
      </div>
      <div className="fx-e-head" role="rowheader">
        Keep H₀
      </div>
      <div>
        <b className="fx-e-ok">Correct</b>no edge, and you say so.
      </div>
      <div className="fx-e-beta">
        <b>Type II error</b>a miss: a real edge looks like noise. Probability <M>{"\\beta"}</M>.
      </div>
    </div>
  );
}

/* ============================================================ 3. threshold */

const THRESHOLD_STEPS = ["1 · H₀ alone", "2 · Add H₁", "3 · Draw the line c", "4 · Read α and β"] as const;

/** Built up in four steps, like drawing it on the board: H0's curve, H1's curve, a threshold, the two error areas. */
export function ThresholdFigure() {
  const [step, setStep] = useState(0);
  const [c, setC] = useState(0.15);
  const H = 262;
  const se = EX.sigma / Math.sqrt(EX.n);
  const xMin = -0.35;
  const xMax = 0.5;
  const pad = { l: 14, r: 14, t: 30, b: 30 };
  const peak = normPdf(0) / se;
  const sx = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * (W - pad.l - pad.r);
  const sy = (y: number) => H - pad.b - (y / peak) * (H - pad.t - pad.b) * 0.9;
  const o = lrtOutcome({ ...EX, c });

  const notes = [
    <>
      If <M>{"\\mu = 0"}</M>, the sample mean of 100 days is <M>{"\\bar X \\sim N(0,\\ 0.1^2)"}</M>: centred at 0, with spread{" "}
      <M>{"\\sigma/\\sqrt n = 0.1"}</M>. That is the grey curve, what "no edge" looks like.
    </>,
    <>
      If <M>{"\\mu = 0.1\\%"}</M> per day, the same statistic is <M>{"N(0.1,\\ 0.1^2)"}</M>: the teal curve, shifted right by one
      standard error. The curves overlap heavily, which is why this question is hard.
    </>,
    <>
      A test is a line: reject <M>{"H_0"}</M> when <M>{"\\bar x \\ge c"}</M>. Drag <M>{"c"}</M>. Everything to the right is "reject",
      everything to the left is "keep".
    </>,
    <>
      Red is <M>{"\\alpha"}</M>: grey mass to the right of <M>{"c"}</M> (false alarms). Amber is <M>{"\\beta"}</M>: teal mass to the
      left (misses). Move <M>{"c"}</M> right and red shrinks while amber grows. You cannot shrink both.
    </>,
  ];

  return (
    <div>
      <div className="fx-steps" role="group" aria-label="Build the picture">
        {THRESHOLD_STEPS.map((label, i) => (
          <button key={label} type="button" aria-pressed={step === i} onClick={() => setStep(i)}>
            {label}
          </button>
        ))}
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} className="fx-svg" role="img" aria-label="Sampling distributions of the sample mean with a threshold">
        {step >= 3 ? (
          <>
            <path d={densityPath(EX.mu1, se, xMin, c, sx, sy, true)} className="fx-beta" />
            <path d={densityPath(EX.mu0, se, c, xMax, sx, sy, true)} className="fx-alpha" />
          </>
        ) : null}
        <path d={densityPath(EX.mu0, se, xMin, xMax, sx, sy, false)} className="fx-h0" />
        {step >= 1 ? <path d={densityPath(EX.mu1, se, xMin, xMax, sx, sy, false)} className="fx-h1" /> : null}
        <line x1={pad.l} x2={W - pad.r} y1={sy(0)} y2={sy(0)} className="fx-axis" />
        <text x={sx(0)} y={H - 10} textAnchor="middle" className="fx-text">
          0
        </text>
        {step >= 1 ? (
          <text x={sx(0.1)} y={H - 10} textAnchor="middle" className="fx-text fx-text--teal">
            0.1
          </text>
        ) : null}
        <text x={sx(0)} y={sy(peak) - 10} textAnchor="middle" className="fx-text">
          under H₀
        </text>
        {step >= 1 ? (
          <text x={sx(0.1)} y={sy(peak) - 10} textAnchor="middle" className="fx-text fx-text--teal">
            under H₁
          </text>
        ) : null}
        {step >= 2 ? (
          <>
            <line x1={sx(c)} x2={sx(c)} y1={pad.t - 22} y2={sy(0)} className="fx-c" />
            <text x={sx(c) + 6} y={pad.t - 12} className="fx-text fx-text--ink">
              c = {c.toFixed(3)}
            </text>
            <text x={sx(c) + 6} y={sy(0) - 8} className="fx-text fx-text--danger">
              reject →
            </text>
            <text x={sx(c) - 6} y={sy(0) - 8} textAnchor="end" className="fx-text">
              ← keep H₀
            </text>
          </>
        ) : null}
      </svg>
      {step >= 2 ? (
        <div className="fx-controls">
          <label>
            <span>
              Threshold <M>{"c"}</M> = <output>{c.toFixed(3)}</output>
            </span>
            <input type="range" min={-0.15} max={0.4} step={0.001} value={c} onChange={(e) => setC(Number(e.target.value))} />
          </label>
        </div>
      ) : null}
      {step >= 3 ? (
        <div className="fx-readouts">
          <div className="fx-r-alpha">
            α, false alarm<output>{pct(o.alpha)}</output>
          </div>
          <div className="fx-r-beta">
            β, miss<output>{pct(o.beta)}</output>
          </div>
          <div>
            power 1 − β<output>{pct(o.power)}</output>
          </div>
        </div>
      ) : null}
      <p className="fx-note">{notes[step]}</p>
    </div>
  );
}

/* ================================================================ 4. budget */

interface Slice {
  lo: number;
  hi: number;
  cost: number;
  gain: number;
  ratio: number;
}

/** Slices of x̄ with their H0 probability (cost), H1 probability (gain) and ratio. Edge slices are open-ended. */
function slices(): Slice[] {
  const se = EX.sigma / Math.sqrt(EX.n);
  const edges = [-Infinity, -0.15, -0.1, -0.05, 0, 0.05, 0.1, 0.15, 0.2, 0.25, Infinity];
  const out: Slice[] = [];
  for (let i = 0; i < edges.length - 1; i++) {
    const lo = edges[i]!;
    const hi = edges[i + 1]!;
    const p = (mu: number) => normCdf((hi - mu) / se) - normCdf((lo - mu) / se);
    const cost = p(EX.mu0);
    const gain = p(EX.mu1);
    out.push({ lo, hi, cost, gain, ratio: gain / cost });
  }
  return out;
}

function fmt(v: number): string {
  return v < 0 ? `−${Math.abs(v)}` : String(v);
}

function sliceLabel(s: Slice): string {
  if (s.lo === -Infinity) return `< ${fmt(s.hi)}`;
  if (s.hi === Infinity) return `≥ ${fmt(s.lo)}`;
  return `[${fmt(s.lo)}, ${fmt(s.hi)})`;
}

/**
 * Neyman–Pearson as shopping: each slice of x̄ costs its H0 probability and buys its H1 probability.
 * Buy slices in order of value-for-money (the likelihood ratio) until the α budget runs out.
 */
export function BudgetFigure() {
  const [alpha, setAlpha] = useState(0.05);
  const rows = useMemo(slices, []);
  const bought = useMemo(() => {
    const order = [...rows.keys()].sort((a, b) => rows[b]!.ratio - rows[a]!.ratio);
    const frac = new Array<number>(rows.length).fill(0);
    let left = alpha;
    for (const i of order) {
      if (left <= 0) break;
      const take = Math.min(1, left / rows[i]!.cost);
      frac[i] = take;
      left -= take * rows[i]!.cost;
    }
    return frac;
  }, [rows, alpha]);
  const power = rows.reduce((s, r, i) => s + r.gain * bought[i]!, 0);
  const maxLog = Math.log(rows[rows.length - 1]!.ratio);
  const minLog = Math.log(rows[0]!.ratio);

  return (
    <div>
      <div className="fx-budget" role="table" aria-label="Slices of the sample mean ranked by likelihood ratio">
        <div className="fx-budget-row" role="row">
          <span className="fx-budget-x" role="columnheader">
            x̄ slice
          </span>
          <span className="fx-budget-r" role="columnheader">
            value for money: Λ = gain ÷ cost (log scale)
          </span>
          <span className="fx-budget-r" role="columnheader">
            bought
          </span>
        </div>
        {rows.map((r, i) => (
          <div key={sliceLabel(r)} className={"fx-budget-row" + (bought[i]! > 0 ? " fx-budget-row--in" : "")} role="row">
            <span className="fx-budget-x">{sliceLabel(r)}</span>
            <span className="fx-bar" title={`Λ ≈ ${r.ratio.toFixed(2)}`}>
              <i style={{ width: `${(8 + (92 * (Math.log(r.ratio) - minLog)) / (maxLog - minLog)).toFixed(1)}%` }} />
            </span>
            <span className="fx-budget-r">{bought[i]! > 0 ? (bought[i]! >= 0.999 ? "all" : pct(bought[i]!, 0)) : "–"}</span>
          </div>
        ))}
      </div>
      <div className="fx-controls">
        <label>
          <span>
            Budget <M>{"\\alpha"}</M> = <output>{pct(alpha, 0)}</output>
          </span>
          <input type="range" min={0.01} max={0.3} step={0.01} value={alpha} onChange={(e) => setAlpha(Number(e.target.value))} />
        </label>
      </div>
      <div className="fx-readouts">
        <div className="fx-r-alpha">
          spent (false-alarm rate)<output>{pct(alpha)}</output>
        </div>
        <div className="fx-r-good">
          bought (power)<output>{pct(power)}</output>
        </div>
      </div>
      <p className="fx-note">
        Whatever the budget, the slices bought first are always the ones furthest to the right, because Λ rises with{" "}
        <M>{"\\bar x"}</M>. "Best value first" turns into "reject when <M>{"\\bar x"}</M> is large".
      </p>
    </div>
  );
}

/* ================================================================= 5. ratio */

/** log Λ is a straight line in x̄, so a horizontal cut at log k is a vertical cut at c. */
export function RatioFigure() {
  // Starts at the size-5% threshold: log k = n[(μ1−μ0)c − (μ1²−μ0²)/2]/σ² with c = 0.1645.
  const [logK, setLogK] = useState(() => lrtOutcome({ ...EX, c: sizeAlphaThreshold(EX.mu0, EX.sigma, EX.n, 0.05) }).logK);
  const H = 250;
  const slope = (EX.n / EX.sigma ** 2) * (EX.mu1 - EX.mu0);
  const c = (logK + (EX.n / EX.sigma ** 2) * ((EX.mu1 ** 2 - EX.mu0 ** 2) / 2)) / slope;
  const xMin = -0.2;
  const xMax = 0.4;
  const yMin = -2.5;
  const yMax = 3.5;
  const pad = { l: 44, r: 16, t: 14, b: 30 };
  const sx = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * (W - pad.l - pad.r);
  const sy = (y: number) => pad.t + ((yMax - y) / (yMax - yMin)) * (H - pad.t - pad.b);
  const L = (x: number) => logLikelihoodRatio(EX, x);
  const obs = L(EX.xbar);

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="fx-svg" role="img" aria-label="The log likelihood ratio as a function of the sample mean">
        {[-2, -1, 0, 1, 2, 3].map((y) => (
          <g key={y}>
            <line x1={pad.l} x2={W - pad.r} y1={sy(y)} y2={sy(y)} className="fx-grid" />
            <text x={pad.l - 8} y={sy(y) + 4} textAnchor="end" className="fx-text">
              {y}
            </text>
          </g>
        ))}
        <rect
          x={sx(Math.max(c, xMin))}
          y={pad.t}
          width={Math.max(0, sx(xMax) - sx(Math.max(c, xMin)))}
          height={H - pad.t - pad.b}
          className="fx-power"
        />
        <line x1={sx(xMin)} x2={sx(xMax)} y1={sy(L(xMin))} y2={sy(L(xMax))} stroke="var(--teal)" strokeWidth={2.6} />
        <line x1={pad.l} x2={W - pad.r} y1={sy(logK)} y2={sy(logK)} className="fx-c" />
        <line x1={sx(c)} x2={sx(c)} y1={sy(logK)} y2={H - pad.b} className="fx-c" />
        <circle cx={sx(c)} cy={sy(logK)} r={5} className="fx-dot" />
        <text x={pad.l + 6} y={sy(logK) - 7} className="fx-text fx-text--ink">
          log k = {logK.toFixed(2)} (k = {Math.exp(logK).toFixed(2)})
        </text>
        <text x={sx(c) + 6} y={H - pad.b - 8} className="fx-text fx-text--ink">
          c = {c.toFixed(4)}
        </text>
        <circle cx={sx(EX.xbar)} cy={sy(obs)} r={5} fill="var(--teal)" />
        <text x={sx(EX.xbar) - 8} y={sy(obs) - 9} textAnchor="end" className="fx-text fx-text--teal">
          observed x̄ = 0.21, log Λ = {obs.toFixed(2)}
        </text>
        <text x={sx(xMax) - 4} y={sy(L(xMax)) + 18} textAnchor="end" className="fx-text fx-text--teal">
          log Λ(x̄)
        </text>
        <text x={W - pad.r} y={H - 8} textAnchor="end" className="fx-text">
          x̄ →
        </text>
      </svg>
      <div className="fx-controls">
        <label>
          <span>
            Likelihood-ratio threshold <M>{"k"}</M> = <output>{Math.exp(logK).toFixed(2)}</output>
          </span>
          <input type="range" min={-2} max={3} step={0.01} value={logK} onChange={(e) => setLogK(Number(e.target.value))} />
        </label>
      </div>
      <p className="fx-note">
        The line has slope <M>{"n(\\mu_1-\\mu_0)/\\sigma^2 = 10 > 0"}</M>, so it crosses every level <M>{"\\log k"}</M> exactly once.
        "Λ above k" (above the dashed line) and "<M>{"\\bar x"}</M> right of c" (the shaded band) are the same set of samples.
      </p>
    </div>
  );
}

/* ================================================================= 6. power */

/** n and μ1 are free; c is always the size-5% threshold. Top: the two curves. Bottom: power as a function of n. */
export function PowerLab() {
  const [n, setN] = useState(100);
  const [mu1, setMu1] = useState(0.1);
  const c = sizeAlphaThreshold(EX.mu0, EX.sigma, n, 0.05);
  const o = lrtOutcome({ mu0: EX.mu0, mu1, sigma: EX.sigma, n, c });
  const goal = lrtGoalReached(o.alpha, o.power);

  // top: densities
  const H1 = 200;
  const se = o.se;
  const xMin = Math.min(-0.35, -4 * se);
  const xMax = Math.max(0.55, mu1 + 4 * se);
  const pad = { l: 14, r: 14, t: 14, b: 26 };
  const peak = normPdf(0) / se;
  const sx = (x: number) => pad.l + ((x - xMin) / (xMax - xMin)) * (W - pad.l - pad.r);
  const sy = (y: number) => H1 - pad.b - (y / peak) * (H1 - pad.t - pad.b) * 0.9;

  // bottom: power curve over n
  const H2 = 190;
  const p2 = { l: 44, r: 16, t: 12, b: 28 };
  const nMax = 1000;
  const gx = (k: number) => p2.l + ((k - 10) / (nMax - 10)) * (W - p2.l - p2.r);
  const gy = (p: number) => p2.t + (1 - p) * (H2 - p2.t - p2.b);
  const powerAt = (k: number) =>
    lrtOutcome({ mu0: EX.mu0, mu1, sigma: EX.sigma, n: k, c: sizeAlphaThreshold(EX.mu0, EX.sigma, k, 0.05) }).power;
  const curve = useMemo(() => {
    const pts: string[] = [];
    for (let k = 10; k <= nMax; k += 10) pts.push(`${gx(k).toFixed(1)},${gy(powerAt(k)).toFixed(1)}`);
    return `M${pts.join("L")}`;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mu1]);
  const nFor80 = useMemo(() => {
    for (let k = 2; k <= 100000; k++) if (powerAt(k) >= 0.8) return k;
    return null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mu1]);

  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H1}`} className="fx-svg" role="img" aria-label="Sampling distributions at the chosen sample size">
        <path d={densityPath(mu1, se, xMin, Math.min(c, xMax), sx, sy, true)} className="fx-beta" />
        <path d={densityPath(EX.mu0, se, Math.min(c, xMax), xMax, sx, sy, true)} className="fx-alpha" />
        <path d={densityPath(EX.mu0, se, xMin, xMax, sx, sy, false)} className="fx-h0" />
        <path d={densityPath(mu1, se, xMin, xMax, sx, sy, false)} className="fx-h1" />
        <line x1={pad.l} x2={W - pad.r} y1={sy(0)} y2={sy(0)} className="fx-axis" />
        <line x1={sx(c)} x2={sx(c)} y1={pad.t - 4} y2={sy(0)} className="fx-c" />
        <text x={sx(c) + 6} y={pad.t + 6} className="fx-text fx-text--ink">
          c = {c.toFixed(4)} (α = 5%)
        </text>
        <text x={sx(0)} y={H1 - 8} textAnchor="middle" className="fx-text">
          0
        </text>
        <text x={sx(mu1)} y={H1 - 8} textAnchor="middle" className="fx-text fx-text--teal">
          μ₁ = {mu1.toFixed(2)}%
        </text>
      </svg>
      <div className="fx-legend" aria-hidden>
        <span><i className="fx-sw fx-sw--h0" /> X̄ under H₀</span>
        <span><i className="fx-sw fx-sw--h1" /> X̄ under H₁</span>
        <span><i className="fx-sw fx-sw--alpha" /> α</span>
        <span><i className="fx-sw fx-sw--beta" /> β</span>
      </div>

      <svg viewBox={`0 0 ${W} ${H2}`} className="fx-svg" role="img" aria-label="Power as a function of the sample size" style={{ marginTop: 10 }}>
        {[0, 0.2, 0.4, 0.6, 0.8, 1].map((p) => (
          <g key={p}>
            <line x1={p2.l} x2={W - p2.r} y1={gy(p)} y2={gy(p)} className={p === 0.8 ? "fx-c" : "fx-grid"} />
            <text x={p2.l - 8} y={gy(p) + 4} textAnchor="end" className="fx-text">
              {p * 100}%
            </text>
          </g>
        ))}
        <path d={curve} fill="none" stroke="var(--teal)" strokeWidth={2.4} />
        {nFor80 && nFor80 <= nMax ? (
          <>
            <line x1={gx(nFor80)} x2={gx(nFor80)} y1={gy(0.8)} y2={gy(0)} className="fx-grid" strokeDasharray="3 3" />
            <text x={gx(nFor80) + 5} y={gy(0) - 6} className="fx-text">
              n = {nFor80}
            </text>
          </>
        ) : null}
        <circle cx={gx(n)} cy={gy(o.power)} r={6} className="fx-dot" />
        <text
          x={gx(n) + (n > 800 ? -10 : 10)}
          y={gy(o.power) + (o.power > 0.85 ? 18 : -8)}
          textAnchor={n > 800 ? "end" : "start"}
          className="fx-text fx-text--ink"
        >
          n = {n}: power {pct(o.power)}
        </text>
        <text x={W - p2.r} y={H2 - 8} textAnchor="end" className="fx-text">
          sample size n (trading days) →
        </text>
      </svg>

      <div className="fx-controls">
        <label>
          <span>
            Sample size <M>{"n"}</M> = <output>{n}</output>
          </span>
          <input type="range" min={10} max={1000} step={1} value={n} onChange={(e) => setN(Number(e.target.value))} />
        </label>
        <label>
          <span>
            Alternative <M>{"\\mu_1"}</M> = <output>{mu1.toFixed(2)}%</output>
          </span>
          <input type="range" min={0.05} max={0.3} step={0.01} value={mu1} onChange={(e) => setMu1(Number(e.target.value))} />
        </label>
      </div>
      <div className="fx-readouts">
        <div className="fx-r-alpha">
          α<output>{pct(o.alpha)}</output>
        </div>
        <div className="fx-r-beta">
          β<output>{pct(o.beta)}</output>
        </div>
        <div className={o.power >= 0.8 ? "fx-r-good" : undefined}>
          power<output>{pct(o.power)}</output>
        </div>
        <div>
          LR threshold k<output>{Math.exp(o.logK) > 1e6 ? "> 10⁶" : Math.exp(o.logK).toFixed(2)}</output>
        </div>
      </div>
      <p className={"fx-note" + (goal ? " fx-note--done" : "")}>
        {goal ? (
          <>
            At <M>{`n = ${n}`}</M> the test catches a {mu1.toFixed(2)}% daily edge {pct(o.power, 0)} of the time, still with a 5%
            false-alarm rate.
          </>
        ) : (
          <>
            Challenge: with <M>{"\\mu_1 = 0.1\\%"}</M> per day, slide <M>{"n"}</M> until the power reaches 80%. Notice that <M>{"c"}</M> moves
            with <M>{"n"}</M> but never with <M>{"\\mu_1"}</M>.
          </>
        )}
      </p>
    </div>
  );
}

/* ========================================================= 7. discoveries */

/** 100 strategies with no edge at all, each tested at 5%: about 5 look "significant" anyway. */
export function DiscoveriesFigure() {
  const z = useMemo(() => seededNormals(20251113, 100), []);
  const crit = 1.645;
  const hits = z.filter((v) => v >= crit).length;
  const cols = 20;
  const cell = 26;
  const H = 5 * cell + 30;
  return (
    <div>
      <svg viewBox={`0 0 ${cols * cell + 20} ${H}`} className="fx-svg" role="img" aria-label={`${hits} of 100 zero-edge strategies pass a 5% test`}>
        {z.map((v, i) => {
          const x = 10 + (i % cols) * cell + cell / 2;
          const y = 10 + Math.floor(i / cols) * cell + cell / 2;
          const hit = v >= crit;
          return (
            <circle
              key={i}
              cx={x}
              cy={y}
              r={hit ? 9 : 7}
              fill={hit ? "var(--danger)" : "var(--rule-2)"}
              opacity={hit ? 0.85 : 1}
            />
          );
        })}
        <text x={10} y={H - 6} className="fx-text">
          each dot is one strategy with true mean 0 · red = "significant" at 5%
        </text>
      </svg>
      <p className="fx-note">
        {hits} of 100 pass, purely by luck. Backtest enough ideas and some will always look like winners; the test's 5% is per
        attempt, not for the whole search.
      </p>
    </div>
  );
}
