import { describe, it, expect } from "vitest";
import {
  arithmeticEvidence,
  biologicalEvidence,
  distributionEvidence,
  duplicationEvidence,
  evidence,
  extractManuscriptStatistics,
  metadataEvidence,
  scanCodeText,
} from "../../src/integrity/modules";
import {
  applyQValues,
  combineScores,
  familyScores,
  labelForVerdict,
  scoreEvidence,
  severityForVerdict,
  verdictForScore,
  FAMILY_CAPS,
} from "../../src/integrity/scoring";
import { buildTable, parseDatasetBuffer } from "../../src/integrity/ingest";
import type { IntegrityDatasetConfig, InternalTable } from "../../src/integrity/types";

function table(csv: string, config: IntegrityDatasetConfig = {}): InternalTable {
  const parsed = parseDatasetBuffer(Buffer.from(csv), "csv", config);
  return buildTable(
    "data",
    "data.csv",
    "csv",
    parsed,
    config,
    "measured",
    {
      maximum_rows: 100000,
      maximum_columns: 100,
    },
    "hash",
  );
}
function columnCsv(name: string, values: Array<number | string>): string {
  return `${name}\n${values.join("\n")}\n`;
}

describe("code and declaration scan", () => {
  it("finds seed declarations in Python, R and Julia code", () => {
    const py = scanCodeText(
      "analysis/sim.py",
      "import random\nrandom.seed(42)\nvalues = [random.gauss(0, 1)]\n",
    );
    expect(py.some((c) => c.kind === "seed_declaration" && c.seed === 42)).toBe(true);
    expect(py.some((c) => c.kind === "generator_call")).toBe(true);
    const r = scanCodeText("analysis/sim.R", "set.seed(123)\nx <- rnorm(10)\n");
    expect(r.some((c) => c.seed === 123)).toBe(true);
    const jl = scanCodeText("analysis/sim.jl", "Random.seed!(7)\nx = randn(10)\n");
    expect(jl.some((c) => c.seed === 7)).toBe(true);
  });
  it("records a stated simulation as a declared fact", () => {
    const found = scanCodeText(
      "README.md",
      "The data were simulated for this example.\n",
    );
    expect(found.some((c) => c.kind === "declared_simulation")).toBe(true);
  });
  it("does not execute or assess code style", () => {
    const found = scanCodeText("a.py", "x = 1  # a comment about style\n");
    expect(found).toHaveLength(0);
  });
});

describe("manuscript statistic extraction", () => {
  it("extracts mean, spread, n, percentage and test statistics", () => {
    const { statistics } = extractManuscriptStatistics(
      "results.md",
      "The mean was 12.34 ± 2.10 (n = 24). Response was 37.5% (9/24). " +
        "t(22) = 2.45, p = 0.023. r = 0.61.",
    );
    const kinds = statistics.map((s) => s.kind);
    expect(kinds).toContain("mean_spread");
    expect(kinds).toContain("sample_size");
    expect(kinds).toContain("percentage");
    expect(kinds).toContain("t_statistic");
    expect(kinds).toContain("p_value");
    expect(kinds).toContain("correlation");
  });
  it("extracts a stated simulated origin", () => {
    const { declared_origin } = extractManuscriptStatistics(
      "results.md",
      "Data were simulated under the null model.",
    );
    expect(declared_origin).toBe("simulated");
  });
});

