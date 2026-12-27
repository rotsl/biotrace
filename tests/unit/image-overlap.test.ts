import { beforeEach, describe, expect, it, vi } from "vitest";
import { compareBatchImageOverlap } from "../../src/image-overlap";
import type { BatchItemResult, BatchManifest } from "../../src/batch";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawnSync: spawn }));

const manifest: BatchManifest = {
  version: 1,
  items: [
    {
      id: "paper",
      config: "config.yml",
      "report-path": "report.json",
      "article-xml": "article.xml",
      "article-figure-id": "fig2",
      "figure-context": { image: { cell_line: "SW480" } },
    },
  ],
};
const results: BatchItemResult[] = [
  {
    id: "paper",
    status: "passed",
    verdict: "no_concern_detected",
    evidence_score: 0,
    findings: 0,
    figures_flagged: 0,
    seconds: 1,
    report_path: "report.json",
  },
];
const reports = [
  {
    authenticity: {
      enabled: true,
      figures: [{ id: "image", path: "fig.png", sha256: "abc" }],
    },
  },
];

beforeEach(() => {
  spawn.mockReset();
});

describe("batch image overlap bridge", () => {
  it("passes figure metadata to the helper and returns its matches", () => {
    spawn.mockReturnValue({
      status: 0,
      stdout: '[{"kind":"image_overlap"}]',
      stderr: "",
    });
    expect(
      compareBatchImageOverlap("python3", "/workspace", manifest, results, reports),
    ).toEqual([{ kind: "image_overlap" }]);
    expect(spawn).toHaveBeenCalledOnce();
    const [python, script, options] = spawn.mock.calls[0]!;
    expect(python).toBe("python3");
    expect(script[0]).toMatch(/scripts[/\\]image-overlap\.py$/);
    expect(JSON.parse(options.input)).toEqual({
      workspace: "/workspace",
      items: [
        {
          id: "paper",
          figures: [
            {
              id: "image",
              path: "fig.png",
              sha256: "abc",
              article_xml: "article.xml",
              article_figure_id: "fig2",
              context: { cell_line: "SW480" },
            },
          ],
        },
      ],
    });
  });

  it("rejects missing items, disabled authenticity, and missing figures", () => {
    expect(() =>
      compareBatchImageOverlap(
        "python3",
        ".",
        { version: 1, items: [] },
        results,
        reports,
      ),
    ).toThrow("Missing manifest item for paper.");
    expect(() =>
      compareBatchImageOverlap("python3", ".", manifest, results, [{}]),
    ).toThrow("Image overlap requires authenticity enabled for paper.");
    expect(() =>
      compareBatchImageOverlap("python3", ".", manifest, results, [
        { authenticity: { enabled: true, figures: [] } },
      ]),
    ).toThrow("No figures available for image overlap in paper.");
    expect(spawn).not.toHaveBeenCalled();
  });

  it("surfaces subprocess failures and invalid output", () => {
    spawn.mockReturnValueOnce({ error: new Error("not found") });
    expect(() =>
      compareBatchImageOverlap("python3", ".", manifest, results, reports),
    ).toThrow("Image overlap could not run: not found");
    spawn.mockReturnValueOnce({ status: 1, stderr: "bad image", stdout: "" });
    expect(() =>
      compareBatchImageOverlap("python3", ".", manifest, results, reports),
    ).toThrow("Image overlap failed: bad image");
    spawn.mockReturnValueOnce({ status: 2, stderr: "", stdout: "" });
    expect(() =>
      compareBatchImageOverlap("python3", ".", manifest, results, reports),
    ).toThrow("Image overlap failed: exit 2");
    spawn.mockReturnValueOnce({ status: 0, stderr: "", stdout: "{}" });
    expect(() =>
      compareBatchImageOverlap("python3", ".", manifest, results, reports),
    ).toThrow("Image overlap returned an invalid result.");
  });
});
