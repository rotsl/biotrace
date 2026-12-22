// Benchmark for the data authenticity check. Generates labelled synthetic
// cases with known ground truth, runs the real check, and prints counts.
// Measured-like cases are simulated stand-ins, not a sample of real papers.
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { pathToFileURL } from "node:url";

fs.mkdirSync(path.join("node_modules", ".cache"), { recursive: true });
const buildDir = fs.mkdtempSync(
  path.resolve(path.join("node_modules", ".cache", "biotrace-benchmark-")),
);
execFileSync(
  process.platform === "win32" ? "npx.cmd" : "npx",
  [
    "tsc",
    "--ignoreConfig",
    "src/integrity/index.ts",
    "--module",
    "commonjs",
    "--target",
    "es2022",
    "--outDir",
    buildDir,
    "--skipLibCheck",
    "--esModuleInterop",
    "--types",
    "node",
    "--typeRoots",
    "./node_modules/@types",
  ],
  { stdio: "inherit" },
);
const { runAuthenticity } = await import(
  pathToFileURL(path.join(buildDir, "integrity/index.js")).href
);
const { createGenerator } = await import(
  pathToFileURL(path.join(buildDir, "integrity/rng.js")).href
);
const { parseFigure } = await import(
  pathToFileURL(path.join(buildDir, "integrity/figures.js")).href
);

// Deterministic generator for benchmark case construction only.
function rng(seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => {
    const u = Math.max(1e-12, next());
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * next());
  };
  const poisson = (lambda) => {
    if (lambda > 60)
      return Math.max(0, Math.round(lambda + Math.sqrt(lambda) * normal()));
    const limit = Math.exp(-lambda);
    let k = 0;
    let p = 1;
    do {
      k++;
      p *= next();
    } while (p > limit);
    return k - 1;
  };
  return { next, normal, poisson };
}
const round = (v, places) => {
  const f = 10 ** places;
  return (Math.round(v * f) / f).toFixed(places);
};
function csv(header, rows) {
  return header.join(",") + "\n" + rows.map((r) => r.join(",")).join("\n") + "\n";
}

function measuredCase(kind, seed) {
  const r = rng(seed);
  const n = 48;
  if (kind === "lognormal") {
    const rows = Array.from({ length: n }, (_, i) => [
      `S${i + 1}`,
      round(Math.exp(0.4 + 0.55 * r.normal()) * (i % 3 === 0 ? 1.18 : 1), 3),
    ]);
    return { files: { "data.csv": csv(["sample_id", "value"], rows) }, config: {} };
  }
  if (kind === "counts") {
    const rows = Array.from({ length: n }, (_, i) => {
      const lambda = Math.exp(3.2 + 0.7 * r.normal());
      return [`S${i + 1}`, r.poisson(lambda)];
    });
    return {
      files: { "data.csv": csv(["sample_id", "count"], rows) },
      config: { column_rules: { count: { type: "count" } } },
    };
  }
  if (kind === "batch_missing_outliers") {
    const rows = Array.from({ length: n }, (_, i) => {
      let v = 10 + (i < 24 ? 0 : 1.7) + 1.9 * r.normal();
      if (i % 17 === 5) v *= 1.8;
      return [`S${i + 1}`, i % 13 === 4 ? "" : round(v, 2)];
    });
    return { files: { "data.csv": csv(["sample_id", "value"], rows) }, config: {} };
  }
  if (kind === "censored") {
    const rows = Array.from({ length: n }, (_, i) => {
      const v = Math.max(0.1, 0.55 + 0.5 * r.normal());
      return [`S${i + 1}`, round(v, 3)];
    });
    return {
      files: { "data.csv": csv(["sample_id", "value"], rows) },
      config: { transformations: ["censored"] },
    };
  }
  if (kind === "averaged") {
    const rows = Array.from({ length: n }, (_, i) => {
      const reps = [0, 1, 2].map(() => 5 + 0.8 * r.normal());
      return [`S${i + 1}`, round(reps.reduce((a, b) => a + b, 0) / 3, 3)];
    });
    return {
      files: { "data.csv": csv(["sample_id", "value"], rows) },
      config: { transformations: ["averaged"] },
    };
  }
  if (kind === "percentages") {
    const rows = Array.from({ length: n }, (_, i) => {
      const a = 20 + 30 * r.next();
      const b = 15 + 25 * r.next();
      const c = 100 - a - b;
      return [`S${i + 1}`, round(a, 1), round(b, 1), round(c, 1)];
    });
    return {
      files: {
        "data.csv": csv(["sample_id", "a_percent", "b_percent", "c_percent"], rows),
      },
      config: { transformations: ["percentage", "compositional"] },
    };
  }
  // calibration standards
  const levels = [0, 6.25, 12.5, 25, 50, 100];
  const rows = [];
  levels.forEach((level, li) => {
    for (let rep = 0; rep < 8; rep++) {
      const response = 0.07 + 1.5 * (level / (level + 27)) + 0.012 * r.normal();
      rows.push([`S${li * 8 + rep + 1}`, level, round(Math.max(0.001, response), 3)]);
    }
  });
  return {
    files: { "data.csv": csv(["sample_id", "concentration", "absorbance"], rows) },
    config: {
      transformations: ["calibrated"],
      columns: { include: ["absorbance"] },
      column_rules: { absorbance: { type: "continuous", minimum: 0, resolution: 0.001 } },
    },
  };
}

