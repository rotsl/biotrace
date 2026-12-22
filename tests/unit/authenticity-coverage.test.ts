import { describe, it, expect } from "vitest";
import { createGenerator } from "../../src/integrity/rng";
import { runSeedReplay, type ReplaySeries } from "../../src/integrity/seed-replay";

function series(values: number[], places = 3): ReplaySeries {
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

describe("seed replay coverage metadata", () => {
  it("reports complete coverage when the defined search finishes", () => {
    const values = [
      0.083, 0.121, 0.097, 0.214, 0.188, 0.302, 0.271, 0.419, 0.388, 0.512, 0.467, 0.603,
      0.551, 0.702, 0.664, 0.811,
    ];
    const result = runSeedReplay([series(values)], base);
    expect(result.coverage_complete).toBe(true);
    expect(result.stop_reason).toBe("complete");
    expect(result.unsupported_combinations.join(" ")).toContain(
      "r_mersenne_twister exponential",
    );
    expect(result.unsupported_combinations.join(" ")).toContain(
      "numpy_pcg64 exponential",
    );
  });
  it("reports decisive_match when a decisive match stops the search", () => {
    const gen = createGenerator("python_random", 42);
    const values = Array.from(
      { length: 30 },
      () => Math.round((19 + 2.5 * gen.normal()) * 1000) / 1000,
    );
    const result = runSeedReplay([series(values)], base);
    expect(result.best?.seed).toBe(42);
    expect(result.stop_reason).toBe("decisive_match");
    expect(result.coverage_complete).toBe(false);
  });
  it("reports budget_exhausted when the hypothesis budget stops the search", () => {
    const values = [1.11, 2.22, 3.33, 4.44, 5.55, 6.66, 7.77, 8.88];
    const result = runSeedReplay([series(values, 2)], {
      ...base,
      maximumHypotheses: 10,
      searchTo: 9999,
    });
    expect(result.truncated).toBe(true);
    expect(result.stop_reason).toBe("budget_exhausted");
    expect(result.coverage_complete).toBe(false);
  });
  it("replays NumPy legacy exponential in its native inverse-CDF form", () => {
    // NumPy RandomState exponential is -log(1-U) on the uniform
    // sequence, so the affine exponential form is native exact here.
    const gen = createGenerator("numpy_legacy_randomstate", 42);
    const values = Array.from(
      { length: 20 },
      () => Math.round(-2.5 * Math.log(1 - gen.random()) * 1000) / 1000,
    );
    const result = runSeedReplay([series(values)], base);
    expect(result.best?.generator).toBe("numpy_legacy_randomstate");
    expect(result.best?.seed).toBe(42);
    expect(result.best?.distribution).toContain("exponential");
    expect(result.best?.exact_match).toBe(true);
  });
});
