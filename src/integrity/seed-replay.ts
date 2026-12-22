import {
  createGenerator,
  generatorSample,
  GENERATOR_NAMES,
  type RandomGenerator,
} from "./rng";
import type { SeedReplayBest } from "./types";
import { mean, sd } from "./stats";

export interface ReplaySeries {
  dataset_id: string;
  column: string;
  values: number[];
  decimal_places: Array<number | null>;
  uncertainties?: number[];
  source: "dataset" | "figure";
  subsequence?: string;
  row_positions?: number[];
}
interface Hypothesis {
  distribution: string;
  transform: string;
  generate: (gen: RandomGenerator, count: number) => number[];
  probability: (value: number, interval: number) => number;
  tolerance: (index: number) => number;
}
const COMMON_SEEDS = [
  0, 1, 2, 3, 7, 10, 13, 21, 42, 69, 99, 100, 123, 1234, 12345, 2020, 2021, 2022, 2023,
  2024, 2025, 2026, 2027, 2028, 2029, 2030, 31337, 271828, 314159,
];
function modePlaces(series: ReplaySeries): number {
  const places = series.decimal_places.filter((v) => v !== null) as number[];
  if (!places.length) return 6;
  const counts = new Map<number, number>();
  places.forEach((p) => counts.set(p, (counts.get(p) ?? 0) + 1));
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
}
function gammaSample(gen: RandomGenerator, shape: number): number {
  if (shape < 1) return gammaSample(gen, shape + 1) * gen.random() ** (1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (let guard = 0; guard < 10000; guard++) {
    const x = gen.normal();
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = gen.random();
    if (u < 1 - 0.0331 * x ** 4) return d * v;
    if (Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
  throw new Error("gamma sampling did not converge");
}
// Distributions with no two-parameter affine standardised form keep the
// parameter-grid hypotheses. Normal, uniform, exponential and lognormal
// values are searched by affine standardised-sequence replay below, so
// their parameters do not need to sit on a grid.
function legacyHypothesesFor(series: ReplaySeries): Hypothesis[] {
  const values = series.values;
  const places = Math.min(6, modePlaces(series));
  const interval = 10 ** -places;
  const tolerance = (i: number): number =>
    series.uncertainties?.[i] !== undefined
      ? Math.max(series.uncertainties[i]!, interval / 2)
      : interval / 2 + 1e-12;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const m = mean(values);
  const s = sd(values) || 1;
  const range = Math.max(max - min, interval);
  const hyps: Hypothesis[] = [];
  const add = (
    distribution: string,
    generate: Hypothesis["generate"],
    probability: Hypothesis["probability"],
  ): void => {
    hyps.push({
      distribution,
      transform: `rounded_${places}dp`,
      generate,
      probability,
      tolerance,
    });
  };
  if (values.every((v) => Number.isInteger(v))) {
    const lo = Math.min(0, Math.floor(min));
    const hi = Math.ceil(max);
    if (hi - lo >= 1 && hi - lo <= 100000)
      add(
        `integers_${lo}_${hi}`,
        (g, n) => Array.from({ length: n }, () => g.integer(lo, hi + 1)),
        () => 1 / (hi - lo + 1),
      );
    const unique = [...new Set(values)].sort((a, b) => a - b);
    if (unique.length >= 2 && unique.length <= 12)
      add(
        "choice_small_set",
        (g, n) => Array.from({ length: n }, () => unique[g.choiceIndex(unique.length)]!),
        () => 1 / unique.length,
      );
    const sorted = [...values].sort((a, b) => a - b);
    if (sorted.every((v, i) => v === i + sorted[0]!))
      add(
        "permutation",
        (g, n) => {
          const perm = g.permutation(values.length).map((v) => v + sorted[0]!);
          return perm.slice(0, n);
        },
        () => 1 / Math.max(2, values.length),
      );
    if (max >= 2 && m > 0) {
      const trials = Math.max(1, Math.round(max));
      const p = Math.min(0.99, Math.max(0.01, Math.round((m / trials) * 10) / 10));
      add(
        `binomial_${trials}_${p}`,
        (g, n) =>
          Array.from({ length: n }, () => {
            let successes = 0;
            for (let i = 0; i < trials; i++) if (g.random() < p) successes++;
            return successes;
          }),
        () => 1 / (trials + 1),
      );
      const lambda = Math.max(0.1, Math.round(m * 10) / 10);
      add(
        `poisson_${lambda}`,
        (g, n) =>
          Array.from({ length: n }, () => {
            const limit = Math.exp(-lambda);
            let k = 0;
            let prod = 1;
            do {
              k++;
              prod *= g.random();
            } while (prod > limit && k < 10000);
            return k - 1;
          }),
        () => Math.min(0.5, 1 / Math.sqrt(2 * Math.PI * lambda)),
      );
    }
  }
  if (min >= 0 && m > 0) {
    const shape = Math.max(0.1, Math.round(((m * m) / (s * s)) * 10) / 10);
    const gammaScale = Math.round(((s * s) / m) * 10) / 10 || 0.1;
    add(
      `gamma_${shape}_${gammaScale}`,
      (g, n) => Array.from({ length: n }, () => gammaSample(g, shape) * gammaScale),
      (_v, w) => w / range,
    );
  }
  if (min >= 0 && max <= 1) {
    const alpha = Math.max(0.1, (Math.round(m * 10) / 10) * 2);
    const beta = Math.max(0.1, (Math.round((1 - m) * 10) / 10) * 2);
    add(
      `beta_${alpha}_${beta}`,
      (g, n) =>
        Array.from({ length: n }, () => {
          const x = gammaSample(g, alpha);
          const y = gammaSample(g, beta);
          return x / (x + y);
        }),
      (_v, w) => w * 2,
    );
  }
  return hyps;
}

type AffineKind = "normal" | "uniform" | "exponential" | "lognormal";
const AFFINE_KINDS: AffineKind[] = ["normal", "uniform", "exponential", "lognormal"];

function standardisedSequence(
  generatorName: string,
  seed: number,
  kind: AffineKind,
  count: number,
  directExponential = false,
): number[] {
  const gen = createGenerator(generatorName, seed);
  if (kind === "normal" || kind === "lognormal")
    return Array.from({ length: count }, () => gen.normal());
  if (kind === "uniform") return Array.from({ length: count }, () => gen.random());
  if (directExponential)
    return Array.from({ length: count }, () => -Math.log(gen.random()));
  return Array.from({ length: count }, () => -Math.log(1 - gen.random()));
}

interface AffineFit {
  mu: number;
  sigma: number;
  maxResidual: number;
  rmse: number;
  exact: boolean;
  near: boolean;
  bits: number;
}

function affineProbability(
  kind: AffineKind,
  mu: number,
  sigma: number,
  value: number,
  width: number,
): number {
  if (kind === "normal")
    return (
      (width / (sigma * Math.sqrt(2 * Math.PI))) *
      Math.exp(-0.5 * ((value - mu) / sigma) ** 2)
    );
  if (kind === "uniform") return width / sigma;
  if (kind === "exponential")
    return value < mu ? width / sigma : (width / sigma) * Math.exp(-(value - mu) / sigma);
  // lognormal
  return (
    (width / (value * sigma * Math.sqrt(2 * Math.PI))) *
    Math.exp(-0.5 * ((Math.log(value) - mu) / sigma) ** 2)
  );
}

// Fit x = mu + sigma * z by least squares, then try mu and sigma rounded
// to 0-4 decimal places (with neighbours) and verify that regenerating
// mu + sigma * z reproduces every observed value within its rounding or
// extraction interval.
function fitAffine(
  kind: AffineKind,
  values: number[],
  z: number[],
  tolerances: number[],
): AffineFit | null {
  const n = values.length;
  const target = kind === "lognormal" ? values.map((v) => Math.log(v)) : values;
  const tolTarget =
    kind === "lognormal"
      ? tolerances.map((t, i) => t / Math.max(values[i]!, 1e-12))
      : tolerances;
  const mz = mean(z);
  const mx = mean(target);
  let szz = 0;
  let szx = 0;
  for (let i = 0; i < n; i++) {
    szz += (z[i]! - mz) ** 2;
    szx += (z[i]! - mz) * (target[i]! - mx);
  }
  if (szz <= 0) return null;
  const sigmaFit = szx / szz;
  if (!(sigmaFit > 0)) return null;
  const muFit = mx - sigmaFit * mz;
  const residuals = (mu: number, sigma: number): number[] =>
    target.map((x, i) => Math.abs(mu + sigma * z[i]! - x));
  const fitResiduals = residuals(muFit, sigmaFit);
  const leastSquaresMax = Math.max(...fitResiduals);
  const leastSquaresRmse = Math.sqrt(mean(fitResiduals.map((r) => r * r)));
  const nearThreshold =
    kind === "lognormal"
      ? Math.max(1e-6, Math.abs(sigmaFit) * 0.02)
      : Math.max(Math.max(...tolTarget) * 2, Math.max(1e-6, Math.abs(sigmaFit) * 0.02));
  const nearRmseThreshold =
    kind === "lognormal"
      ? Math.max(1e-6, Math.abs(sigmaFit) * 0.005)
      : Math.max(Math.max(...tolTarget) * 2, Math.max(1e-6, Math.abs(sigmaFit) * 0.005));
  const near =
    n >= 8 && leastSquaresMax <= nearThreshold && leastSquaresRmse <= nearRmseThreshold;

  const candidates: Array<{ mu: number; sigma: number; decimals: number }> = [
    { mu: muFit, sigma: sigmaFit, decimals: 99 },
  ];
  for (let decimals = 0; decimals <= 4; decimals++) {
    const step = 10 ** -decimals;
    const mu0 = Math.round(muFit / step) * step;
    const sigma0 = Math.round(sigmaFit / step) * step;
    for (const dmu of [-step, 0, step])
      for (const dsigma of [-step, 0, step]) {
        const sigma = sigma0 + dsigma;
        if (sigma > 0) candidates.push({ mu: mu0 + dmu, sigma, decimals });
      }
  }
  let chosen: (AffineFit & { decimals: number }) | null = null;
  for (const candidate of candidates) {
    const res = residuals(candidate.mu, candidate.sigma);
    const exact = res.every((r, i) => r <= tolTarget[i]! + 1e-9);
    if (!exact) continue;
    const maxResidual = Math.max(...res);
    const rmse = Math.sqrt(mean(res.map((r) => r * r)));
    if (
      !chosen ||
      candidate.decimals < chosen.decimals ||
      (candidate.decimals === chosen.decimals && maxResidual < chosen.maxResidual)
    )
      chosen = {
        mu: candidate.mu,
        sigma: candidate.sigma,
        maxResidual,
        rmse,
        exact: true,
        near: false,
        bits: 0,
        decimals: candidate.decimals,
      };
  }
  if (!chosen && near) {
    chosen = {
      mu: muFit,
      sigma: sigmaFit,
      maxResidual: leastSquaresMax,
      rmse: leastSquaresRmse,
      exact: false,
      near: true,
      bits: 0,
      decimals: 99,
    };
  }
  if (!chosen) return null;
  let bits = 0;
  for (let i = 0; i < n; i++) {
    const width = tolerances[i]! * 2;
    const p = Math.max(
      1e-15,
      Math.min(1, affineProbability(kind, chosen.mu, chosen.sigma, values[i]!, width)),
    );
    bits += -Math.log2(p);
  }
  // Two fitted parameters and the rounding-grid search are charged
  // against the match so short sequences stay weak.
  chosen.bits = chosen.exact ? bits - 6 : 24;
  return {
    mu: chosen.mu,
    sigma: chosen.sigma,
    maxResidual: chosen.maxResidual,
    rmse: chosen.rmse,
    exact: chosen.exact,
    near: chosen.near,
    bits: chosen.bits,
  };
}

export interface SeedReplayResult {
  best: SeedReplayBest | null;
  hypotheses: number;
  seeds_tried: number;
  generators_tried: string[];
  truncated: boolean;
  coverage_complete: boolean;
  coverage_fraction: number;
  series_searched: number;
  series_available: number;
  stop_reason: "complete" | "decisive_match" | "budget_exhausted" | "series_limit";
  unsupported_combinations: string[];
  searched_space: string;
}
export function runSeedReplay(
  seriesList: ReplaySeries[],
  options: {
    declaredSeeds: number[];
    commonSeeds: boolean;
    searchFrom: number;
    searchTo: number;
    maximumHypotheses: number;
    timeBudgetMs: number;
    generators?: string[];
  },
): SeedReplayResult {
  const start = Date.now();
  const priority = [
    "python_random",
    "numpy_legacy_randomstate",
    "numpy_pcg64",
    "r_mersenne_twister",
    "mulberry32",
  ];
  const allGenerators = options.generators?.length
    ? options.generators.filter((g) => GENERATOR_NAMES.includes(g))
    : GENERATOR_NAMES;
  const rangeGenerators = options.generators?.length ? allGenerators : priority;
  const seedPlan: Array<{
    seed: number;
    generators: string[];
    offsets: number[];
    declared: boolean;
    tier: "declared" | "common" | "range";
  }> = [];
  const seenSeed = new Set<number>();
  const addSeed = (
    seed: number,
    generators: string[],
    offsets: number[],
    declared: boolean,
    tier: "declared" | "common" | "range",
  ): void => {
    if (seenSeed.has(seed)) return;
    seenSeed.add(seed);
    seedPlan.push({ seed, generators, offsets, declared, tier });
  };
  options.declaredSeeds.forEach((seed) =>
    addSeed(seed, allGenerators, [0, 1, 2, 5, 10], true, "declared"),
  );
  if (options.commonSeeds)
    COMMON_SEEDS.forEach((seed) => addSeed(seed, allGenerators, [0], false, "common"));
  for (let seed = options.searchFrom; seed <= options.searchTo; seed++)
    addSeed(seed, rangeGenerators, [0], false, "range");

  let hypotheses = 0;
  let truncated = false;
  let decisiveStop = false;
  let best: (SeedReplayBest & { raw_bits: number }) | null = null;
  const generatorsTried = new Set<string>();
  const seriesPriority = (s: ReplaySeries): number =>
    s.subsequence === "whole column" ||
    s.subsequence?.startsWith("whole table") ||
    s.source === "figure"
      ? 0
      : s.subsequence?.includes(" = ")
        ? 1
        : s.subsequence?.includes("half")
          ? 2
          : 3;
  const eligible: ReplaySeries[] = seriesList
    .filter((s) => s.values.length >= 4)
    .sort((a, b) => seriesPriority(a) - seriesPriority(b))
    .map((s) => ({
      ...s,
      values: s.values.slice(0, 100),
      decimal_places: s.decimal_places.slice(0, 100),
      uncertainties: s.uncertainties?.slice(0, 100),
      row_positions: s.row_positions?.slice(0, 100),
    }));
  const seriesAvailable = eligible.length;
  const usable = eligible.slice(0, 16);
  const searchedSeries = new Set<ReplaySeries>();
  const legacyBySeries = new Map(
    eligible.map((series) => [series, legacyHypothesesFor(series)]),
  );
  const affinePlanWeight = seedPlan.reduce(
    (total, plan) =>
      total + plan.generators.length * (plan.offsets.length + (plan.declared ? 2 : 0)),
    0,
  );
  const legacyPlanWeight = seedPlan.reduce(
    (total, plan) =>
      total +
      (plan.tier === "range"
        ? 0
        : plan.generators.length * (plan.offsets.length + (plan.declared ? 2 : 0))),
    0,
  );
  const plannedFor = (seriesList: ReplaySeries[]): number =>
    seriesList.reduce((total, series) => {
      let affineKinds = 0;
      if (series.values.length >= 8) {
        affineKinds = 2;
        if (series.values.every((v) => v >= 0)) affineKinds += 2;
        if (series.values.every((v) => v > 0)) affineKinds += 1;
      }
      return (
        total +
        affineKinds * affinePlanWeight +
        (legacyBySeries.get(series)?.length ?? 0) * 3 * legacyPlanWeight
      );
    }, 0);
  const plannedHypotheses = plannedFor(eligible);
  const selectedHypotheses = plannedFor(usable);
  let coveredHypotheses = 0;
  const overBudget = (): boolean => {
    if (hypotheses > options.maximumHypotheses) return true;
    if (hypotheses % 2000 < 50 && Date.now() - start > options.timeBudgetMs) return true;
    return false;
  };
  const consider = (candidate: SeedReplayBest & { raw_bits: number }): boolean => {
    if (!best || candidate.raw_bits > best.raw_bits) best = candidate;
    if (candidate.raw_bits - Math.log2(Math.max(1, hypotheses)) > 80) {
      decisiveStop = true;
      truncated = true;
      return true;
    }
    return false;
  };

  // Phase 1: affine standardised-sequence replay. The standardised
  // sequence for a generator and seed is generated once and fitted
  // against every series, including group and parity subsequences.
  const maxSeriesLength = Math.max(0, ...usable.map((s) => s.values.length));
  const kindsNeeded = AFFINE_KINDS.filter(
    (kind) =>
      kind === "normal" ||
      kind === "uniform" ||
      (kind === "exponential" &&
        usable.some((s) => s.values.length >= 8 && Math.min(...s.values) >= 0)) ||
      (kind === "lognormal" &&
        usable.some((s) => s.values.length >= 8 && s.values.every((v) => v > 0))),
  );
  affine: for (const plan of seedPlan) {
    for (const generatorName of plan.generators) {
      generatorsTried.add(generatorName);
      for (const kind of kindsNeeded) {
        const zFullVariants: number[][] = [];
        try {
          zFullVariants.push(
            standardisedSequence(
              generatorName,
              plan.seed,
              kind,
              plan.declared ? 10 + 3 * maxSeriesLength : maxSeriesLength,
            ),
          );
          if (kind === "exponential")
            zFullVariants.push(
              standardisedSequence(
                generatorName,
                plan.seed,
                kind,
                plan.declared ? 10 + 3 * maxSeriesLength : maxSeriesLength,
                true,
              ),
            );
        } catch {
          continue;
        }
        for (const series of usable) {
          if (series.values.length < 8) continue;
          if (kind === "lognormal" && series.values.some((v) => v <= 0)) continue;
          if (kind === "exponential" && Math.min(...series.values) < 0) continue;
          const places = Math.min(6, modePlaces(series));
          const interval = 10 ** -places;
          const tolerances = series.values.map((_, i) =>
            series.uncertainties?.[i] !== undefined
              ? Math.max(series.uncertainties[i]!, interval / 2)
              : interval / 2 + 1e-12,
          );
          const orders = ["as_supplied"] as const;
          for (const offset of plan.offsets) {
            for (const zFull of zFullVariants) {
              const strides = plan.declared && offset === 0 ? [1, 2, 3] : [1];
              for (const stride of strides) {
                for (const order of orders) {
                  if (order !== "as_supplied" && !(offset === 0 && stride === 1))
                    continue;
                  hypotheses += 1;
                  if (overBudget()) {
                    truncated = true;
                    break affine;
                  }
                  coveredHypotheses += 1;
                  searchedSeries.add(series);
                  const target = series.values;
                  const z = target.map((_, i) => zFull[offset + stride * i]!);
                  if (z.some((v) => v === undefined || !Number.isFinite(v))) continue;
                  const fit = fitAffine(kind, target, z, tolerances);
                  if (!fit) continue;
                  const roundingUnit =
                    series.source === "figure" && series.uncertainties?.length
                      ? 2 *
                        [...series.uncertainties].sort((a, b) => a - b)[
                          Math.floor(series.uncertainties.length / 2)
                        ]!
                      : interval;
                  const stop = consider({
                    generator: generatorName,
                    seed: plan.seed,
                    distribution: `${kind}_affine`,
                    transform: `rounded_${places}dp`,
                    dataset_id: series.dataset_id,
                    column: series.column,
                    matched_values: target.length,
                    match_bits: Math.round(fit.bits * 10) / 10,
                    net_bits: 0,
                    offset,
                    stride,
                    order,
                    subsequence: series.subsequence,
                    row_positions: series.row_positions,
                    fitted_mu: Math.round(fit.mu * 1e6) / 1e6,
                    fitted_sigma: Math.round(fit.sigma * 1e6) / 1e6,
                    rounding_unit: roundingUnit,
                    max_residual: fit.maxResidual,
                    rmse: fit.rmse,
                    exact_match: fit.exact,
                    raw_bits: fit.bits,
                  });
                  if (stop) break affine;
                }
              }
            }
          }
        }
      }
    }
  }

  // Phase 2: legacy parameter-grid hypotheses for distributions with no
  // affine standardised form (integers, choice, permutation, binomial,
  // Poisson, gamma, beta).
  let legacyRangeTruncated = false;
  if (!truncated) {
    legacy: for (const series of usable) {
      const hyps = legacyBySeries.get(series)!;
      if (!hyps.length) continue;
      const places = Math.min(6, modePlaces(series));
      const interval = 10 ** -places;
      for (const plan of seedPlan) {
        for (const generatorName of plan.generators) {
          generatorsTried.add(generatorName);
          let baseGen: RandomGenerator | null = null;
          try {
            baseGen = createGenerator(generatorName, plan.seed);
          } catch {
            baseGen = null;
          }
          for (const hyp of hyps) {
            for (const offset of plan.offsets) {
              for (const stride of offset === 0 && plan.offsets.length > 1
                ? [1, 2, 3]
                : [1]) {
                for (const order of ["as_supplied"] as const) {
                  hypotheses += 3;
                  if (overBudget()) {
                    // Legacy grid hypotheses in the seed range are
                    // best-effort after affine coverage; declared and
                    // common seed legacy coverage is part of the
                    // defined coverage.
                    if (plan.tier === "range") legacyRangeTruncated = true;
                    else truncated = true;
                    break legacy;
                  }
                  if (plan.tier !== "range") coveredHypotheses += 3;
                  searchedSeries.add(series);
                  const target = series.values;
                  if (!baseGen) continue;
                  const needed = offset + stride * (target.length - 1) + 1;
                  const targetMin = Math.min(...target);
                  const targetMax = Math.max(...target);
                  const generateWith = (count: number): number[] => {
                    const gen = baseGen!.clone
                      ? baseGen!.clone()
                      : createGenerator(generatorName, plan.seed);
                    if (
                      hyp.distribution === "permutation" &&
                      generatorName === "r_mersenne_twister"
                    )
                      return generatorSample(
                        gen,
                        target.length,
                        target.length,
                        "rejection",
                      ).map((v) => v + targetMin);
                    if (
                      hyp.distribution === "permutation" &&
                      generatorName === "python_random"
                    )
                      return generatorSample(
                        gen,
                        target.length,
                        target.length,
                        "sample",
                      ).map((v) => v + targetMin);
                    return hyp.generate(gen, count);
                  };
                  const matchesAt = (generated: number[], i: number): boolean => {
                    const candidate = generated[offset + stride * i]!;
                    const tol = hyp.tolerance(i);
                    const clipped = Math.min(Math.max(candidate, targetMin), targetMax);
                    const truncatedValue = Math.trunc(candidate / interval) * interval;
                    return (
                      Math.abs(candidate - target[i]!) <= tol ||
                      Math.abs(clipped - target[i]!) <= tol ||
                      Math.abs(truncatedValue - target[i]!) <= tol
                    );
                  };
                  let generated: number[];
                  try {
                    const screenCount = Math.min(
                      needed,
                      offset + stride * Math.min(3, target.length - 1) + 1,
                    );
                    const screened = generateWith(screenCount);
                    let screenOk = true;
                    for (let i = 0; i < Math.min(4, target.length); i++)
                      if (!matchesAt(screened, i)) {
                        screenOk = false;
                        break;
                      }
                    if (!screenOk) continue;
                    generated = screenCount >= needed ? screened : generateWith(needed);
                  } catch {
                    continue;
                  }
                  let matched = 0;
                  let bits = 0;
                  for (let i = 0; i < target.length; i++) {
                    if (!matchesAt(generated, i)) break;
                    matched++;
                    const width = series.uncertainties?.[i]
                      ? series.uncertainties[i]! * 2
                      : interval;
                    const p = Math.max(
                      1e-15,
                      Math.min(1, hyp.probability(target[i]!, width)),
                    );
                    bits += -Math.log2(p);
                  }
                  if (matched >= 4 && matched === target.length) {
                    const stop = consider({
                      generator: generatorName,
                      seed: plan.seed,
                      distribution: hyp.distribution,
                      transform: hyp.transform,
                      dataset_id: series.dataset_id,
                      column: series.column,
                      matched_values: matched,
                      match_bits: Math.round(bits * 10) / 10,
                      net_bits: 0,
                      offset,
                      stride,
                      order,
                      subsequence: series.subsequence,
                      row_positions: series.row_positions,
                      exact_match: true,
                      raw_bits: bits,
                    });
                    if (stop) break legacy;
                  }
                }
              }
            }
          }
        }
      }
    }
  }

  let bestOut: SeedReplayBest | null = null;
  const bestFound = best as (SeedReplayBest & { raw_bits: number }) | null;
  if (bestFound) {
    const { raw_bits, ...rest } = bestFound;
    bestOut = {
      ...rest,
      net_bits: Math.round((raw_bits - Math.log2(Math.max(1, hypotheses))) * 10) / 10,
    };
  }
  const budgetStopped =
    truncated || (legacyRangeTruncated && coveredHypotheses < selectedHypotheses);
  const seriesLimitHit = seriesAvailable > usable.length;
  if (coveredHypotheses < plannedHypotheses || seriesLimitHit) truncated = true;
  const coverageComplete = !truncated;
  return {
    best: bestOut,
    hypotheses,
    seeds_tried: seedPlan.length,
    generators_tried: [...generatorsTried],
    truncated,
    coverage_complete: coverageComplete,
    coverage_fraction:
      plannedHypotheses === 0
        ? seriesLimitHit
          ? 0
          : 1
        : coveredHypotheses / plannedHypotheses,
    series_searched: searchedSeries.size,
    series_available: seriesAvailable,
    stop_reason: decisiveStop
      ? "decisive_match"
      : budgetStopped
        ? "budget_exhausted"
        : seriesLimitHit
          ? "series_limit"
          : truncated
            ? "budget_exhausted"
            : "complete",
    unsupported_combinations: [
      "numpy_pcg64 exponential native API (ziggurat)",
      "numpy_pcg64dxsm exponential native API (ziggurat)",
      "r_mersenne_twister exponential native API (Ahrens-Dieter)",
      "java_random exponential native API (none)",
      "seeded JavaScript generators exponential native API (none)",
    ],
    searched_space:
      `affine standardised-sequence replay (normal, uniform, exponential, lognormal) plus legacy grid hypotheses (integers, choice, permutation, binomial, Poisson, gamma, beta); ` +
      `declared seeds ${options.declaredSeeds.join(", ") || "none"} with offsets and strides, values as supplied; common seeds ${options.commonSeeds ? "on" : "off"}; ` +
      `range ${options.searchFrom} to ${options.searchTo} at offset 0; priority generators for range search, all listed generators for declared and common seeds; ` +
      `whole columns, group subsequences and parity subsequences; series searched ${searchedSeries.size} of ${seriesAvailable} by priority (whole, group, half, parity), cap 16` +
      (decisiveStop
        ? "; search stopped after a decisive match"
        : budgetStopped
          ? "; search stopped at a budget before the defined coverage completed"
          : seriesLimitHit
            ? "; search stopped at the series limit before all available series were searched"
            : truncated
              ? "; search stopped at a budget before the defined coverage completed"
              : legacyRangeTruncated
                ? "; defined coverage complete; legacy grid range search stopped at the hypothesis budget"
                : "; defined coverage complete"),
  };
}