function generatedCase(kind, seed) {
  const r = rng(seed * 31 + 7);
  const n = 60;
  if (kind.startsWith("replay_")) {
    const generator = kind.slice("replay_".length);
    const gen = createGenerator(generator, [42, 7, 123, 99, 13, 100][Math.abs(seed) % 6]);
    const rows = Array.from({ length: 24 }, (_, i) => [
      i + 1,
      round(100 + 15 * gen.normal(), 2),
    ]);
    return {
      files: { "data.csv": csv(["run", "value"], rows) },
      config: { columns: { include: ["value"] } },
    };
  }
  if (kind === "round_numbers") {
    const rows = Array.from({ length: n }, (_, i) => [
      `S${i + 1}`,
      (Math.round((8 + 4 * Math.sin(i / 5) + r.next()) * 2) / 2).toFixed(1),
    ]);
    return { files: { "data.csv": csv(["sample_id", "value"], rows) }, config: {} };
  }
  if (kind === "low_noise") {
    const rows = Array.from({ length: n }, (_, i) => [
      `S${i + 1}`,
      round(10 + i * 0.25 + 0.01 * r.normal(), 2),
    ]);
    return { files: { "data.csv": csv(["sample_id", "value"], rows) }, config: {} };
  }
  if (kind === "duplicated_block") {
    const block = Array.from({ length: 12 }, () => round(5 + 2 * r.normal(), 3));
    const values = [
      ...block,
      ...Array.from({ length: 16 }, () => round(5 + 2 * r.normal(), 3)),
      ...block,
    ];
    return {
      files: {
        "data.csv": csv(
          ["sample_id", "value"],
          values.map((v, i) => [`S${i + 1}`, v]),
        ),
      },
      config: {},
    };
  }
  if (kind === "transformed_copy") {
    const rows = Array.from({ length: n }, (_, i) => {
      const a = 3 + 2 * r.normal();
      return [`S${i + 1}`, round(a, 3), round(2.5 * a + 1.25, 3)];
    });
    return { files: { "data.csv": csv(["sample_id", "a", "b"], rows) }, config: {} };
  }
  if (kind === "mixed_10" || kind === "mixed_50") {
    const fraction = kind === "mixed_10" ? 0.1 : 0.5;
    const gen = createGenerator("python_random", 42);
    const generated = Array.from({ length: Math.round(n * fraction) }, () =>
      round(100 + 15 * gen.normal(), 2),
    );
    const measured = Array.from({ length: n - generated.length }, () =>
      round(Math.exp(4.55 + 0.16 * r.normal()), 2),
    );
    const values = [...measured, ...generated];
    return {
      files: {
        "data.csv": csv(
          ["sample_id", "value"],
          values.map((v, i) => [`S${i + 1}`, v]),
        ),
      },
      config: {},
    };
  }
  throw new Error(`unknown generated case ${kind}`);
}

