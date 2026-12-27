import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import type {
  AuthenticityReport,
  DeclaredOrigin,
  EvidenceRecord,
  FigureResult,
  IntegrityConfig,
  InternalTable,
} from "./types";
import type { Finding } from "../reporting/types";
import { createFinding } from "../reporting/findings";
import { globFiles } from "../utils/glob";
import { redactSecrets } from "../utils/patterns";
import {
  buildTable,
  detectFormat,
  parseDatasetBuffer,
  readInside,
  SUPPORTED_FORMATS,
  UNSUPPORTED_FORMATS,
} from "./ingest";
import { compareFigureToDataset, figureFormat, hammingHex, parseFigure } from "./figures";
import {
  arithmeticEvidence,
  biologicalEvidence,
  distributionEvidence,
  duplicationEvidence,
  evidence,
  extractManuscriptStatistics,
  metadataEvidence,
  scanCodeText,
  type CodeEvidence,
  type ManuscriptStatistic,
} from "./modules";
import { runSeedReplay, type ReplaySeries } from "./seed-replay";
import { runFigureForensics, type FigureForensics } from "./image-forensics";
import {
  applyQValues,
  labelForVerdict,
  scoreEvidence,
  severityForVerdict,
} from "./scoring";
import { median } from "./stats";

export interface AuthenticityRunResult {
  report: AuthenticityReport;
  findings: Finding[];
}
function relativePath(workspace: string, absolute: string): string {
  return path.relative(workspace, absolute).split(path.sep).join("/");
}
function isWithinPath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === "" ||
    (relative !== ".." &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}