describe("arithmetic feasibility", () => {
  it("flags a percentage that cannot come from the denominator", () => {
    const { statistics } = extractManuscriptStatistics(
      "r.md",
      "Response was 33.3% (n = 10).",
    );
    const records = arithmeticEvidence(statistics, []);
    expect(records.some((r) => r.test.includes("percentage"))).toBe(true);
  });
  it("passes a percentage that matches the denominator", () => {
    const { statistics } = extractManuscriptStatistics(
      "r.md",
      "Response was 30.0% (3/10).",
    );
    const records = arithmeticEvidence(statistics, []);
    expect(
      records.filter((r) => r.test.includes("percentage") && r.contribution > 0),
    ).toHaveLength(0);
  });
  it("flags an impossible Likert mean for the stated n", () => {
    const likert = table(columnCsv("score", [1, 2, 3, 4, 5, 3, 4, 2, 5, 3]), {
      column_rules: { score: { type: "likert", scale_minimum: 1, scale_maximum: 5 } },
    });
    const { statistics } = extractManuscriptStatistics(
      "r.md",
      "The mean score was 3.33 ± 1.10 (n = 10).",
    );
    const records = arithmeticEvidence(statistics, [likert]);
    expect(records.some((r) => r.contribution >= 50)).toBe(true);
  });
  it("flags a p value that does not match the reported t statistic", () => {
    const { statistics } = extractManuscriptStatistics(
      "r.md",
      "t(22) = 0.50, p = 0.001.",
    );
    const records = arithmeticEvidence(statistics, []);
    expect(records.some((r) => r.test.includes("p_value"))).toBe(true);
  });
});

describe("duplication and transformation", () => {
  it("finds duplicate rows and exact affine columns", () => {
    const rows = ["a,b"];
    for (let i = 0; i < 20; i++) rows.push(`${i},${2 * i + 1}`);
    rows.push("3,7", "3,7", "5,11", "5,11");
    const records = duplicationEvidence([table(rows.join("\n") + "\n")]);
    expect(records.some((r) => r.test.includes("duplicate"))).toBe(true);
    expect(
      records.some((r) => r.test.includes("affine") || r.test.includes("transform")),
    ).toBe(true);
  });
  it("finds a repeated subsequence", () => {
    const values = [1.1, 2.2, 3.3, 4.4, 5.5, 9.9, 8.8, 1.1, 2.2, 3.3, 4.4, 5.5, 7.7, 6.6];
    const records = duplicationEvidence([table(columnCsv("value", values))]);
    expect(records.length).toBeGreaterThan(0);
  });
});

describe("distribution shape", () => {
  it("abstains below the sample size gate", () => {
    const records = distributionEvidence([
      table(columnCsv("value", [1.0, 2.0, 3.0, 4.0, 5.0])),
    ]);
    expect(records.filter((r) => r.contribution >= 40)).toHaveLength(0);
  });
  it("flags terminal digit preference in a large column", () => {
    const values = Array.from({ length: 80 }, (_, i) => `${(i % 9) + 1}.0`);
    const records = distributionEvidence([table(columnCsv("value", values))]);
    expect(
      records.some((r) => r.family === "digits_rounding" && r.contribution > 0),
    ).toBe(true);
  });
  it("skips Benford for bounded percentage data", () => {
    const values = Array.from({ length: 120 }, (_, i) => ((i * 37) % 100) + 0.5);
    const records = distributionEvidence([
      table(columnCsv("percent", values), {
        column_rules: { percent: { type: "percentage" } },
      }),
    ]);
    expect(records.some((r) => r.test.includes("benford") && r.contribution > 0)).toBe(
      false,
    );
  });
});

describe("biological plausibility", () => {
  it("flags negative counts and out-of-range percentages", () => {
    const counts = table(columnCsv("count", [1, 2, -3, 4, 5, 6, 7, 8, 9, 10]), {
      column_rules: { count: { type: "count" } },
    });
    expect(biologicalEvidence([counts]).length).toBeGreaterThan(0);
    const pct = table(columnCsv("percent", [10, 20, 130, 40]), {
      column_rules: { percent: { type: "percentage" } },
    });
    expect(biologicalEvidence([pct]).length).toBeGreaterThan(0);
  });
  it("flags duplicate FASTA sequences", () => {
    const parsed = parseDatasetBuffer(
      Buffer.from(">a\nACGTACGT\n>b\nACGTACGT\n>c\nTTTTGGGG\n"),
      "fasta",
      {},
    );
    const seqTable = buildTable(
      "seq",
      "seq.fasta",
      "fasta",
      parsed,
      {},
      "measured",
      {
        maximum_rows: 100,
        maximum_columns: 10,
      },
      "hash",
    );
    expect(biologicalEvidence([seqTable]).length).toBeGreaterThan(0);
  });
});

