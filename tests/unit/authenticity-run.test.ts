import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import { loadConfig } from "../../src/config/load";
import { runAuthenticity } from "../../src/integrity/index";
import { generatePRComment } from "../../src/reporting/markdown";
import { EXCLUSIVE_GROUPS, REQUIRED_LABELS } from "../../src/github/labels";
import type { BioTraceReport } from "../../src/reporting/types";

const repoRoot = path.resolve(__dirname, "../..");
function workspace(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-auth-"));
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
}
const simulationCsv = fs.readFileSync(
  path.join(repoRoot, "examples/authenticity-simulation/data/simulated_values.csv"),
  "utf-8",
);

describe("authenticity run", () => {
  it("returns a disabled report object when the check is off", async () => {
    const root = workspace({});
    const { report, findings } = await runAuthenticity(undefined, root, "report.json");
    expect(report.enabled).toBe(false);
    expect(report.schema_version).toBe("1.0");
    expect(findings).toHaveLength(0);
  });
  it("passes the declared simulation example as consistent", async () => {
    const example = path.join(repoRoot, "examples/authenticity-simulation");
    const config = loadConfig(".github/biotrace.yml", example);
    const { report } = await runAuthenticity(
      config.integrity,
      example,
      path.join(os.tmpdir(), "biotrace-report.json"),
    );
    expect(report.verdict).toBe("consistent_with_declared_origin");
    expect(report.label).toBe("authenticity:no-concern");
    expect(report.seed_replay.best_match?.seed).toBe(42);
  });
  it("flags the same values as inconsistent when declared measured", async () => {
    const root = workspace({ "data/values.csv": simulationCsv });
    const { report, findings } = await runAuthenticity(
      {
        enabled: true,
        mode: "error",
        declared_origin: "measured",
        datasets: [
          { id: "values", path: "data/values.csv", columns: { include: ["value"] } },
        ],
        seed_replay: { enabled: true, declared_seeds: [42], search_to: 99 },
      },
      root,
      path.join(root, "report.json"),
    );
    expect(report.verdict).toBe("inconsistent_with_declared_origin");
    expect(report.evidence_score).toBeGreaterThanOrEqual(90);
    expect(findings.some((f) => f.severity === "error")).toBe(true);
    expect(report.calibrated_probability).toBeNull();
    expect(report.score_label).toBe("evidence_index");
  });
  it("runs the measured example without a synthetic verdict", async () => {
    const example = path.join(repoRoot, "examples/authenticity-measured");
    const config = loadConfig(".github/biotrace.yml", example);
    const { report } = await runAuthenticity(
      {
        ...config.integrity,
        seed_replay: {
          enabled: true,
          common_seeds: true,
          search_to: 99,
          time_budget_ms: 20000,
        },
      },
      example,
      path.join(os.tmpdir(), "biotrace-report.json"),
    );
    expect(report.seed_replay?.stop_reason).toBe("series_limit");
    expect(report.seed_replay?.coverage_complete).toBe(false);
    expect(report.verdict).toBe("insufficient_evidence");
    expect(report.datasets).toHaveLength(1);
    expect(report.figures).toHaveLength(1);
    expect(report.note).toContain("does not mean the data are genuine");
  }, 25_000);
  it("runs the figure-only example", async () => {
    const example = path.join(repoRoot, "examples/authenticity-figure-only");
    const config = loadConfig(".github/biotrace.yml", example);
    const { report } = await runAuthenticity(
      {
        ...config.integrity,
        seed_replay: {
          enabled: true,
          common_seeds: true,
          search_to: 99,
          time_budget_ms: 20000,
        },
      },
      example,
      path.join(os.tmpdir(), "biotrace-report.json"),
    );
    expect(report.figures).toHaveLength(1);
    expect(report.figures[0]!.points_extracted).toBeGreaterThanOrEqual(12);
  }, 25_000);
  it("reports unsupported formats with export advice instead of crashing", async () => {
    const root = workspace({ "data/results.rds": "not really rds" });
    const { report } = await runAuthenticity(
      {
        enabled: true,
        declared_origin: "measured",
        datasets: [{ id: "r", path: "data/results.rds" }],
      },
      root,
      path.join(root, "report.json"),
    );
    expect(report.verdict).toBe("insufficient_evidence");
    expect(JSON.stringify(report.checks_skipped)).toMatch(/CSV|export/i);
  });
  it("does not print raw values in findings by default", async () => {
    const root = workspace({ "data/values.csv": simulationCsv });
    const { report, findings } = await runAuthenticity(
      {
        enabled: true,
        declared_origin: "measured",
        datasets: [
          { id: "values", path: "data/values.csv", columns: { include: ["value"] } },
        ],
        seed_replay: { enabled: true, declared_seeds: [42], search_to: 99 },
      },
      root,
      path.join(root, "report.json"),
    );
    const firstValue = simulationCsv.split("\n")[1]!.split(",")[1]!;
    expect(JSON.stringify(findings)).not.toContain(firstValue);
    expect(report.extracted_points_path ?? null).toBeNull();
  });
  it("exports extracted points only when requested, with formula escaping", async () => {
    const example = path.join(repoRoot, "examples/authenticity-figure-only");
    const config = loadConfig(".github/biotrace.yml", example);
    const root = workspace({
      "figures/scatter.svg": fs.readFileSync(
        path.join(example, "figures/scatter.svg"),
        "utf-8",
      ),
    });
    const reportPath = path.join(root, "report.json");
    const { report } = await runAuthenticity(
      {
        ...config.integrity,
        seed_replay: { enabled: false },
        report: { include_extracted_points: true },
      },
      root,
      reportPath,
    );
    expect(report.extracted_points_path).toBeTruthy();
    const csvPath = path.join(path.dirname(reportPath), report.extracted_points_path!);
    expect(fs.existsSync(csvPath)).toBe(true);
    expect(fs.readFileSync(csvPath, "utf-8")).toContain("figure_id");
  });
  it("does not export extracted points outside the workspace", async () => {
    const example = path.join(repoRoot, "examples/authenticity-figure-only");
    const config = loadConfig(".github/biotrace.yml", example);
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-points-outside-"));
    const { report } = await runAuthenticity(
      {
        ...config.integrity,
        seed_replay: { enabled: false },
        report: { include_extracted_points: true },
      },
      example,
      path.join(outside, "report.json"),
    );
    expect(report.extracted_points_path).toBeUndefined();
    expect(report.limits_hit).toContain(
      "extracted points CSV path escapes the workspace",
    );
    expect(fs.existsSync(path.join(outside, "authenticity-extracted-points.csv"))).toBe(
      false,
    );
  });
  it("does not follow a symlink when exporting extracted points", async () => {
    const example = path.join(repoRoot, "examples/authenticity-figure-only");
    const config = loadConfig(".github/biotrace.yml", example);
    const root = workspace({
      "figures/scatter.svg": fs.readFileSync(
        path.join(example, "figures/scatter.svg"),
        "utf-8",
      ),
    });
    const outside = path.join(
      fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-points-link-")),
      "points.csv",
    );
    fs.writeFileSync(outside, "leave this file unchanged\n");
    try {
      fs.symlinkSync(outside, path.join(root, "authenticity-extracted-points.csv"));
    } catch {
      return;
    }

    const { report } = await runAuthenticity(
      {
        ...config.integrity,
        seed_replay: { enabled: false },
        report: { include_extracted_points: true },
      },
      root,
      path.join(root, "report.json"),
    );
    expect(report.extracted_points_path).toBeUndefined();
    expect(fs.readFileSync(outside, "utf-8")).toBe("leave this file unchanged\n");
  });
});