function resolveSafeOutputPath(workspace: string, candidate: string): string | null {
  const root = path.resolve(workspace);
  const resolved = path.resolve(root, candidate);
  if (!isWithinPath(root, resolved)) return null;

  const realRoot = fs.realpathSync(root);
  let existingParent = path.dirname(resolved);
  while (!fs.existsSync(existingParent)) {
    const parent = path.dirname(existingParent);
    if (parent === existingParent) return null;
    existingParent = parent;
  }
  if (!isWithinPath(realRoot, fs.realpathSync(existingParent))) return null;
  return resolved;
}
async function expandPaths(
  workspace: string,
  item: { path?: string; glob?: string },
): Promise<string[]> {
  if (item.path) return [item.path.split("\\").join("/")];
  if (!item.glob) return [];
  try {
    const files = await globFiles(item.glob, workspace);
    return files
      .map((f) => relativePath(workspace, f))
      .filter((f) => !f.startsWith("../"))
      .sort()
      .slice(0, 200);
  } catch {
    return [];
  }
}
function emptyReport(config: IntegrityConfig): AuthenticityReport {
  return {
    schema_version: "1.0",
    enabled: false,
    mode: config.mode ?? "advisory",
    declared_origin: config.declared_origin ?? "unknown",
    verdict: "insufficient_evidence",
    evidence_score: 0,
    score_label: "evidence_index",
    calibrated_probability: null,
    stability: "not_applicable",
    label: "",
    datasets: [],
    figures: [],
    seed_replay: {
      enabled: false,
      generators_tried: [],
      seeds_tried: 0,
      hypotheses_counted: 0,
      best_match: null,
      truncated: false,
      coverage_complete: false,
      coverage_fraction: 0,
      series_searched: 0,
      series_available: 0,
      stop_reason: "not_run",
      unsupported_combinations: [],
      searched_space: "not run",
    },
    evidence: [],
    evidence_total: 0,
    evidence_truncated: false,
    findings: [],
    confounders_checked: [],
    confounders_not_checked: [],
    recommended_next_evidence: [],
    limits_hit: [],
    checks_skipped: [{ check: "authenticity", reason: "integrity.enabled is not true" }],
    code_evidence: [],
    manuscript_statistics: [],
    note: "No concern detected means the checks that could run found nothing. It does not mean the data are genuine.",
  };
}
function csvEscape(value: string): string {
  let text = value;
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}
export async function runAuthenticity(
  config: IntegrityConfig | undefined,
  workspace: string,
  reportPath: string,
): Promise<AuthenticityRunResult> {
  const cfg = config ?? {};
  if (!cfg.enabled) return { report: emptyReport(cfg), findings: [] };
  const started = Date.now();
  const mode = cfg.mode ?? "advisory";
  const limits = {
    maximum_file_bytes: cfg.limits?.maximum_file_bytes ?? 52428800,
    maximum_rows: cfg.limits?.maximum_rows ?? 1000000,
    maximum_columns: cfg.limits?.maximum_columns ?? 10000,
    maximum_figure_pixels: cfg.limits?.maximum_figure_pixels ?? 40000000,
    maximum_total_ms: cfg.limits?.maximum_total_ms ?? 180000,
    maximum_dataset_ms: cfg.limits?.maximum_dataset_ms ?? 60000,
    maximum_figure_ms: cfg.limits?.maximum_figure_ms ?? 60000,
  };
  const tables: InternalTable[] = [];
  const figures: FigureResult[] = [];
  const figureForensics: FigureForensics[] = [];
  const forensicsStarted = Date.now();
  const records: EvidenceRecord[] = [];
  const limitsHit: string[] = [];
  const skipped: Array<{ check: string; reason: string }> = [];
  const parseFindings: Array<{
    code: string;
    title: string;
    message: string;
    path?: string;
  }> = [];
  for (const datasetConfig of cfg.datasets ?? []) {
    const paths = await expandPaths(workspace, datasetConfig);
    if (!paths.length)
      parseFindings.push({
        code: "authenticity.dataset_not_found",
        title: "Authenticity dataset not found",
        message: `No file matched ${datasetConfig.path ?? datasetConfig.glob ?? "dataset"}; provenance is not demonstrated and requires verification.`,
        path: datasetConfig.path,
      });
    for (const [index, filePath] of paths.entries()) {
      const datasetStarted = Date.now();
      const format = detectFormat(filePath, datasetConfig.format);
      const id =
        datasetConfig.id && paths.length === 1
          ? datasetConfig.id
          : datasetConfig.id
            ? `${datasetConfig.id}-${index + 1}`
            : path.basename(filePath).replace(/\.[^.]+$/, "");
      if (!SUPPORTED_FORMATS.includes(format)) {
        const label = UNSUPPORTED_FORMATS[format] ?? format;
        records.push(
          evidence({
            code: "authenticity.unsupported_format",
            module: "ingestion",
            family: "metadata",
            dataset_id: id,
            test: "unsupported_format",
            direction: "neutral",
            contribution: 0,
            explanation: `${label} format is not supported for ${filePath}. Export CSV, TSV, XLSX or Parquet and run the check again.`,
            explained_by: "Export CSV, TSV, XLSX or Parquet.",
          }),
        );
        skipped.push({
          check: `dataset ${id}`,
          reason: `unsupported format ${label}; export CSV, TSV, XLSX or Parquet`,
        });
        continue;
      }
      const read = readInside(workspace, filePath, limits.maximum_file_bytes);
      if ("error" in read) {
        limitsHit.push(`${filePath}: ${read.error}`);
        parseFindings.push({
          code: "authenticity.dataset_unreadable",
          title: "Authenticity dataset could not be read",
          message: `${filePath}: ${read.error}. This requires verification.`,
          path: filePath,
        });
        continue;
      }
      try {
        const parsed = parseDatasetBuffer(read.buffer, format, datasetConfig);
        const hash = crypto.createHash("sha256").update(read.buffer).digest("hex");
        const table = buildTable(
          id,
          filePath,
          format,
          parsed,
          datasetConfig,
          datasetConfig.declared_origin ?? cfg.declared_origin ?? "unknown",
          limits,
          hash,
        );
        tables.push(table);
        if (table.sampled) limitsHit.push(`${filePath}: deterministic row sample used`);
        if (
          datasetConfig.expected_rows !== undefined &&
          table.row_count !== datasetConfig.expected_rows
        )
          records.push(
            evidence({
              code: "authenticity.figure_consistency_row_count",
              module: "figure_consistency",
              family: "figure_consistency",
              dataset_id: id,
              test: "expected_rows",
              sample_size: table.row_count,
              statistic: datasetConfig.expected_rows,
              direction: "inconsistent",
              contribution: 35,
              explanation: `Dataset ${id} has ${table.row_count} rows; config expects ${datasetConfig.expected_rows}.`,
              confounders_checked: ["configured expected rows"],
              explained_by: "Supply the complete dataset or correct expected_rows.",
            }),
          );
      } catch (err) {
        parseFindings.push({
          code: "authenticity.dataset_parse_failed",
          title: "Authenticity dataset could not be parsed",
          message: `${filePath}: ${redactSecrets(err instanceof Error ? err.message : String(err))}. This requires verification.`,
          path: filePath,
        });
      }
      if (Date.now() - datasetStarted > limits.maximum_dataset_ms)
        limitsHit.push(`${filePath}: per-dataset time budget exceeded after parsing`);
      if (Date.now() - started > limits.maximum_total_ms) {
        limitsHit.push("total authenticity time budget hit during dataset ingestion");
        break;
      }
    }
  }
  for (const figureConfig of cfg.figures ?? []) {
    const paths = await expandPaths(workspace, figureConfig);
    if (!paths.length)
      parseFindings.push({
        code: "authenticity.figure_not_found",
        title: "Authenticity figure not found",
        message: `No file matched ${figureConfig.path ?? figureConfig.glob ?? "figure"}; provenance is not demonstrated and requires verification.`,
        path: figureConfig.path,
      });
    for (const [index, filePath] of paths.entries()) {
      const figureStarted = Date.now();
      const read = readInside(workspace, filePath, limits.maximum_file_bytes);
      if ("error" in read) {
        limitsHit.push(`${filePath}: ${read.error}`);
        continue;
      }
      const id =
        figureConfig.id && paths.length === 1
          ? figureConfig.id
          : figureConfig.id
            ? `${figureConfig.id}-${index + 1}`
            : path.basename(filePath).replace(/\.[^.]+$/, "");
      try {
        const figure = parseFigure(
          read.buffer,
          id,
          filePath,
          figureConfig,
          figureConfig.declared_origin ?? cfg.declared_origin ?? "unknown",
          limits.maximum_figure_pixels,
        );
        figures.push(figure);
        if (
          cfg.forensics?.enabled &&
          Date.now() - forensicsStarted <
            (cfg.forensics.maximum_forensics_ms_per_run ?? 60000)
        )
          figureForensics.push(
            runFigureForensics(
              read.buffer,
              figure,
              cfg.forensics,
              limits.maximum_figure_pixels,
            ),
          );
        if (figureFormat(filePath) === "webp")
          skipped.push({
            check: `figure ${id}`,
            reason: "WebP pixel decoding unavailable",
          });
      } catch (err) {
        parseFindings.push({
          code: "authenticity.figure_parse_failed",
          title: "Authenticity figure could not be parsed",
          message: `${filePath}: ${redactSecrets(err instanceof Error ? err.message : String(err))}. This requires verification.`,
          path: filePath,
        });
      }
      if (Date.now() - figureStarted > limits.maximum_figure_ms)
        limitsHit.push(`${filePath}: per-figure time budget exceeded after parsing`);
    }
  }
  const manuscriptStats: ManuscriptStatistic[] = [];
  let manuscriptOrigin: string | null = null;
  for (const manuscript of cfg.manuscripts ?? []) {
    for (const filePath of await expandPaths(workspace, manuscript)) {
      const read = readInside(workspace, filePath, limits.maximum_file_bytes);
      if ("error" in read) {
        limitsHit.push(`${filePath}: ${read.error}`);
        continue;
      }
      if (/\.(pdf|docx)$/i.test(filePath)) {
        skipped.push({
          check: `manuscript ${filePath}`,
          reason:
            "PDF and DOCX manuscript reading is not available; supply Markdown, LaTeX or plain text",
        });
        continue;
      }
      const extracted = extractManuscriptStatistics(
        filePath,
        read.buffer.toString("utf-8"),
      );
      manuscriptStats.push(...extracted.statistics);
      manuscriptOrigin = manuscriptOrigin ?? extracted.declared_origin;
    }
  }
  const codeEvidence: CodeEvidence[] = [];
  for (const codeItem of cfg.code ?? []) {
    for (const filePath of await expandPaths(workspace, codeItem)) {
      const read = readInside(
        workspace,
        filePath,
        Math.min(limits.maximum_file_bytes, 10 * 1024 * 1024),
      );
      if ("error" in read) continue;
      codeEvidence.push(...scanCodeText(filePath, read.buffer.toString("utf-8")));
    }
  }
  const declaredOrigin: DeclaredOrigin =
    cfg.declared_origin ??
    (manuscriptOrigin === "simulated"
      ? "simulated"
      : manuscriptOrigin === "measured"
        ? "measured"
        : "unknown");
  for (const item of codeEvidence) {
    if (item.kind === "seed_declaration")
      records.push(
        evidence({
          code: "authenticity.code_seed_declaration",
          module: "code_declaration",
          family: "code_declaration",
          test: "seed_declaration",
          sample_size: 1,
          statistic: item.seed,
          direction: "supports_declared",
          contribution: 0,
          explanation: `A seed declaration was found in ${item.path} at line ${item.line}. A seed by itself is normal reproducibility practice and is not suspicion.`,
          confounders_checked: ["seed replay result considered separately"],
        }),
      );
    else if (item.kind === "declared_simulation")
      records.push(
        evidence({
          code: "authenticity.code_declared_simulation",
          module: "code_declaration",
          family: "code_declaration",
          test: "declared_simulation_statement",
          sample_size: 1,
          direction: "supports_declared",
          contribution: 0,
          explanation: `A simulation statement was found in ${item.path} at line ${item.line}.`,
          confounders_checked: ["stated fact only"],
        }),
      );
  }
  records.push(...duplicationEvidence(tables));
  records.push(...distributionEvidence(tables));
  records.push(...biologicalEvidence(tables));
  records.push(...arithmeticEvidence(manuscriptStats, tables));
  records.push(...metadataEvidence(tables, figures));
  for (const item of figureForensics)
    for (const sig of item.signals) {
      if (sig.verdict === "skipped") {
        skipped.push({
          check: `forensics ${sig.detector} ${item.figure_id}`,
          reason: sig.explanation,
        });
        continue;
      }
      if (sig.verdict !== "suspicious") continue;
      records.push(
        evidence({
          code:
            sig.detector === "ai"
              ? "authenticity.ai_generation_signal"
              : `authenticity.forensics_${sig.detector}`,
          module: "image-forensics",
          family: sig.detector === "ai" ? "ai_generation" : "image_forensics",
          figure_id: item.figure_id,
          test: sig.detector,
          sample_size: 1,
          statistic: sig.confidence,
          direction: "inconsistent",
          contribution: Math.round(55 * sig.confidence),
          explanation: `${item.path}: ${sig.explanation}`,
          confounders_checked: ["declared origin", "detector budget"],
        }),
      );
    }
  for (const figure of figures) {
    if (figure.config.compare_to) {
      const table = tables.find((t) => t.id === figure.config.compare_to!.dataset);
      if (table && figure.absolute_values) {
        const comparison = compareFigureToDataset(figure, table);
        if (comparison.unmatched_figure > 0 || comparison.missing_dataset > 0)
          records.push(
            evidence({
              code: "authenticity.figure_dataset_mismatch",
              module: "figure_consistency",
              family: "figure_consistency",
              figure_id: figure.id,
              dataset_id: table.id,
              test: "figure_dataset_point_match",
              sample_size: comparison.figure_n,
              statistic: comparison.matched,
              effect_size:
                comparison.figure_n > 0
                  ? comparison.unmatched_figure / comparison.figure_n
                  : 0,
              direction: "inconsistent",
              contribution: Math.min(
                55,
                20 +
                  50 * (comparison.unmatched_figure / Math.max(1, comparison.figure_n)),
              ),
              explanation: `${comparison.matched} figure point(s) match dataset rows within extraction tolerance; ${comparison.unmatched_figure} figure point(s) have no match and ${comparison.missing_dataset} dataset row(s) are missing from the figure. Figure n is ${comparison.figure_n} and dataset n is ${comparison.dataset_n}. This is a consistency finding.`,
              confounders_checked: ["extraction uncertainty", "axis calibration"],
              explained_by: "Supply the plotting data and axis calibration.",
            }),
          );
        const manuscriptN = manuscriptStats.find((s) => s.kind === "sample_size")?.values
          .n;
        if (manuscriptN !== undefined && manuscriptN !== comparison.figure_n)
          records.push(
            evidence({
              code: "authenticity.figure_manuscript_n",
              module: "figure_consistency",
              family: "figure_consistency",
              figure_id: figure.id,
              test: "figure_manuscript_sample_size",
              sample_size: comparison.figure_n,
              statistic: manuscriptN,
              direction: "inconsistent",
              contribution: 35,
              explanation: `Figure n is ${comparison.figure_n}; manuscript n is ${manuscriptN}.`,
              confounders_checked: ["extracted point count"],
              explained_by: "Supply the plotting data or correct the stated n.",
            }),
          );
      } else if (table && !figure.absolute_values) {
        skipped.push({
          check: `figure ${figure.id} against dataset ${table.id}`,
          reason: "axis calibration missing",
        });
      }
    }
    if (
      figure.bars.length >= 3 &&
      figure.bars.every(
        (b) =>
          Math.abs(b.value - Math.round(b.value)) <
          Math.max(0.02, Math.abs(b.value) * 0.01),
      )
    )
      records.push(
        evidence({
          code: "authenticity.figure_round_bars",
          module: "figure_consistency",
          family: "figure_consistency",
          figure_id: figure.id,
          test: "bar_values_round_numbers",
          sample_size: figure.bars.length,
          contribution: 25,
          explanation:
            "Every extracted bar value is close to a round number within extraction tolerance.",
          confounders_checked: ["extraction uncertainty"],
          explained_by: "Supply plotting data with unrounded bar values.",
        }),
      );
    if (figure.error_bars.length >= 3) {
      const lengths = figure.error_bars.map((e) => e.length);
      const repeated =
        lengths.length - new Set(lengths.map((v) => v.toPrecision(6))).size;
      if (repeated >= 2)
        records.push(
          evidence({
            code: "authenticity.figure_identical_error_bars",
            module: "figure_consistency",
            family: "figure_consistency",
            figure_id: figure.id,
            test: "identical_error_bar_lengths",
            sample_size: lengths.length,
            statistic: repeated,
            contribution: 30,
            explanation:
              "Error bar lengths repeat exactly within extraction tolerance across groups.",
            confounders_checked: ["extraction uncertainty"],
            explained_by: "Supply group SD, SEM or confidence interval values and n.",
          }),
        );
      const spreadStats = manuscriptStats.filter((s) => s.kind === "mean_spread");
      if (spreadStats.length && figure.absolute_values) {
        const medianLength = median(lengths);
        const candidates = spreadStats.flatMap((s) => [
          { label: "SD", value: s.values.spread! },
          { label: "SEM", value: s.values.spread! },
        ]);
        const closest = candidates.sort(
          (a, b) => Math.abs(a.value - medianLength) - Math.abs(b.value - medianLength),
        )[0];
        if (closest)
          records.push(
            evidence({
              code: "authenticity.figure_error_bar_type",
              module: "figure_consistency",
              family: "figure_consistency",
              figure_id: figure.id,
              test: "error_bar_type_inference",
              sample_size: lengths.length,
              statistic: medianLength,
              direction: "neutral",
              contribution: 0,
              explanation: `Median extracted error bar length is closest to the reported ${closest.label} value. Extraction uncertainty limits this inference.`,
              confounders_checked: ["reported spread", "extraction uncertainty"],
            }),
          );
      }
    }
  }
  for (let i = 0; i < figures.length; i++) {
    for (let j = i + 1; j < figures.length; j++) {
      const a = figures[i]!;
      const b = figures[j]!;
      if (a.hash === b.hash)
        records.push(
          evidence({
            code: "authenticity.figure_exact_duplicate",
            module: "figure_consistency",
            family: "figure_consistency",
            figure_id: b.id,
            test: "exact_panel_duplicate",
            sample_size: a.points.length,
            contribution: 70,
            explanation: `Figures ${a.id} and ${b.id} are byte-identical.`,
            confounders_checked: ["exact file hash"],
            explained_by: "Explain reused panels or supply the correct figure files.",
          }),
        );
      else if (a.perceptual_hash && hammingHex(a.perceptual_hash, b.perceptual_hash) <= 4)
        records.push(
          evidence({
            code: "authenticity.figure_near_duplicate",
            module: "figure_consistency",
            family: "figure_consistency",
            figure_id: b.id,
            test: "perceptual_hash_near_duplicate",
            sample_size: a.points.length,
            statistic: hammingHex(a.perceptual_hash, b.perceptual_hash),
            contribution: 45,
            explanation: `Figures ${a.id} and ${b.id} have near-identical perceptual hashes.`,
            confounders_checked: ["perceptual hash distance"],
            explained_by: "Explain reused panels or supply the correct figure files.",
          }),
        );
      const pointKey = (figure: FigureResult): string =>
        figure.points
          .map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`)
          .sort()
          .join(";");
      if (a.points.length >= 8 && pointKey(a) === pointKey(b))
        records.push(
          evidence({
            code: "authenticity.figure_repeated_points",
            module: "figure_consistency",
            family: "figure_consistency",
            figure_id: b.id,
            test: "repeated_point_set",
            sample_size: a.points.length,
            contribution: 65,
            explanation: `Figures ${a.id} and ${b.id} contain the same extracted point set within tolerance.`,
            confounders_checked: ["extraction tolerance"],
            explained_by: "Explain reused data or supply plotting data for both figures.",
          }),
        );
    }
  }
  // Measurement resolution heterogeneity: subgroups of one column
  // recorded on sharply different grids, such as multiples of 0.125 in
  // one group and arbitrary 0.001 values in another. Advisory only.
  for (const table of tables) {
    for (const column of table.columns) {
      const splits: Array<{ label: string; groups: Map<string, number[]> }> = [];
      for (const groupColumn of table.group_columns) {
        if (groupColumn.name === column.name) continue;
        const groups = new Map<string, number[]>();
        column.numeric.forEach((value, row) => {
          const group = groupColumn.raw[row];
          if (value === null || group === null || group === undefined || group === "")
            return;
          if (!groups.has(group)) groups.set(group, []);
          groups.get(group)!.push(value);
        });
        if (groups.size >= 2 && groups.size <= 12)
          splits.push({ label: groupColumn.name, groups });
      }
      const parityGroups = new Map<string, number[]>([
        ["odd row positions", []],
        ["even row positions", []],
      ]);
      column.numeric.forEach((value, row) => {
        if (value !== null)
          parityGroups
            .get(row % 2 === 0 ? "odd row positions" : "even row positions")!
            .push(value);
      });
      splits.push({ label: "row parity", groups: parityGroups });
      const seenSplit = new Set<string>();
      for (const split of splits) {
        const signature = [...split.groups.values()]
          .map((v) => v.join(","))
          .sort()
          .join("|");
        if (seenSplit.has(signature)) continue;
        seenSplit.add(signature);
        const profiles = [...split.groups.entries()]
          .filter(([, values]) => values.length >= 8)
          .map(([group, values]) => {
            const coarseUnits = [0.5, 0.25, 0.125, 0.1, 0.05];
            let coarseUnit: number | null = null;
            for (const unit of coarseUnits) {
              const fraction =
                values.filter((v) => Math.abs(v / unit - Math.round(v / unit)) < 1e-9)
                  .length / values.length;
              if (fraction >= 0.9) {
                coarseUnit = unit;
                break;
              }
            }
            const fineFraction =
              values.filter((v) => Math.abs(v / 0.125 - Math.round(v / 0.125)) >= 1e-9)
                .length / values.length;
            return { group, values, coarseUnit, fineFraction };
          });
        const coarse = profiles.filter((pr) => pr.coarseUnit !== null);
        const fine = profiles.filter(
          (pr) => pr.coarseUnit === null && pr.fineFraction >= 0.9,
        );
        if (!coarse.length || !fine.length) continue;
        const coarseText = coarse
          .map((pr) => `${pr.group} values are multiples of ${pr.coarseUnit}`)
          .join("; ");
        const fineText = fine
          .map((pr) => `${pr.group} values use a finer grid`)
          .join("; ");
        records.push(
          evidence({
            code: "authenticity.resolution_heterogeneity",
            module: "digits_rounding",
            family: "digits_rounding",
            dataset_id: table.id,
            column: column.name,
            test: "resolution_heterogeneity",
            sample_size: profiles.reduce((sum, pr) => sum + pr.values.length, 0),
            statistic: Math.max(...fine.map((pr) => pr.fineFraction)),
            contribution: 25,
            explanation: `Measurement resolution differs sharply within ${column.name} by ${split.label}: ${coarseText}; ${fineText}. Different instruments, rounding or generation can produce this. It is advisory evidence, not proof.`,
            confounders_checked: ["group and parity resolution profiles"],
            explained_by:
              "Supply instrument resolution and rounding rules for each group, or the raw unrounded values.",
            details: {
              split_by: split.label,
              groups: profiles.map((pr) => ({
                group: pr.group,
                n: pr.values.length,
                coarse_unit: pr.coarseUnit,
                fine_fraction: Math.round(pr.fineFraction * 1000) / 1000,
              })),
            },
          }),
        );
        break;
      }
    }
  }
  const replaySeries: ReplaySeries[] = [];
  const seenSeries = new Set<string>();
  const addSeries = (series: ReplaySeries): void => {
    if (series.values.length < 4) return;
    // Group and parity subsequences often coincide; keep the first,
    // most informative label for an identical value sequence.
    const key = `${series.dataset_id}|${series.column}|${series.values.join(",")}`;
    if (seenSeries.has(key)) return;
    seenSeries.add(key);
    replaySeries.push(series);
  };
  for (const table of tables) {
    for (const column of table.columns) {
      const rows: number[] = [];
      const values: number[] = [];
      const places: Array<number | null> = [];
      column.numeric.forEach((value, i) => {
        if (value !== null) {
          rows.push(i);
          values.push(value);
          places.push(column.decimal_places[i] ?? null);
        }
      });
      addSeries({
        dataset_id: table.id,
        column: column.name,
        values,
        decimal_places: places,
        source: "dataset",
        subsequence: "whole column",
        row_positions: rows.map((r) => r + 1),
      });
      // Half segments let a generated block inside a larger table replay
      // even when the full column does not.
      if (values.length >= 24) {
        const half = Math.floor(values.length / 2);
        addSeries({
          dataset_id: table.id,
          column: column.name,
          values: values.slice(0, half),
          decimal_places: places.slice(0, half),
          source: "dataset",
          subsequence: "first half",
          row_positions: rows.slice(0, half).map((r) => r + 1),
        });
        addSeries({
          dataset_id: table.id,
          column: column.name,
          values: values.slice(half),
          decimal_places: places.slice(half),
          source: "dataset",
          subsequence: "second half",
          row_positions: rows.slice(half).map((r) => r + 1),
        });
      }
      // Group subsequences from low-cardinality categorical columns in
      // the same file, so a generated group can replay and be localised
      // by group value. Unique ID columns never qualify as group columns.
      for (const groupColumn of table.group_columns) {
        if (groupColumn.name === column.name) continue;
        const byGroup = new Map<string, number[]>();
        rows.forEach((row, i) => {
          const group = groupColumn.raw[row];
          if (group === null || group === undefined || group === "") return;
          if (!byGroup.has(group)) byGroup.set(group, []);
          byGroup.get(group)!.push(i);
        });
        if (byGroup.size < 2 || byGroup.size > 12) continue;
        for (const [group, indexes] of byGroup) {
          if (indexes.length < 8) continue;
          addSeries({
            dataset_id: table.id,
            column: column.name,
            values: indexes.map((i) => values[i]!),
            decimal_places: indexes.map((i) => places[i] ?? null),
            source: "dataset",
            subsequence: `${groupColumn.name} = ${group}`,
            row_positions: indexes.map((i) => rows[i]! + 1),
          });
        }
      }
      // Interleaved parity subsequences, localised by row positions.
      if (values.length >= 16) {
        for (const parity of [0, 1]) {
          const indexes = values.map((_, i) => i).filter((i) => rows[i]! % 2 === parity);
          if (indexes.length < 8) continue;
          addSeries({
            dataset_id: table.id,
            column: column.name,
            values: indexes.map((i) => values[i]!),
            decimal_places: indexes.map((i) => places[i] ?? null),
            source: "dataset",
            subsequence: parity === 0 ? "odd row positions" : "even row positions",
            row_positions: indexes.map((i) => rows[i]! + 1),
          });
        }
      }
    }
    const numericColumns = table.columns.filter((c) => c.numeric.some((v) => v !== null));
    if (numericColumns.length >= 2 && table.row_count >= 2) {
      const rowMajor: number[] = [];
      const columnMajor: number[] = [];
      for (let r = 0; r < table.row_count; r++)
        for (const column of numericColumns)
          if (column.numeric[r] !== null) rowMajor.push(column.numeric[r]!);
      for (const column of numericColumns)
        for (const value of column.numeric) if (value !== null) columnMajor.push(value);
      if (rowMajor.length >= 8 && rowMajor.length <= 1000) {
        addSeries({
          dataset_id: table.id,
          column: "all_values_row_major",
          values: rowMajor,
          decimal_places: rowMajor.map(() => 2),
          source: "dataset",
          subsequence: "whole table row-major",
        });
        addSeries({
          dataset_id: table.id,
          column: "all_values_column_major",
          values: columnMajor,
          decimal_places: columnMajor.map(() => 2),
          source: "dataset",
          subsequence: "whole table column-major",
        });
      }
    }
  }
  for (const figure of figures) {
    const bySeries = new Map<string, typeof figure.points>();
    for (const point of figure.points.filter((p) => p.kind === "marker")) {
      if (!bySeries.has(point.series)) bySeries.set(point.series, []);
      bySeries.get(point.series)!.push(point);
    }
    for (const [series, points] of bySeries) {
      if (points.length >= 4)
        addSeries({
          dataset_id: figure.id,
          column: `${series}_y`,
          values: points.map((p) => p.y),
          decimal_places: points.map(() => 6),
          uncertainties: points.map((p) => p.y_uncertainty),
          source: "figure",
        });
    }
  }
  const seedConfig = cfg.seed_replay ?? {};
  const declaredSeeds = [
    ...(seedConfig.declared_seeds ?? []),
    ...codeEvidence.filter((c) => c.seed !== undefined).map((c) => c.seed!),
  ];
  const replay =
    seedConfig.enabled === false
      ? {
          best: null,
          hypotheses: 0,
          seeds_tried: 0,
          generators_tried: [],
          truncated: false,
          coverage_complete: false,
          coverage_fraction: 0,
          series_searched: 0,
          series_available: 0,
          stop_reason: "not_run" as const,
          unsupported_combinations: [] as string[],
          searched_space: "seed replay disabled in config",
        }
      : runSeedReplay(replaySeries, {
          declaredSeeds: [...new Set(declaredSeeds)],
          commonSeeds: seedConfig.common_seeds ?? true,
          searchFrom: seedConfig.search_from ?? 0,
          searchTo: seedConfig.search_to ?? 9999,
          maximumHypotheses: seedConfig.maximum_hypotheses ?? 2000000,
          timeBudgetMs: Math.min(
            seedConfig.time_budget_ms ?? 60000,
            Math.max(1000, limits.maximum_total_ms - (Date.now() - started)),
          ),
          generators: seedConfig.generators,
        });
  if (replay.truncated && !(replay.best && replay.best.net_bits >= 20))
    limitsHit.push("seed replay search truncated");
  let consistentDeclared = false;
  if (replay.best && replay.best.net_bits >= 20) {
    const contribution =
      replay.best.net_bits >= 50 ? 100 : replay.best.net_bits >= 30 ? 85 : 55;
    const originForMatch =
      tables.find((t) => t.id === replay.best!.dataset_id)?.declared_origin ??
      figures.find((f) => f.id === replay.best!.dataset_id)?.declared_origin ??
      declaredOrigin;
    if (originForMatch === "simulated" || originForMatch === "synthetic") {
      consistentDeclared = true;
      records.push(
        evidence({
          code: "authenticity.seed_replay_consistent",
          module: "seed_replay",
          family: "seed_replay",
          dataset_id: replay.best.dataset_id,
          column: replay.best.column,
          test: "seed_replay_match",
          sample_size: replay.best.matched_values,
          statistic: replay.best.net_bits,
          direction: "supports_declared",
          contribution: 0,
          explanation: `Values replay from ${replay.best.generator} with seed ${replay.best.seed} under ${replay.best.distribution}${replay.best.subsequence ? ` in subsequence ${replay.best.subsequence}` : ""}. Net evidence is ${replay.best.net_bits} bits after counting ${replay.hypotheses} hypotheses. This matches the declared origin.`,
          confounders_checked: ["hypothesis count", "rounding or extraction interval"],
          details: {
            generator: replay.best.generator,
            seed: replay.best.seed,
            offset: replay.best.offset,
            stride: replay.best.stride,
            order: replay.best.order,
            subsequence: replay.best.subsequence ?? null,
            row_positions: replay.best.row_positions ?? null,
            fitted_mu: replay.best.fitted_mu ?? null,
            fitted_sigma: replay.best.fitted_sigma ?? null,
            n: replay.best.matched_values,
            rounding_unit: replay.best.rounding_unit ?? null,
            max_residual: replay.best.max_residual ?? null,
            rmse: replay.best.rmse ?? null,
            exact_match: replay.best.exact_match ?? null,
          },
        }),
      );
    } else {
      records.push(
        evidence({
          code: "authenticity.seed_replay_match",
          module: "seed_replay",
          family: "seed_replay",
          dataset_id: replay.best.dataset_id,
          column: replay.best.column,
          test: "seed_replay_match",
          sample_size: replay.best.matched_values,
          statistic: replay.best.net_bits,
          contribution,
          explanation: `Pattern consistent with generated values: ${replay.best.matched_values} values replay from ${replay.best.generator} with seed ${replay.best.seed} under ${replay.best.distribution}${replay.best.subsequence ? ` in subsequence ${replay.best.subsequence}` : ""}${replay.best.fitted_mu !== undefined ? ` with fitted mu ${replay.best.fitted_mu} and fitted sigma ${replay.best.fitted_sigma}` : ""}. Match bits ${replay.best.match_bits}, hypotheses ${replay.hypotheses}, net bits ${replay.best.net_bits}. This requires verification and does not show intent.`,
          confounders_checked: ["hypothesis count", "rounding or extraction interval"],
          details: {
            generator: replay.best.generator,
            seed: replay.best.seed,
            offset: replay.best.offset,
            stride: replay.best.stride,
            order: replay.best.order,
            subsequence: replay.best.subsequence ?? null,
            row_positions: replay.best.row_positions ?? null,
            fitted_mu: replay.best.fitted_mu ?? null,
            fitted_sigma: replay.best.fitted_sigma ?? null,
            n: replay.best.matched_values,
            rounding_unit: replay.best.rounding_unit ?? null,
            max_residual: replay.best.max_residual ?? null,
            rmse: replay.best.rmse ?? null,
            exact_match: replay.best.exact_match ?? null,
          },
          explained_by:
            "Supply raw instrument files, the analysis script, or the seed and simulation code if generation was intended.",
        }),
      );
    }
  } else if (replay.best && replay.best.net_bits >= 0) {
    records.push(
      evidence({
        code: "authenticity.seed_replay_weak",
        module: "seed_replay",
        family: "seed_replay",
        dataset_id: replay.best.dataset_id,
        column: replay.best.column,
        test: "seed_replay_weak_match",
        sample_size: replay.best.matched_values,
        statistic: replay.best.net_bits,
        direction: "neutral",
        contribution: 0,
        explanation: `A weak replay match below 20 net bits was found and is reported as a note only.`,
        confounders_checked: ["hypothesis count"],
      }),
    );
  }
  const coverageIncomplete =
    replay.truncated &&
    !replay.coverage_complete &&
    !(replay.best && replay.best.net_bits >= 20);
  if (coverageIncomplete)
    records.push(
      evidence({
        code: "authenticity.seed_replay_incomplete_coverage",
        module: "seed_replay",
        family: "seed_replay",
        test: "seed_replay_coverage",
        sample_size: replay.seeds_tried,
        statistic: replay.hypotheses,
        direction: "neutral",
        contribution: 0,
        explanation: `Seed replay stopped before the defined coverage completed (${replay.hypotheses} hypotheses counted). A generator, seed or transform outside the searched space may have been used, so the absence of a replay match is not clean evidence. Searched space: ${replay.searched_space}.`,
        confounders_checked: ["hypothesis and time budgets", "series limit"],
        explained_by:
          replay.stop_reason === "series_limit"
            ? "Check fewer columns or datasets per run, or supply the analysis script and seed."
            : "Raise seed_replay.maximum_hypotheses or time_budget_ms, or supply the analysis script and seed.",
        details: {
          hypotheses_counted: replay.hypotheses,
          seeds_tried: replay.seeds_tried,
          coverage_complete: false,
          stop_reason: replay.stop_reason,
        },
      }),
    );
  if (
    (declaredOrigin === "simulated" || declaredOrigin === "synthetic") &&
    (codeEvidence.some((c) => c.kind === "declared_simulation") ||
      manuscriptOrigin === "simulated")
  )
    consistentDeclared = true;
  // A declared simulation does not hide strong contradictory evidence.
  if (
    consistentDeclared &&
    records.some((r) => r.family !== "seed_replay" && r.contribution >= 70)
  )
    consistentDeclared = false;
  applyQValues(records);
  const totalValues = tables.reduce((sum, t) => sum + t.values_used, 0);
  const figurePoints = figures.reduce((sum, f) => sum + f.points.length, 0);
  const enoughEvidence =
    totalValues >= 30 ||
    figurePoints >= 12 ||
    manuscriptStats.length >= 3 ||
    records.some((r) => r.family === "arithmetic_feasibility" && r.contribution >= 50) ||
    Boolean(replay.best && replay.best.net_bits >= 20);
  const scoring = scoreEvidence(
    records,
    declaredOrigin,
    enoughEvidence,
    consistentDeclared,
  );
  let verdict = scoring.verdict;
  if (coverageIncomplete && verdict === "no_concern_detected")
    verdict = "insufficient_evidence";
  const label = labelForVerdict(verdict);
  const confoundersChecked = [
    "declared transformations",
    "column rules where supplied",
    "rounding intervals for reported statistics",
    "extraction uncertainty for figure points",
    "multiple testing within evidence families",
  ];
  const confoundersNotChecked: string[] = [];
  if (!tables.some((t) => t.config.transformations?.length))
    confoundersNotChecked.push(
      "unknown rounding, averaging, imputation and normalisation",
    );
  if (
    !tables.some((t) =>
      Object.values(t.config.column_rules ?? {}).some((r) => r.resolution),
    )
  )
    confoundersNotChecked.push("instrument resolution not supplied");
  if (figures.some((f) => !f.absolute_values))
    confoundersNotChecked.push("figure calibration missing for at least one figure");
  if (!cfg.code?.length) confoundersNotChecked.push("analysis code not supplied");
  if (!cfg.manuscripts?.length)
    confoundersNotChecked.push("manuscript statistics not supplied");
  const recommended = [
    "raw instrument files or unrounded tables",
    "analysis script with seed and generation calls where simulation was intended",
    "plotting data and axis calibration for figures",
    "replicate structure, batch information and missing-value handling",
  ];
  let extractedPointsPath: string | undefined;
  if (cfg.report?.include_extracted_points && figures.some((f) => f.points.length)) {
    const reportDir = path.dirname(reportPath);
    const candidate = (
      reportDir === "."
        ? "authenticity-extracted-points.csv"
        : `${reportDir}/authenticity-extracted-points.csv`
    )
      .split(path.sep)
      .join("/");
    const lines = [
      "figure_id,panel,series,kind,x,y,x_uncertainty,y_uncertainty,confidence",
    ];
    for (const figure of figures)
      for (const point of figure.points)
        lines.push(
          [
            figure.id,
            point.panel,
            point.series,
            point.kind,
            point.x,
            point.y,
            point.x_uncertainty,
            point.y_uncertainty,
            point.confidence,
          ]
            .map((v) => csvEscape(String(v)))
            .join(","),
        );
    const resolved = resolveSafeOutputPath(workspace, candidate);
    if (!resolved) {
      limitsHit.push("extracted points CSV path escapes the workspace");
    } else {
      try {
        const outputDirectory = path.dirname(resolved);
        fs.mkdirSync(outputDirectory, { recursive: true });
        const realRoot = fs.realpathSync(path.resolve(workspace));
        if (!isWithinPath(realRoot, fs.realpathSync(outputDirectory)))
          throw new Error("output directory escapes the workspace");
        const existingOutput = fs.lstatSync(resolved, { throwIfNoEntry: false });
        if (existingOutput?.isSymbolicLink() || (existingOutput?.nlink ?? 1) > 1)
          throw new Error("output file is a symlink or hard link");
        fs.writeFileSync(resolved, lines.join("\n") + "\n", "utf-8");
        extractedPointsPath = "authenticity-extracted-points.csv";
      } catch {
        limitsHit.push(
          "extracted points CSV could not be written safely next to the report",
        );
      }
    }
  }
  if (cfg.report?.include_example_values) {
    for (const record of records) {
      const table = tables.find((t) => t.id === record.dataset_id);
      const column = table?.columns.find((c) => c.name === record.column);
      if (column)
        record.example_values = column.numeric
          .filter((v) => v !== null)
          .slice(0, 3) as number[];
    }
  }
  const sortedRecords = [...records].sort((a, b) => b.contribution - a.contribution);
  const cappedRecords = sortedRecords.slice(0, 200);
  const findings: Finding[] = [];
  const verdictSeverity = severityForVerdict(verdict, scoring.score, mode);
  findings.push(
    createFinding(
      "authenticity",
      verdictSeverity,
      `Data authenticity: ${verdict}`,
      verdict === "no_concern_detected"
        ? "No concern detected in the checks that could run. This does not mean the data are genuine; provenance is not demonstrated by this check alone."
        : verdict === "consistent_with_declared_origin"
          ? "Evidence is consistent with the declared origin. This requires verification against the supplied code and declaration."
          : verdict === "insufficient_evidence"
            ? "Insufficient evidence for a data authenticity verdict. Supply more data, axis calibration, code or reported statistics."
            : "Pattern consistent with generated values or inconsistent with the declared origin. This requires verification; provenance is not demonstrated.",
      {
        label,
        evidence: {
          code: "authenticity.verdict",
          verdict,
          evidence_score: scoring.score,
          score_label: "evidence_index",
        },
        remediation: recommended.join("; "),
      },
    ),
  );
  for (const item of parseFindings)
    findings.push(
      createFinding(
        "authenticity",
        mode === "advisory" ? "info" : "warning",
        item.title,
        item.message,
        {
          path: item.path,
          evidence: { code: item.code },
        },
      ),
    );
  for (const record of sortedRecords.filter((r) => r.contribution >= 25).slice(0, 30)) {
    const severity =
      mode === "advisory"
        ? "info"
        : mode === "error" && scoring.score >= 90 && record.contribution >= 85
          ? "error"
          : record.contribution >= 40
            ? "warning"
            : "info";
    findings.push(
      createFinding(
        "authenticity",
        severity,
        record.test.replace(/_/g, " "),
        record.explanation,
        {
          path:
            tables.find((t) => t.id === record.dataset_id)?.path ??
            figures.find((f) => f.id === record.figure_id)?.path,
          evidence: {
            code: record.code,
            family: record.family,
            contribution: record.contribution,
            q_value: record.q_value,
          },
          remediation: record.explained_by,
        },
      ),
    );
  }
  const report: AuthenticityReport = {
    schema_version: "1.0",
    enabled: true,
    mode,
    declared_origin: declaredOrigin,
    verdict,
    evidence_score: scoring.score,
    score_label: "evidence_index",
    calibrated_probability: null,
    stability: scoring.stability,
    label,
    datasets: tables.map((t) => ({
      id: t.id,
      path: t.path,
      format: t.format,
      sheet: t.sheet,
      rows: t.row_count,
      columns: t.columns.length,
      file_columns: t.file_columns,
      selected_columns: t.columns.length,
      values_used: t.values_used,
      declared_origin: t.declared_origin,
      parse_warnings: t.warnings,
      sampled: t.sampled,
    })),
    figures: figures.map((f) => ({
      id: f.id,
      path: f.path,
      format: f.format,
      type: f.type,
      panels: f.panels,
      series: f.series,
      points_extracted: f.points.length,
      median_extraction_uncertainty: f.points.length
        ? median(f.points.map((p) => p.y_uncertainty))
        : null,
      calibration_source: f.calibration_source,
      absolute_values: f.absolute_values,
      declared_origin: f.declared_origin,
      parse_warnings: f.warnings,
      sha256: f.hash,
      perceptual_hash: f.perceptual_hash,
    })),
    seed_replay: {
      enabled: seedConfig.enabled !== false,
      generators_tried: replay.generators_tried,
      seeds_tried: replay.seeds_tried,
      hypotheses_counted: replay.hypotheses,
      best_match: replay.best,
      truncated: replay.truncated,
      coverage_complete: replay.coverage_complete,
      coverage_fraction: replay.coverage_fraction,
      series_searched: replay.series_searched,
      series_available: replay.series_available,
      stop_reason: replay.stop_reason,
      unsupported_combinations: replay.unsupported_combinations,
      searched_space: replay.searched_space,
    },
    evidence: cappedRecords,
    evidence_total: records.length,
    evidence_truncated: records.length > cappedRecords.length,
    findings: findings.map((f) => ({
      code: String(
        (f.evidence as { code?: string } | undefined)?.code ?? "authenticity.finding",
      ),
      title: f.title,
      severity: f.severity,
    })),
    confounders_checked: confoundersChecked,
    confounders_not_checked: confoundersNotChecked,
    recommended_next_evidence: recommended,
    limits_hit: [...new Set(limitsHit)],
    checks_skipped: skipped,
    extracted_points_path: extractedPointsPath,
    code_evidence: codeEvidence.slice(0, 200),
    manuscript_statistics: manuscriptStats.slice(0, 200) as unknown as Array<
      Record<string, unknown>
    >,
    image_forensics: cfg.forensics?.enabled
      ? {
          enabled: true,
          detectors_run: [
            ...new Set(figureForensics.flatMap((f) => f.signals.map((s) => s.detector))),
          ],
          figures_flagged: figureForensics.filter((f) =>
            f.signals.some((s) => s.verdict === "suspicious"),
          ).length,
          figures: figureForensics as unknown as Array<Record<string, unknown>>,
        }
      : undefined,
    note: "Evidence score is an evidence index from 0 to 100, not a probability. No concern detected means the checks that could run found nothing. It does not mean the data are genuine.",
  };
  return { report, findings };
}
export { SUPPORTED_FORMATS, UNSUPPORTED_FORMATS };
