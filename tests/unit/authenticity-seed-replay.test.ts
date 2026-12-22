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
    expect(result.best?.generator).toBe("mulberry32");
    expect(result.best?.net_bits).toBeGreaterThan(20);
  });
});