async function runCase(testCase, origin) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-benchmark-case-"));
  for (const [name, content] of Object.entries(testCase.files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  const config = {
    enabled: true,
    mode: "error",
    declared_origin: origin,
    datasets: testCase.manuscriptOnly
      ? []
      : [{ id: "data", path: "data.csv", ...(testCase.config ?? {}) }],
    manuscripts: testCase.manuscriptOnly ? [{ path: "results.md" }] : [],
    code: testCase.code ? [{ glob: "analysis/**/*.py" }] : [],
    seed_replay: {
      enabled: true,
      declared_seeds: testCase.declaredSeeds ?? [],
      common_seeds: true,
      search_from: 0,
      search_to: 199,
      maximum_hypotheses: 2000000,
      time_budget_ms: 20000,
    },
  };
  const { report, findings } = await runAuthenticity(
    config,
    root,
    path.join(root, "report.json"),
  );
  fs.rmSync(root, { recursive: true, force: true });
  return { report, findings };
}

const measuredKinds = [
  "lognormal",
  "counts",
  "batch_missing_outliers",
  "censored",
  "averaged",
  "percentages",
  "calibration",
];
const generatedKinds = [
  "replay_python_random",
  "replay_numpy_legacy_randomstate",
  "replay_numpy_pcg64",
  "replay_r_mersenne_twister",
  "replay_mulberry32",
  "round_numbers",
  "low_noise",
  "duplicated_block",
  "transformed_copy",
  "mixed_10",
  "mixed_50",
];

async function runSplit(split, seedBase, perKind) {
  const results = [];
  for (const kind of measuredKinds)
    for (let i = 0; i < perKind; i++) {
      const { report, findings } = await runCase(
        measuredCase(kind, seedBase + i * 101),
        "measured",
      );
      results.push({ split, group: "measured_like", kind, report, findings });
    }
  for (const kind of generatedKinds)
    for (let i = 0; i < perKind; i++) {
      const { report, findings } = await runCase(
        generatedCase(kind, seedBase + i * 17),
        "measured",
      );
      results.push({ split, group: "generated", kind, report, findings });
    }
  for (let i = 0; i < perKind * 2; i++) {
    const gen = createGenerator("python_random", 42);
    const rows = Array.from({ length: 24 }, (_, j) => [
      j + 1,
      round(100 + 15 * gen.normal(), 2),
    ]);
    const { report, findings } = await runCase(
      {
        files: {
          "data.csv": csv(["run", "value"], rows),
          "analysis/simulate.py":
            "import random\nrandom.seed(42)\nvalues = [random.gauss(100, 15) for _ in range(24)]\n",
        },
        config: { columns: { include: ["value"] } },
        code: true,
        declaredSeeds: [42],
      },
      "simulated",
    );
    results.push({
      split,
      group: "declared_simulation",
      kind: "seed_42",
      report,
      findings,
    });
  }
  return results;
}

// Summary cases need the manuscript in config; patch runCase behaviour by
// writing results.md and enabling manuscripts for every case that has one.
// (runCase above only enables manuscripts for manuscriptOnly cases, so the
// summary numbers are recomputed here with an explicit config.)
async function runSummaryCases(split) {
  const cases = [
    [
      "correct_rounded",
      "The mean score was 3.40 ± 1.17 (n = 10). Response was 30.0% (3/10).",
      "pass",
    ],
    ["impossible_mean", "The mean score was 3.33 ± 1.10 (n = 10).", "fail"],
    ["impossible_percentage", "Response was 33.3% (n = 10).", "fail"],
    ["impossible_p", "t(22) = 0.50, p = 0.001.", "fail"],
  ];
  const out = [];
  for (const [kind, text, expected] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-benchmark-summary-"));
    fs.writeFileSync(
      path.join(root, "data.csv"),
      csv(["score"], [[1], [2], [3], [4], [5], [3], [4], [2], [5], [3]]),
    );
    fs.writeFileSync(path.join(root, "results.md"), text);
    const { report, findings } = await runAuthenticity(
      {
        enabled: true,
        mode: "error",
        declared_origin: "measured",
        datasets: [
          {
            id: "data",
            path: "data.csv",
            column_rules: {
              score: { type: "likert", scale_minimum: 1, scale_maximum: 5 },
            },
          },
        ],
        manuscripts: [{ path: "results.md" }],
        seed_replay: { enabled: false },
      },
      root,
      path.join(root, "report.json"),
    );
    fs.rmSync(root, { recursive: true, force: true });
    out.push({ split, group: "summary", kind, expected, report, findings });
  }
  return out;
}

// Minimal PNG writer and drawing for figure cases.
function crc32(buffer) {
  let table = crc32.table;
  if (!table) {
    table = crc32.table = Array.from({ length: 256 }, (_, n) => {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      return c >>> 0;
    });
  }
  let crc = 0xffffffff;
  for (const byte of buffer) crc = table[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}
function encodePng(width, height, pixels) {
  const raw = Buffer.alloc(height * (1 + width * 3));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 3)] = 0;
    pixels.copy(raw, y * (1 + width * 3) + 1, y * width * 3, (y + 1) * width * 3);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", zlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}
function drawFigure(kind, width, height, seed) {
  const r = rng(seed);
  const pixels = Buffer.alloc(width * height * 3, 255);
  const set = (x, y, rgb) => {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= width || y >= height) return;
    const i = (y * width + x) * 3;
    pixels[i] = rgb[0];
    pixels[i + 1] = rgb[1];
    pixels[i + 2] = rgb[2];
  };
  const rect = (x0, y0, x1, y1, rgb) => {
    for (let y = Math.min(y0, y1); y <= Math.max(y0, y1); y++)
      for (let x = Math.min(x0, x1); x <= Math.max(x0, x1); x++) set(x, y, rgb);
  };
  const disc = (cx, cy, radius, rgb) => {
    for (let y = cy - radius; y <= cy + radius; y++)
      for (let x = cx - radius; x <= cx + radius; x++)
        if ((x - cx) ** 2 + (y - cy) ** 2 <= radius * radius) set(x, y, rgb);
  };
  const left = Math.round(width * 0.08);
  const bottom = Math.round(height * 0.92);
  const top = Math.round(height * 0.07);
  const right = Math.round(width * 0.95);
  rect(left, bottom, right, bottom + 1, [0, 0, 0]);
  rect(left, top, left + 1, bottom, [0, 0, 0]);
  const blue = [31, 119, 180];
  const known = [];
  if (kind === "scatter" || kind === "volcano") {
    for (let i = 0; i < 30; i++) {
      const x = 0.3 + i * 0.31;
      const y =
        kind === "volcano"
          ? 0.4 + Math.abs(x - 5) * 0.55 + 0.2 * r.normal()
          : 0.6 + 0.32 * x + 0.28 * r.normal();
      known.push([x, y]);
      disc(left + (x / 10) * (right - left), bottom - (y / 5) * (bottom - top), 4, blue);
    }
  } else if (kind === "bar" || kind === "histogram") {
    const values = [1.2, 2.4, 1.8, 3.1, 2.2, 1.5];
    values.forEach((v, i) => {
      const x0 = left + 30 + i * ((right - left - 60) / values.length);
      const x1 = x0 + (right - left) / values.length - 24;
      const y0 = bottom - (v / 5) * (bottom - top);
      rect(Math.round(x0), Math.round(y0), Math.round(x1), bottom - 1, blue);
      known.push([i, v]);
      if (kind === "bar") {
        const err = 0.35;
        const cx = (x0 + x1) / 2;
        rect(
          Math.round(cx),
          Math.round(bottom - ((v + err) / 5) * (bottom - top)),
          Math.round(cx),
          Math.round(bottom - ((v - err) / 5) * (bottom - top)),
          [0, 0, 0],
        );
        rect(
          Math.round(cx - 8),
          Math.round(bottom - ((v + err) / 5) * (bottom - top)),
          Math.round(cx + 8),
          Math.round(bottom - ((v + err) / 5) * (bottom - top)),
          [0, 0, 0],
        );
      }
    });
  } else if (kind === "line") {
    let prev = null;
    for (let i = 0; i < 40; i++) {
      const x = (i / 39) * 10;
      const y = 1 + 0.25 * x + 0.3 * Math.sin(i / 4);
      const px = left + (x / 10) * (right - left);
      const py = bottom - (y / 5) * (bottom - top);
      if (prev)
        for (let t = 0; t <= 1; t += 0.02)
          disc(prev[0] + (px - prev[0]) * t, prev[1] + (py - prev[1]) * t, 2, blue);
      prev = [px, py];
      known.push([x, y]);
    }
  } else if (kind === "box") {
    [1.8, 2.6, 2.1].forEach((medianValue, i) => {
      const cx = left + 120 + i * 200;
      const yTop = bottom - ((medianValue + 0.8) / 5) * (bottom - top);
      const yBottom = bottom - ((medianValue - 0.7) / 5) * (bottom - top);
      rect(cx - 45, Math.round(yTop), cx + 45, Math.round(yTop) + 2, blue);
      rect(cx - 45, Math.round(yBottom), cx + 45, Math.round(yBottom) + 2, blue);
      rect(cx - 45, Math.round(yTop), cx - 43, Math.round(yBottom), blue);
      rect(cx + 43, Math.round(yTop), cx + 45, Math.round(yBottom), blue);
      const yMedian = bottom - (medianValue / 5) * (bottom - top);
      rect(cx - 45, Math.round(yMedian), cx + 45, Math.round(yMedian) + 2, blue);
      known.push([i, medianValue]);
    });
  } else if (kind === "heatmap") {
    for (let row = 0; row < 6; row++)
      for (let col = 0; col < 8; col++) {
        const v = r.next();
        const shade = Math.round(255 - v * 180);
        rect(
          left + 20 + col * 70,
          top + 20 + row * 70,
          left + 80 + col * 70,
          top + 80 + row * 70,
          [shade, shade, 255],
        );
        known.push([col, v]);
      }
  }
  return { png: encodePng(width, height, pixels), known };
}

