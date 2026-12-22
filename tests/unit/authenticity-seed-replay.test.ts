import { describe, it, expect } from "vitest";
import { createGenerator } from "../../src/integrity/rng";
import { runSeedReplay, type ReplaySeries } from "../../src/integrity/seed-replay";

function series(values: number[], places = 2): ReplaySeries {
  return {
    dataset_id: "data",
    column: "value",
    values,
    decimal_places: values.map(() => places),
    source: "dataset",
  };
}
const base = {
  declaredSeeds: [] as number[],
  commonSeeds: true,
  searchFrom: 0,
  searchTo: 99,
  maximumHypotheses: 2000000,
  timeBudgetMs: 60000,
};

describe("seed replay", () => {
  it("recovers Python gauss values with seed 42 at two decimal places", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from(
      { length: 16 },
      () => Math.round((100 + 15 * gen.normal()) * 100) / 100,
    );
    const result = runSeedReplay([series(values)], { ...base, declaredSeeds: [42] });
    expect(result.best?.generator).toBe("python_random");
    expect(result.best?.seed).toBe(42);
    expect(result.best?.net_bits).toBeGreaterThan(50);
    expect(result.hypotheses).toBeGreaterThan(0);
  });
  it("recovers NumPy legacy normal values from the searched range", () => {
    const gen = createGenerator("numpy_legacy_randomstate", 7);
    const values = Array.from({ length: 14 }, () => Math.round(gen.normal() * 100) / 100);
    const result = runSeedReplay([series(values)], base);
    expect(result.best?.generator).toBe("numpy_legacy_randomstate");
    expect(result.best?.seed).toBe(7);
    expect(result.best?.net_bits).toBeGreaterThan(30);
  });
  it("recovers R uniform values scaled to a round range", () => {
    const gen = createGenerator("r_mersenne_twister", 123);
    const values = Array.from(
      { length: 14 },
      () => Math.round(gen.random() * 10000) / 100,
    );
    const result = runSeedReplay([series(values)], {
      ...base,
      searchTo: 999,
    });
    expect(result.best?.generator).toBe("r_mersenne_twister");
    expect(result.best?.seed).toBe(123);
  });
  it("keeps a short integer match weak in bits", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from({ length: 6 }, () => gen.integer(1, 6));
    const result = runSeedReplay([series(values, 0)], {
      ...base,
      declaredSeeds: [42],
    });
    if (result.best) expect(result.best.net_bits).toBeLessThan(20);
  });
  it("reports truncation at the hypothesis budget", () => {
    const values = [1.11, 2.22, 3.33, 4.44, 5.55, 6.66, 7.77, 8.88];
    const result = runSeedReplay([series(values)], {
      ...base,
      maximumHypotheses: 10,
      searchTo: 9999,
    });
    expect(result.truncated).toBe(true);
    expect(result.searched_space).toContain("stopped");
  });
  it("finds no match for irregular measured-like values", () => {
    const values = [
      0.083, 0.121, 0.097, 0.214, 0.188, 0.302, 0.271, 0.419, 0.388, 0.512, 0.467, 0.603,
      0.551, 0.702, 0.664, 0.811,
    ];
    const result = runSeedReplay([series(values, 3)], {
      ...base,
      searchTo: 999,
    });
    expect(result.best === null || result.best.net_bits < 20).toBe(true);
  });
  it("uses extraction uncertainty for figure points", () => {
    const gen = createGenerator("mulberry32", 42);
    const values = Array.from({ length: 16 }, () => gen.random());
    const figureSeries: ReplaySeries = {
      dataset_id: "figure",
      column: "y",
      values,
      decimal_places: values.map(() => null),
      uncertainties: values.map(() => 0.01),
      source: "figure",
    };
    const result = runSeedReplay([figureSeries], { ...base, declaredSeeds: [42] });
    expect(["mulberry32", "python_random"]).toContain(result.best?.generator);
    expect(result.best?.net_bits).toBeGreaterThan(20);
  });

  it("recovers affine normal values off the parameter grid", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from(
      { length: 30 },
      () => Math.round((19 + 2.5 * gen.normal()) * 1000) / 1000,
    );
    const result = runSeedReplay([series(values, 3)], base);
    expect(result.best?.generator).toBe("python_random");
    expect(result.best?.seed).toBe(42);
    expect(result.best?.distribution).toBe("normal_affine");
    expect(result.best?.fitted_mu).toBeCloseTo(19, 6);
    expect(result.best?.fitted_sigma).toBeCloseTo(2.5, 6);
    expect(result.best?.exact_match).toBe(true);
    expect(result.best?.net_bits).toBeGreaterThan(50);
  });
  it("recovers independent Python lognormal holdout parameters", () => {
    const gen = createGenerator("python_random", 31418);
    const values = Array.from(
      { length: 30 },
      () => Math.round(Math.exp(2.1 + 0.35 * gen.normal()) * 10000) / 10000,
    );
    const result = runSeedReplay([series(values, 4)], {
      ...base,
      declaredSeeds: [31418],
      searchTo: 999,
    });
    expect(result.best?.generator).toBe("python_random");
    expect(result.best?.distribution).toBe("lognormal_affine");
  });
  it("recovers direct-U exponential holdouts", () => {
    const gen = createGenerator("numpy_legacy_randomstate", 31423);
    const values = Array.from(
      { length: 30 },
      () => Math.round((1 + 2.5 * -Math.log(gen.random())) * 10000) / 10000,
    );
    const result = runSeedReplay([series(values, 4)], {
      ...base,
      declaredSeeds: [31423],
      searchTo: 999,
    });
    expect(result.best?.generator).toBe("numpy_legacy_randomstate");
    expect(result.best?.distribution).toBe("exponential_affine");
  });
  it("recovers affine holdout parameters at other scales", () => {
    const genA = createGenerator("python_random", 7);
    const valuesA = Array.from(
      { length: 40 },
      () => Math.round((-3.25 + 0.37 * genA.normal()) * 100) / 100,
    );
    const resultA = runSeedReplay([series(valuesA, 2)], base);
    expect(resultA.best?.seed).toBe(7);
    expect(resultA.best?.fitted_mu).toBeCloseTo(-3.25, 6);
    expect(resultA.best?.fitted_sigma).toBeCloseTo(0.37, 6);
    const genB = createGenerator("python_random", 2024);
    const valuesB = Array.from(
      { length: 25 },
      () => Math.round((100 + 15 * genB.normal()) * 10) / 10,
    );
    const resultB = runSeedReplay([series(valuesB, 1)], base);
    expect(resultB.best?.seed).toBe(2024);
    expect(resultB.best?.fitted_mu).toBeCloseTo(100, 6);
    expect(resultB.best?.fitted_sigma).toBeCloseTo(15, 6);
  });
  it("does not exact-match shuffled or perturbed affine values", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from(
      { length: 30 },
      () => Math.round((19 + 2.5 * gen.normal()) * 1000) / 1000,
    );
    const shuffled = [...values].reverse();
    const shuffledResult = runSeedReplay([series(shuffled, 3)], base);
    expect(shuffledResult.best === null || shuffledResult.best.net_bits < 20).toBe(true);
    const perturbed = [...values];
    perturbed[10] = perturbed[10]! + 0.05;
    const perturbedResult = runSeedReplay([series(perturbed, 3)], base);
    expect(perturbedResult.best?.exact_match).not.toBe(true);
  });
  it("reports a robust near-match instead of hiding a perturbed replay", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from(
      { length: 30 },
      () => Math.round((19 + 2.5 * gen.normal()) * 1000) / 1000,
    );
    const perturbed = [...values];
    perturbed[10] = perturbed[10]! + 0.05;
    const perturbedResult = runSeedReplay([series(perturbed, 3)], {
      ...base,
      declaredSeeds: [42],
    });
    expect(perturbedResult.best?.exact_match).toBe(false);
    expect(perturbedResult.best?.net_bits).toBeGreaterThan(0);
    expect(perturbedResult.best?.net_bits).toBeLessThan(20);

    const noisy = values.map(
      (value, i) => Math.round((value + ((i % 5) - 2) * 0.002) * 1000) / 1000,
    );
    const noisyResult = runSeedReplay([series(noisy, 3)], {
      ...base,
      declaredSeeds: [42],
    });
    expect(noisyResult.best?.exact_match).toBe(false);
  });
  it("does not promote reversed, sorted or real-like values to near-exact matches", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from(
      { length: 30 },
      () => Math.round((19 + 2.5 * gen.normal()) * 1000) / 1000,
    );
    for (const changed of [
      [...values].reverse(),
      [...values].sort((a, b) => a - b),
      [
        12, 12.125, 16.5, 18, 18.625, 20, 20.375, 21, 21.625, 22, 23, 23.5, 15.25, 16.25,
        17.375,
      ],
    ]) {
      const result = runSeedReplay([series(changed, 3)], {
        ...base,
      });
      expect(result.best === null || result.best.net_bits < 20).toBe(true);
    }
  });
  it("localises an affine match to a named subsequence", () => {
    const gen = createGenerator("python_random", 123);
    const values = Array.from(
      { length: 15 },
      () => Math.round((17.57 + 2.2 * gen.normal()) * 1000) / 1000,
    );
    const sub: ReplaySeries = {
      ...series(values, 3),
      subsequence: "group = self",
      row_positions: values.map((_, i) => i * 2 + 2),
    };
    const result = runSeedReplay([sub], base);
    expect(result.best?.seed).toBe(123);
    expect(result.best?.subsequence).toBe("group = self");
    expect(result.best?.row_positions?.[0]).toBe(2);
    expect(result.best?.fitted_mu).toBeCloseTo(17.57, 6);
    expect(result.best?.fitted_sigma).toBeCloseTo(2.2, 6);
  });
});
