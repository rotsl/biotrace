import { describe, it, expect } from "vitest";
import { createGenerator } from "../../src/integrity/rng";
import { runSeedReplay, type ReplaySeries } from "../../src/integrity/seed-replay";

function series(values: number[], subsequence = "whole column"): ReplaySeries {
  return {
    dataset_id: "data",
    column: "value",
    values,
    decimal_places: values.map(() => 3),
    source: "dataset",
    subsequence,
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

describe("coverage fraction and series priority", () => {
  it("reports fraction 1 and series counts on complete coverage", () => {
    const values = [0.11, 0.23, 0.37, 0.41, 0.53, 0.67, 0.71, 0.83, 0.97, 1.03];
    const result = runSeedReplay([series(values)], base);
    expect(result.coverage_complete).toBe(true);
    expect(result.coverage_fraction).toBe(1);
    expect(result.series_searched).toBe(1);
    expect(result.series_available).toBe(1);
  });
  it("reports a fraction below 1 when the budget stops the search", () => {
    const values = [1.11, 2.22, 3.33, 4.44, 5.55, 6.66, 7.77, 8.88];
    const result = runSeedReplay([series(values)], {
      ...base,
      maximumHypotheses: 10,
      searchTo: 9999,
    });
    expect(result.stop_reason).toBe("budget_exhausted");
    expect(result.coverage_fraction).toBeGreaterThan(0);
    expect(result.coverage_fraction).toBeLessThan(1);
  });
  it("counts only series actually searched before the budget stops", () => {
    const values = [1.11, 2.22, 3.33, 4.44, 5.55, 6.66, 7.77, 8.88];
    const result = runSeedReplay([series(values), series(values)], {
      ...base,
      generators: ["python_random"],
      commonSeeds: false,
      searchFrom: 0,
      searchTo: 0,
      maximumHypotheses: 1,
    });
    expect(result.stop_reason).toBe("budget_exhausted");
    expect(result.series_searched).toBe(1);
  });
  it("does not claim full coverage when declared-seed variants exceed the budget", () => {
    const values = [1.11, 2.22, 3.33, 4.44, 5.55, 6.66, 7.77, 8.88];
    const result = runSeedReplay([series(values)], {
      ...base,
      generators: ["python_random"],
      declaredSeeds: [42],
      commonSeeds: false,
      searchFrom: 42,
      searchTo: 42,
      maximumHypotheses: 10,
    });
    expect(result.stop_reason).toBe("budget_exhausted");
    expect(result.coverage_fraction).toBeLessThan(1);
  });
  it("caps series at 16 by priority and states it in the searched space", () => {
    const gen = createGenerator("python_random", 42);
    const whole = Array.from(
      { length: 20 },
      () => Math.round((10 + gen.normal()) * 1000) / 1000,
    );
    const many: ReplaySeries[] = [series(whole)];
    for (let i = 0; i < 20; i++)
      many.push(
        series(
          whole.map((v) => v + i),
          "odd row positions",
        ),
      );
    const result = runSeedReplay(many, base);
    expect(result.series_available).toBe(21);
    expect(result.series_searched).toBe(16);
    expect(result.searched_space).toContain("series searched 16 of 21");
    expect(result.best?.subsequence).toBe("whole column");
  });
  it("reports incomplete coverage when the series cap leaves series unsearched", () => {
    const values = [-1.23, -0.91, -0.34, 0.21, 0.37, 0.58, 0.79, 1.04];
    const result = runSeedReplay(
      Array.from({ length: 17 }, () => series(values)),
      {
        ...base,
        generators: ["python_random"],
        commonSeeds: false,
        searchFrom: 0,
        searchTo: 0,
      },
    );
    expect(result.stop_reason).toBe("series_limit");
    expect(result.coverage_complete).toBe(false);
    expect(result.truncated).toBe(true);
    expect(result.series_searched).toBe(16);
    expect(result.series_available).toBe(17);
    expect(result.coverage_fraction).toBe(16 / 17);
  });
});