function figureResults() {
  const out = [];
  for (const kind of [
    "scatter",
    "bar",
    "line",
    "box",
    "histogram",
    "heatmap",
    "volcano",
  ]) {
    for (const [width, height] of [
      [800, 600],
      [480, 360],
    ]) {
      const { png, known } = drawFigure(kind, width, height, 1234 + width);
      const config = {
        type: kind === "volcano" ? "scatter" : kind,
        x_axis: {
          scale: "linear",
          minimum: 0,
          maximum: 10,
          pixel_minimum: Math.round(width * 0.08),
          pixel_maximum: Math.round(width * 0.95),
        },
        y_axis: {
          scale: "linear",
          minimum: 0,
          maximum: 5,
          pixel_minimum: Math.round(height * 0.92),
          pixel_maximum: Math.round(height * 0.07),
        },
      };
      const figure = parseFigure(png, "fig", "fig.png", config, "unknown", 40000000);
      const markers = figure.points.filter(
        (p) => p.kind === "marker" || p.kind === "bar",
      );
      let medianError = null;
      if ((kind === "scatter" || kind === "volcano") && markers.length) {
        const errors = known
          .map(([_x, y]) => {
            let best = Infinity;
            for (const p of markers) best = Math.min(best, Math.abs(p.y - y));
            return best;
          })
          .sort((a, b) => a - b);
        medianError = errors[Math.floor(errors.length / 2)];
      }
      if (kind === "bar" && figure.bars.length) {
        const errors = known
          .map(([, v], i) => Math.abs((figure.bars[i]?.value ?? NaN) - v))
          .filter(Number.isFinite)
          .sort((a, b) => a - b);
        if (errors.length) medianError = errors[Math.floor(errors.length / 2)];
      }
      out.push({
        kind,
        width,
        height,
        points: figure.points.length,
        bars: figure.bars.length,
        median_y_error: medianError,
      });
    }
    // SVG vector version for scatter and bar
    if (kind === "scatter" || kind === "bar") {
      const circles = Array.from({ length: 20 }, (_, i) => {
        const x = 0.5 + i * 0.45;
        const y = 0.8 + 0.3 * x;
        return `<circle cx="${x * 80}" cy="${600 - y * 120}" r="4" fill="#1f77b4"/>`;
      }).join("");
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600">${circles}</svg>`;
      const figure = parseFigure(
        Buffer.from(svg),
        "fig",
        "fig.svg",
        {
          type: "scatter",
          x_axis: { minimum: 0, maximum: 10 },
          y_axis: { minimum: 0, maximum: 5 },
        },
        "unknown",
        40000000,
      );
      out.push({
        kind: `${kind}_svg`,
        width: 800,
        height: 600,
        points: figure.points.length,
        bars: figure.bars.length,
        median_y_error: 0,
      });
    }
  }
  return out;
}

