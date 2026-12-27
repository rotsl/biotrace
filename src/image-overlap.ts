import { spawnSync } from "node:child_process";
import * as path from "node:path";
import type { BatchItemResult, BatchManifest } from "./batch";

export function compareBatchImageOverlap(
  python: string,
  workspace: string,
  manifest: BatchManifest,
  results: BatchItemResult[],
  reports: Array<{
    authenticity?: {
      enabled?: boolean;
      figures?: Array<{ id: string; path: string; sha256?: string }>;
    };
  }>,
): unknown[] {
  const items = results.map((result, index) => {
    const item = manifest.items.find((entry) => entry.id === result.id);
    if (!item) throw new Error(`Missing manifest item for ${result.id}.`);
    const report = reports[index];
    if (!report?.authenticity?.enabled)
      throw new Error(`Image overlap requires authenticity enabled for ${result.id}.`);
    if (
      !Array.isArray(report.authenticity.figures) ||
      !report.authenticity.figures.length
    )
      throw new Error(`No figures available for image overlap in ${result.id}.`);
    return {
      id: item.id,
      figures: report.authenticity.figures.map(
        (figure: { id: string; path: string; sha256?: string }) => ({
          id: figure.id,
          path: figure.path,
          sha256: figure.sha256,
          article_xml: item["article-xml"],
          article_figure_id: item["article-figure-id"],
          context: item["figure-context"]?.[figure.id],
        }),
      ),
    };
  });
  const script = path.resolve(__dirname, "../scripts/image-overlap.py");
  const child = spawnSync(python, [script], {
    input: JSON.stringify({ workspace, items }),
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    timeout: 1_800_000,
  });
  if (child.error) throw new Error(`Image overlap could not run: ${child.error.message}`);
  if (child.status !== 0)
    throw new Error(
      `Image overlap failed: ${child.stderr.trim() || `exit ${child.status}`}`,
    );
  const result: unknown = JSON.parse(child.stdout);
  if (!Array.isArray(result))
    throw new Error("Image overlap returned an invalid result.");
  return result;
}