describe("metadata evidence", () => {
  it("caps spreadsheet random formula evidence in the metadata family", () => {
    const parsed = parseDatasetBuffer(Buffer.from("value\n1\n2\n3\n"), "csv", {});
    parsed.formula_calls = ["RAND()"];
    const sheet = buildTable(
      "d",
      "d.xlsx",
      "xlsx",
      parsed,
      {},
      "measured",
      {
        maximum_rows: 100,
        maximum_columns: 10,
      },
      "hash",
    );
    const records = metadataEvidence([sheet], []);
    expect(records.length).toBeGreaterThan(0);
    const scores = familyScores(records);
    expect(scores.get("metadata") ?? 0).toBeLessThanOrEqual(FAMILY_CAPS.metadata);
  });
});

describe("scoring", () => {
  const record = (family: never, contribution: number) =>
    evidence({
      code: "authenticity.test",
      module: "test",
      family,
      test: "test",
      explanation: "test",
      contribution,
    });
  it("maps score bands to verdicts", () => {
    expect(verdictForScore(10, "measured", true, false)).toBe("no_concern_detected");
    expect(verdictForScore(50, "measured", true, false)).toBe(
      "manual_review_recommended",
    );
    expect(verdictForScore(80, "unknown", true, false)).toBe(
      "synthetic_pattern_detected",
    );
    expect(verdictForScore(95, "measured", true, false)).toBe(
      "inconsistent_with_declared_origin",
    );
    expect(verdictForScore(95, "unknown", true, false)).toBe(
      "synthetic_pattern_detected",
    );
    expect(verdictForScore(95, "measured", false, false)).toBe("insufficient_evidence");
    expect(verdictForScore(95, "simulated", true, true)).toBe(
      "consistent_with_declared_origin",
    );
  });
  it("keeps distribution, digits and metadata below the top band", () => {
    const scores = familyScores([
      record("distribution" as never, 100),
      record("digits_rounding" as never, 100),
      record("metadata" as never, 100),
    ]);
    expect(combineScores(scores)).toBeLessThanOrEqual(69);
  });
  it("lets exact replay reach the top band", () => {
    const result = scoreEvidence(
      [record("seed_replay" as never, 100)],
      "measured",
      true,
      false,
    );
    expect(result.score).toBeGreaterThanOrEqual(90);
    expect(result.verdict).toBe("inconsistent_with_declared_origin");
  });
  it("does not earn manual review from one weak family", () => {
    const result = scoreEvidence(
      [record("distribution" as never, 30)],
      "measured",
      true,
      false,
    );
    expect(result.verdict).toBe("no_concern_detected");
  });
  it("marks leave-one-family-out instability", () => {
    const result = scoreEvidence(
      [record("duplication" as never, 75), record("figure_consistency" as never, 55)],
      "unknown",
      true,
      false,
    );
    expect(["stable", "unstable"]).toContain(result.stability);
    if (result.stability === "unstable")
      expect(result.verdict).toBe("manual_review_recommended");
  });
  it("applies Benjamini-Hochberg q values within a family", () => {
    const records = [0.001, 0.04, 0.5].map((p) => {
      const r = record("distribution" as never, 50);
      r.p_value = p;
      return r;
    });
    applyQValues(records);
    expect(records[0]!.q_value).toBeCloseTo(0.003, 6);
    expect(records[2]!.q_value).toBeCloseTo(0.5, 6);
    expect(records[2]!.contribution).toBeLessThanOrEqual(10);
  });
  it("maps verdicts to labels and severities by mode", () => {
    expect(labelForVerdict("no_concern_detected")).toBe("authenticity:no-concern");
    expect(labelForVerdict("consistent_with_declared_origin")).toBe(
      "authenticity:no-concern",
    );
    expect(labelForVerdict("inconsistent_with_declared_origin")).toBe(
      "authenticity:inconsistent",
    );
    expect(severityForVerdict("inconsistent_with_declared_origin", 95, "advisory")).toBe(
      "info",
    );
    expect(severityForVerdict("inconsistent_with_declared_origin", 95, "error")).toBe(
      "error",
    );
    expect(severityForVerdict("manual_review_recommended", 50, "warning")).toBe(
      "warning",
    );
    expect(severityForVerdict("no_concern_detected", 0, "error")).toBe("info");
  });
});