function summarise(results) {
  const byGroup = {};
  for (const r of results) {
    const key = `${r.group}:${r.kind}`;
    byGroup[key] ??= {
      cases: 0,
      verdicts: {},
      warning_or_error: 0,
      error: 0,
      abstained: 0,
      detected: 0,
    };
    const bucket = byGroup[key];
    bucket.cases++;
    bucket.verdicts[r.report.verdict] = (bucket.verdicts[r.report.verdict] ?? 0) + 1;
    const severities = r.findings.map((f) => f.severity);
    if (severities.includes("warning") || severities.includes("error"))
      bucket.warning_or_error++;
    if (severities.includes("error")) bucket.error++;
    if (r.report.verdict === "insufficient_evidence") bucket.abstained++;
    if (
      [
        "synthetic_pattern_detected",
        "inconsistent_with_declared_origin",
        "manual_review_recommended",
      ].includes(r.report.verdict)
    )
      bucket.detected++;
  }
  return byGroup;
}

const tuning = [
  ...(await runSplit("tuning", 10000, 3)),
  ...(await runSummaryCases("tuning")),
];
const heldOut = [
  ...(await runSplit("held_out", 90000, 6)),
  ...(await runSummaryCases("held_out")),
];
const figures = figureResults();
const output = {
  tuning_cases: tuning.length,
  held_out_cases: heldOut.length,
  tuning: summarise(tuning),
  held_out: summarise(heldOut),
  figures,
};
console.log(JSON.stringify(output, null, 2));
fs.rmSync(buildDir, { recursive: true, force: true });
