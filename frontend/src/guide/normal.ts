/** Standard normal helpers for the likelihood-ratio lab. No dependencies. */

/** erf, Abramowitz & Stegun 7.1.26 (absolute error < 1.5e-7). */
function erf(x: number): number {
  const sign = x < 0 ? -1 : 1;
  const ax = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * ax);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) *
      t *
      Math.exp(-ax * ax);
  return sign * y;
}

/** Φ(z), the standard normal CDF. */
export function normCdf(z: number): number {
  return 0.5 * (1 + erf(z / Math.SQRT2));
}

/** φ(z), the standard normal density. */
export function normPdf(z: number): number {
  return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);
}

/** Φ⁻¹(p) by bisection on normCdf; accurate to ~1e-9 for p in (1e-12, 1 - 1e-12). */
export function normQuantile(p: number): number {
  if (!(p > 0 && p < 1)) throw new RangeError(`normQuantile: p must be in (0, 1), got ${p}`);
  let lo = -40;
  let hi = 40;
  for (let i = 0; i < 200 && hi - lo > 1e-12; i++) {
    const mid = (lo + hi) / 2;
    if (normCdf(mid) < p) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

export interface LrtState {
  mu0: number;
  mu1: number;
  sigma: number;
  n: number;
  /** Reject H0 when x̄ ≥ c (μ1 > μ0). */
  c: number;
}

export interface LrtOutcome {
  se: number;
  /** Type I error P_{μ0}(X̄ ≥ c). */
  alpha: number;
  /** Type II error P_{μ1}(X̄ < c). */
  beta: number;
  power: number;
  /** The likelihood-ratio threshold k with Λ > k ⇔ x̄ ≥ c (log scale). */
  logK: number;
}

export function lrtOutcome({ mu0, mu1, sigma, n, c }: LrtState): LrtOutcome {
  const se = sigma / Math.sqrt(n);
  const alpha = 1 - normCdf((c - mu0) / se);
  const beta = normCdf((c - mu1) / se);
  const logK = (n / (sigma * sigma)) * ((mu1 - mu0) * c - (mu1 * mu1 - mu0 * mu0) / 2);
  return { se, alpha, beta, power: 1 - beta, logK };
}

/** The size-α threshold c = μ0 + z_{1-α} σ/√n. Independent of μ1. */
export function sizeAlphaThreshold(mu0: number, sigma: number, n: number, alpha: number): number {
  return mu0 + normQuantile(1 - alpha) * (sigma / Math.sqrt(n));
}

/** Log likelihood ratio log Λ at an observed sample mean x̄ (Gaussian, known σ). */
export function logLikelihoodRatio({ mu0, mu1, sigma, n }: Omit<LrtState, "c">, xbar: number): number {
  return (n / (sigma * sigma)) * ((mu1 - mu0) * xbar - (mu1 * mu1 - mu0 * mu0) / 2);
}

/** The lab's goal: a size-5% test (α within half a point of 5%) whose power reaches 80%. */
export function lrtGoalReached(alpha: number, power: number): boolean {
  return Math.abs(alpha - 0.05) <= 0.005 && power >= 0.8;
}
