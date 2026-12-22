import {
  createGenerator,
  generatorSample,
  GENERATOR_NAMES,
  type RandomGenerator,
} from "./rng";
import type { SeedReplayBest } from "./types";
import { mean, median, sd } from "./stats";

export interface ReplaySeries {
  dataset_id: string;
  column: string;
  values: number[];
  decimal_places: Array<number | null>;
  uncertainties?: number[];
  source: "dataset" | "figure";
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
function hypothesesFor(series: ReplaySeries): Hypothesis[] {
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
  if (min >= -0.001 && max <= 1.001)
    add(
      "uniform_0_1",
      (g, n) => Array.from({ length: n }, () => g.random()),
      (_v, w) => w,
    );
  const aCandidates = [
    ...new Set([0, Math.floor(min), Math.round(min), Math.floor(min / 10) * 10]),
  ].filter((a) => a <= min + interval);
  const bCandidates = [
    ...new Set([1, 10, 100, 1000, Math.ceil(max), Math.round(max)]),
  ].filter((b) => b > min && b >= max - interval);
  for (const a of aCandidates.slice(0, 3))
    for (const b of bCandidates.slice(0, 4))
      if (b > a)
        add(
          `uniform_${a}_${b}`,
          (g, n) => Array.from({ length: n }, () => a + (b - a) * g.random()),
          (_v, w) => w / (b - a),
        );
  const muCandidates = [
    ...new Set([
      0,
      Math.round(m),
      Math.round(m / 5) * 5,
      Math.round(m / 10) * 10,
      Math.round(m / 50) * 50,
      Math.round(m / 100) * 100,
      ...[0, 1, 5, 10, 50, 100, 1000].filter(
        (v) => Math.abs(v - m) <= Math.max(2 * s, 1),
      ),
    ]),
  ];
  const sigmaCandidates = [
    ...new Set([
      1,
      Math.max(0.1, Math.round(s)),
      Math.max(1, Math.round(s / 5) * 5),
      Math.max(1, Math.round(s / 5) * 5 + 5),
      Math.max(1, Math.round(s / 10) * 10),
      ...[0.5, 2, 5, 10, 15, 20, 25, 50, 100].filter((v) => v >= s / 3 && v <= s * 3),
    ]),
  ];
  const normalParams: Array<[number, number, string]> = [
    [0, 1, "normal_0_1"],
    ...muCandidates.flatMap((mu) =>
      sigmaCandidates.map(
        (sigma) => [mu, sigma, `normal_${mu}_${sigma}`] as [number, number, string],
      ),
    ),
    [
      Math.round(m * 10) / 10,
      Math.round(s * 10) / 10 || 0.1,
      "normal_column_mean_sd_1dp",
    ],
    [
      Math.round(m * 100) / 100,
      Math.round(s * 100) / 100 || 0.01,
      "normal_column_mean_sd_2dp",
    ],
  ];
  const seenNormal = new Set<string>();
  for (const [mu, sigma, name] of normalParams) {
    const key = `${mu}:${sigma}`;
    if (seenNormal.has(key)) continue;
    seenNormal.add(key);
    add(
      name,
      (g, n) => Array.from({ length: n }, () => mu + sigma * g.normal()),
      (v, w) =>
        (w / (sigma * Math.sqrt(2 * Math.PI))) * Math.exp(-0.5 * ((v - mu) / sigma) ** 2),
    );
  }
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
    const scale = Math.round(m * 10) / 10 || m;
    add(
      `exponential_scale_${scale}`,
      (g, n) => Array.from({ length: n }, () => -scale * Math.log(1 - g.random())),
      (v, w) => (w / scale) * Math.exp(-v / scale),
    );
    const positive = values.filter((v) => v > 0);
    if (positive.length === values.length) {
      const logs = positive.map(Math.log);
      const mu = Math.round(mean(logs) * 10) / 10;
      const sigma = Math.round((sd(logs) || 0.5) * 10) / 10 || 0.1;
      add(
        `lognormal_${mu}_${sigma}`,
        (g, n) => Array.from({ length: n }, () => Math.exp(mu + sigma * g.normal())),
        (v, w) => w / Math.max(v, interval),
      );
    }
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
  void median;
  return hyps;
}
export interface SeedReplayResult {
  best: SeedReplayBest | null;
  hypotheses: number;
  seeds_tried: number;
  generators_tried: string[];
  truncated: boolean;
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
  const seedPlan: Array<{ seed: number; generators: string[]; offsets: number[] }> = [];
  const seenSeed = new Set<number>();
  const addSeed = (seed: number, generators: string[], offsets: number[]): void => {
    if (seenSeed.has(seed)) return;
    seenSeed.add(seed);
    seedPlan.push({ seed, generators, offsets });
  };
  options.declaredSeeds.forEach((seed) => addSeed(seed, allGenerators, [0, 1, 2, 5, 10]));
  if (options.commonSeeds)
    COMMON_SEEDS.forEach((seed) => addSeed(seed, allGenerators, [0]));
  for (let seed = options.searchFrom; seed <= options.searchTo; seed++)
    addSeed(seed, rangeGenerators, [0]);
  let hypotheses = 0;
  let truncated = false;
  let best: (SeedReplayBest & { raw_bits: number }) | null = null;
  const generatorsTried = new Set<string>();
  const usable = seriesList
    .filter((s) => s.values.length >= 4)
    .slice(0, 24)
    .map((s) => ({ ...s, values: s.values.slice(0, 100) }));
  outer: for (const series of usable) {
    const hyps = hypothesesFor(series);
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
              for (const order of [
                "as_supplied",
                "reversed",
                "sorted_ascending",
                "sorted_descending",
              ] as const) {
                if (
                  order !== "as_supplied" &&
                  !(plan.offsets.length > 1 && offset === 0 && stride === 1)
                )
                  continue;
                // Plain, clipped and truncated matching are three hypotheses.
                hypotheses += 3;
                if (hypotheses > options.maximumHypotheses) {
                  truncated = true;
                  break outer;
                }
                if (
                  hypotheses % 2000 === 0 &&
                  Date.now() - start > options.timeBudgetMs
                ) {
                  truncated = true;
                  break outer;
                }
                const target =
                  order === "reversed"
                    ? [...series.values].reverse()
                    : order === "sorted_ascending"
                      ? [...series.values].sort((a, b) => a - b)
                      : order === "sorted_descending"
                        ? [...series.values].sort((a, b) => b - a)
                        : series.values;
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
                  // Screen on the first values before generating the rest.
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
                  if (i >= 4 && matched < i + 1) break;
                }
                if (matched >= 4 && matched === target.length) {
                  if (!best || bits > best.raw_bits) {
                    best = {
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
                      raw_bits: bits,
                    };
                  }
                  if (bits - Math.log2(Math.max(1, hypotheses)) > 80) {
                    truncated = true;
                    break outer;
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
  if (best) {
    const { raw_bits, ...rest } = best;
    bestOut = {
      ...rest,
      net_bits: Math.round((raw_bits - Math.log2(Math.max(1, hypotheses))) * 10) / 10,
    };
  }
  return {
    best: bestOut,
    hypotheses,
    seeds_tried: seedPlan.length,
    generators_tried: [...generatorsTried],
    truncated,
    searched_space:
      `declared seeds ${options.declaredSeeds.join(", ") || "none"}; common seeds ${options.commonSeeds ? "on" : "off"}; ` +
      `range ${options.searchFrom} to ${options.searchTo}; priority generators for range search, all listed generators for declared and common seeds` +
      (truncated
        ? "; search stopped at a budget or after a decisive match"
        : "; search complete"),
  };
}
