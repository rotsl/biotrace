import * as fs from "node:fs";
import * as path from "node:path";
import * as yaml from "js-yaml";
import { hammingHex } from "./integrity/figures";
import { sha256String } from "./utils/hashes";

export interface BatchItem {
  id: string;
  config: string;
  "report-path": string;
  "article-xml"?: string;
  "article-figure-id"?: string;
  "figure-context"?: Record<string, Record<string, string>>;
}
export interface BatchManifest {
  version: 1;
  items: BatchItem[];
}

export function recordBatchElapsedSeconds(
  report: {
    generated_at: string;
    attestation?: { report_content_sha256: string };
    batch_seconds?: number;
  },
  elapsedSeconds: number,
): number {
  const seconds = Math.round(elapsedSeconds * 1000) / 1000;
  report.batch_seconds = seconds;
  if (report.attestation) {
    const content = Object.fromEntries(
      Object.entries(report).filter(
        ([key]) => key !== "generated_at" && key !== "attestation",
      ),
    );
    report.attestation.report_content_sha256 = sha256String(JSON.stringify(content));
  }
  return seconds;
}

export function batchElapsedSeconds(
  report: { batch_seconds?: number },
  fallback = 0,
): number {
  return report.batch_seconds ?? fallback;
}

export function loadBatchManifest(filePath: string, workspace: string): BatchManifest {
  const raw = fs.readFileSync(path.resolve(workspace, filePath), "utf-8");
  const parsed = (
    filePath.endsWith(".json") ? JSON.parse(raw) : yaml.load(raw)
  ) as BatchManifest;
  if (
    !parsed ||
    parsed.version !== 1 ||
    !Array.isArray(parsed.items) ||
    !parsed.items.length
  )
    throw new Error("Batch manifest must have version: 1 and a non-empty items list.");
  const ids = new Set<string>();
  const dirs = new Set<string>();
  for (const item of parsed.items) {
    if (!item.id || !item.config || !item["report-path"])
      throw new Error("Every batch item needs id, config and report-path.");
    if (ids.has(item.id)) throw new Error(`Duplicate batch item id: ${item.id}`);
    ids.add(item.id);
    const dir = path.dirname(item["report-path"]);
    if (dirs.has(dir))
      throw new Error(`Batch items must not share a report directory: ${dir}`);
    dirs.add(dir);
  }
  return parsed;
}

export function shardItems(
  items: BatchItem[],
  shardIndex: number,
  shardCount: number,
): BatchItem[] {
  if (shardCount <= 1) return items;
  return items.filter((_, i) => i % shardCount === shardIndex);
}

export interface BatchItemResult {
  id: string;
  status: string;
  verdict: string;
  evidence_score: number;
  findings: number;
  figures_flagged: number;
  seconds: number;
  report_path: string;
}

export function summariseReports(
  results: BatchItemResult[],
  reports: Array<Record<string, any>>,
  referenceHashes: string[] = [],
): Record<string, unknown> {
  const duplicates: Array<Record<string, unknown>> = [];
  const figures: Array<{ item: string; figure: string; sha256: string; phash: string }> =
    [];
  reports.forEach((report, i) => {
    for (const fig of report.authenticity?.figures ?? [])
      if (fig.sha256)
        figures.push({
          item: results[i]?.id ?? String(i),
          figure: fig.id,
          sha256: fig.sha256,
          phash: fig.perceptual_hash ?? "",
        });
  });
  for (let i = 0; i < figures.length; i++)
    for (let j = i + 1; j < figures.length; j++) {
      const a = figures[i]!;
      const b = figures[j]!;
      if (a.item === b.item) continue;
      if (a.sha256 === b.sha256)
        duplicates.push({
          kind: "identical",
          items: [a.item, b.item],
          figures: [a.figure, b.figure],
          sha256: a.sha256,
        });
      else if (a.phash && b.phash && a.phash.length === b.phash.length) {
        const distance = hammingHex(a.phash, b.phash);
        if (distance <= 4)
          duplicates.push({
            kind: "near_duplicate",
            items: [a.item, b.item],
            figures: [a.figure, b.figure],
            hamming_distance: distance,
          });
      }
    }
  for (const fig of figures)
    if (referenceHashes.some((h) => h.replace(/^sha256:/, "") === fig.sha256))
      duplicates.push({
        kind: "reference_match",
        items: [fig.item],
        figures: [fig.figure],
        sha256: fig.sha256,
      });
  const usageSeconds = results.reduce((sum, r) => sum + r.seconds, 0);
  return {
    version: 1,
    total: results.length,
    passed: results.filter((r) => r.status === "passed").length,
    failed: results.filter((r) => r.status !== "passed").length,
    failed_items: results.filter((r) => r.status !== "passed").map((r) => r.id),
    usage_seconds: Math.round(usageSeconds * 1000) / 1000,
    usage_billable_minutes: Math.ceil(usageSeconds / 60),
    items: results,
    cross_paper_duplicates: duplicates,
  };
}

export function batchSummaryMarkdown(
  summary: Record<string, any>,
  maxRows = 200,
): string {
  const rows = (summary.items as BatchItemResult[]).slice(0, maxRows);
  const lines = [
    `## BioTrace batch: ${summary.passed}/${summary.total} passed, ${summary.usage_seconds}s total`,
    "",
    "| Item | Status | Verdict | Score | Findings | Flagged figures | Seconds |",
    "|---|---|---|---:|---:|---:|---:|",
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.status} | ${r.verdict} | ${r.evidence_score} | ${r.findings} | ${r.figures_flagged} | ${r.seconds} |`,
    ),
  ];
  if (summary.total > maxRows)
    lines.push("", `Showing ${maxRows} of ${summary.total} items.`);
  const dups = summary.cross_paper_duplicates as unknown[];
  if (dups.length)
    lines.push(
      "",
      `Cross-paper duplicate figures: ${dups.length}. See the batch summary JSON.`,
    );
  return lines.join("\n");
}
