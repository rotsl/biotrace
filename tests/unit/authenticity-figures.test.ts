import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as path from "node:path";
import * as zlib from "node:zlib";
import {
  compareFigureToDataset,
  figureFormat,
  hammingHex,
  parseFigure,
} from "../../src/integrity/figures";
import { buildTable, parseDatasetBuffer } from "../../src/integrity/ingest";

const fixtures = path.resolve(__dirname, "../../fixtures/authenticity");
const axes = {
  type: "scatter",
  x_axis: { scale: "linear" as const, minimum: 0, maximum: 10 },
  y_axis: { scale: "linear" as const, minimum: 0, maximum: 5 },
};
function read(name: string): Buffer {
  return fs.readFileSync(path.join(fixtures, name));
}

describe("figure ingestion", () => {
  it("detects figure formats", () => {
    expect(figureFormat("a.png")).toBe("png");
    expect(figureFormat("a.JPG")).toBe("jpeg");
    expect(figureFormat("a.webp")).toBe("webp");
    expect(figureFormat("a.tiff")).toBe("tiff");
    expect(figureFormat("a.svg")).toBe("svg");
    expect(figureFormat("a.pdf")).toBe("pdf");
  });
  it("extracts scatter markers from PNG with calibration", () => {
    const figure = parseFigure(
      read("synthetic-scatter.png"),
      "fig",
      "fig.png",
      axes,
      "measured",
      40000000,
    );
    expect(figure.points.length).toBeGreaterThanOrEqual(20);
    expect(figure.absolute_values).toBe(true);
    expect(figure.points[0]!.x_uncertainty).toBeGreaterThan(0);
    expect(figure.points[0]!.method).toBeTruthy();
  });
  it("extracts markers from JPEG and TIFF", () => {
    for (const name of ["synthetic-scatter.jpg", "synthetic-scatter.tiff"]) {
      const figure = parseFigure(read(name), "fig", name, axes, "measured", 40000000);
      expect(figure.points.length).toBeGreaterThanOrEqual(15);
    }
  });
  it("abstains on WebP pixel decoding with export advice", () => {
    const figure = parseFigure(
      read("synthetic-scatter.webp"),
      "fig",
      "fig.webp",
      axes,
      "measured",
      40000000,
    );
    expect(figure.points).toHaveLength(0);
    expect(figure.warnings.join(" ")).toContain("Export PNG");
  });
  it("reads SVG vector markers and tick calibration", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">
      <text x="0" y="590">0</text><text x="800" y="590">10</text>
      <text x="8" y="600">0</text><text x="8" y="0">5</text>
      <circle cx="80" cy="480" r="4" fill="#1f77b4"/>
      <circle cx="160" cy="360" r="4" fill="#1f77b4"/>
      <circle cx="240" cy="240" r="4" fill="#d62728"/>
    </svg>`;
    const figure = parseFigure(
      Buffer.from(svg),
      "fig",
      "fig.svg",
      { type: "scatter" },
      "measured",
      40000000,
    );
    expect(figure.points).toHaveLength(3);
    expect(figure.absolute_values).toBe(true);
    expect(figure.points[0]!.x).toBeCloseTo(1, 5);
    expect(figure.points[0]!.y).toBeCloseTo(1, 5);
  });
  it("rejects SVG script and external references", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`;
    expect(() =>
      parseFigure(Buffer.from(svg), "fig", "fig.svg", {}, "unknown", 40000000),
    ).toThrow();
  });
  it("uses relative coordinates when calibration is missing", () => {
    const figure = parseFigure(
      read("synthetic-scatter.png"),
      "fig",
      "fig.png",
      { type: "scatter" },
      "unknown",
      40000000,
    );
    expect(figure.absolute_values).toBe(false);
    expect(figure.warnings.join(" ")).toMatch(/relative|calibration/i);
    for (const point of figure.points) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(1.01);
    }
  });
  it("reads PDF vector rectangles and producer metadata", () => {
    const stream = zlib.deflateSync(
      Buffer.from("0 0 1 rg 100 100 20 200 re f 200 100 20 300 re f"),
    );
    const pdf = Buffer.concat([
      Buffer.from(
        "%PDF-1.4\n1 0 obj<</Producer (synthetic fixture)>>endobj\n2 0 obj<</Length " +
          stream.length +
          "/Filter/FlateDecode>>stream\n",
      ),
      stream,
      Buffer.from("\nendstream endobj\ntrailer<</Root 1 0 R>>\n%%EOF"),
    ]);
    const figure = parseFigure(
      pdf,
      "fig",
      "fig.pdf",
      { type: "bar", ...axes },
      "unknown",
      40000000,
    );
    expect(figure.format).toBe("pdf");
    expect(figure.metadata["producer"] ?? "").toContain("synthetic");
  });
  it("enforces the figure pixel limit", () => {
    expect(() =>
      parseFigure(read("synthetic-scatter.png"), "fig", "fig.png", axes, "measured", 100),
    ).toThrow();
  });
  it("compares figure points with dataset rows within uncertainty", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">
      <circle cx="80" cy="480" r="4" fill="#1f77b4"/>
      <circle cx="160" cy="360" r="4" fill="#1f77b4"/>
      <circle cx="240" cy="240" r="4" fill="#1f77b4"/>
    </svg>`;
    const config = {
      type: "scatter",
      compare_to: { dataset: "data", x_column: "x", y_column: "y" },
      x_axis: { scale: "linear" as const, minimum: 0, maximum: 10 },
      y_axis: { scale: "linear" as const, minimum: 0, maximum: 5 },
    };
    const figure = parseFigure(
      Buffer.from(svg),
      "fig",
      "fig.svg",
      config,
      "measured",
      40000000,
    );
    const parsed = parseDatasetBuffer(
      Buffer.from("x,y\n1,1\n2,2\n3,3\n4,4\n"),
      "csv",
      {},
    );
    const table = buildTable(
      "data",
      "data.csv",
      "csv",
      parsed,
      {},
      "measured",
      {
        maximum_rows: 100,
        maximum_columns: 10,
      },
      "hash",
    );
    const result = compareFigureToDataset(figure, table);
    expect(result.matched).toBe(3);
    expect(result.missing_dataset).toBe(1);
    expect(result.figure_n).toBe(3);
    expect(result.dataset_n).toBe(4);
  });
  it("computes perceptual hash distance", () => {
    expect(hammingHex("00ff", "00ff")).toBe(0);
    expect(hammingHex("00ff", "ff00")).toBe(16);
    expect(hammingHex("", "ff")).toBe(64);
  });
});