describe("authenticity config, labels, comment and schema", () => {
  it("rejects an invalid integrity config with a clear error", () => {
    const root = workspace({
      ".github/biotrace.yml": "version: 1\nintegrity:\n  enabled: true\n  mode: loud\n",
    });
    expect(() => loadConfig(".github/biotrace.yml", root)).toThrow();
  });
  it("keeps old configs working with no integrity section", () => {
    const root = workspace({ ".github/biotrace.yml": "version: 1\n" });
    const config = loadConfig(".github/biotrace.yml", root);
    expect(config.version).toBe(1);
    expect(config.integrity?.enabled ?? false).toBe(false);
  });
  it("defines the five authenticity labels in one exclusive group", () => {
    const names = REQUIRED_LABELS.map((l) => l.name);
    for (const label of [
      "authenticity:no-concern",
      "authenticity:manual-review",
      "authenticity:synthetic-pattern",
      "authenticity:inconsistent",
      "authenticity:insufficient-evidence",
    ])
      expect(names).toContain(label);
    const group = EXCLUSIVE_GROUPS.find((g) => g.includes("authenticity:no-concern"));
    expect(group).toHaveLength(5);
  });
  it("renders a short comment section without raw values", async () => {
    const root = workspace({ "data/values.csv": simulationCsv });
    const { report, findings } = await runAuthenticity(
      {
        enabled: true,
        declared_origin: "measured",
        datasets: [
          { id: "values", path: "data/values.csv", columns: { include: ["value"] } },
        ],
        seed_replay: { enabled: true, declared_seeds: [42], search_to: 99 },
      },
      root,
      path.join(root, "report.json"),
    );
    const full = {
      schema_version: "1.0",
      generated_at: new Date().toISOString(),
      status: "warning",
      score: { reproducibility: 80, components: [] },
      summary: {
        files_checked: 1,
        claims_checked: 0,
        figures_checked: 0,
        findings: findings.length,
        blocking_findings: 0,
      },
      findings,
      authenticity: report,
      ai: { enabled: false, status: "disabled", provider: null, advisory_only: true },
    } as unknown as BioTraceReport;
    const comment = generatePRComment(full);
    expect(comment).toContain("Data authenticity");
    expect(comment).toContain("evidence index");
    expect(comment).toContain("does not mean the data are genuine");
    const firstValue = simulationCsv.split("\n")[1]!.split(",")[1]!;
    expect(comment).not.toContain(firstValue);
  });
  it("validates example configs and a report against the JSON schemas", async () => {
    const ajv = new Ajv({ strict: false });
    addFormats(ajv);
    const configSchema = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "schemas/biotrace-config.schema.json"),
        "utf-8",
      ),
    );
    const reportSchema = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "schemas/biotrace-report.schema.json"),
        "utf-8",
      ),
    );
    const validateConfig = ajv.compile(configSchema);
    const yaml = await import("js-yaml");
    for (const example of [
      "authenticity-measured",
      "authenticity-simulation",
      "authenticity-figure-only",
      "minimal",
    ]) {
      const text = fs.readFileSync(
        path.join(repoRoot, "examples", example, ".github/biotrace.yml"),
        "utf-8",
      );
      const parsed = yaml.load(text);
      expect(validateConfig(parsed), JSON.stringify(validateConfig.errors)).toBe(true);
    }
    const root = workspace({ "data/values.csv": simulationCsv });
    const { report, findings } = await runAuthenticity(
      {
        enabled: true,
        declared_origin: "simulated",
        datasets: [
          { id: "values", path: "data/values.csv", columns: { include: ["value"] } },
        ],
        seed_replay: { enabled: true, declared_seeds: [42], search_to: 99 },
      },
      root,
      path.join(root, "report.json"),
    );
    const fullReport = {
      schema_version: "1.0",
      generated_at: new Date().toISOString(),
      status: "passed",
      score: { reproducibility: 90, components: [] },
      summary: {
        files_checked: 1,
        claims_checked: 0,
        figures_checked: 0,
        findings: findings.length,
        blocking_findings: 0,
      },
      findings,
      authenticity: report,
    };
    const validateReport = ajv.compile(reportSchema);
    expect(validateReport(fullReport), JSON.stringify(validateReport.errors)).toBe(true);
    // Metadata evidence may carry a null statistic.
    const metadataReport = JSON.parse(
      fs.readFileSync(
        path.join(repoRoot, "fixtures/authenticity/report-metadata-null-statistic.json"),
        "utf-8",
      ),
    );
    expect(validateReport(metadataReport), JSON.stringify(validateReport.errors)).toBe(
      true,
    );
    // An old report with no authenticity object still parses.
    const oldReport = { ...fullReport, authenticity: undefined };
    expect(validateReport(oldReport)).toBe(true);
  });
});
