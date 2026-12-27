import { decodeJpeg, decodePng, decodeTiff, figureFormat } from "./figures";

export interface ForensicSignal {
  detector: string;
  verdict: "suspicious" | "neutral" | "supports_declared" | "skipped";
  confidence: number;
  explanation: string;
  metrics: Record<string, number | string | boolean>;
}
export interface FigureForensics {
  figure_id: string;
  path: string;
  sha256: string;
  signals: ForensicSignal[];
  ai_generated_suspected: boolean;
}
export interface ForensicsConfig {
  enabled?: boolean;
  mode?: "advisory" | "warning" | "error";
  detectors?: string[];
  maximum_ms_per_figure?: number;
  maximum_forensics_ms_per_run?: number;
  reference_hashes?: string[];
  ai?: { model_path?: string | null; minimum_confidence?: number };
}
export const FORENSIC_DETECTORS = [
  "metadata",
  "quantisation",
  "colour",
  "geometry",
  "noise",
  "resampling",
  "copymove",
  "spectral",
  "ela",
  "ai",
];

const AI_STRINGS = [
  "stable diffusion",
  "comfyui",
  "midjourney",
  "dall-e",
  "dall·e",
  "automatic1111",
  "invokeai",
  "firefly",
  "imagen",
  "flux.1",
];
const EDITOR_STRINGS = ["photoshop", "gimp", "imagemagick", "snagit", "affinity photo"];
const MPL = [
  [31, 119, 180],
  [255, 127, 14],
  [44, 160, 44],
  [214, 39, 40],
  [148, 103, 189],
  [140, 86, 75],
  [227, 119, 194],
  [127, 127, 127],
  [188, 189, 34],
  [23, 190, 207],
];

function signal(
  detector: string,
  verdict: ForensicSignal["verdict"],
  confidence: number,
  explanation: string,
  metrics: ForensicSignal["metrics"] = {},
): ForensicSignal {
  return { detector, verdict, confidence, explanation, metrics };
}

export function runFigureForensics(
  buffer: Buffer,
  figure: { id: string; path: string; hash: string; declared_origin: string },
  config: ForensicsConfig,
  maxPixels: number,
): FigureForensics {
  const started = Date.now();
  const wanted = new Set(
    config.detectors?.length ? config.detectors : FORENSIC_DETECTORS,
  );
  const signals: ForensicSignal[] = [];
  const format = figureFormat(figure.path);
  const text = buffer.toString("latin1").toLowerCase();
  let raster: { width: number; height: number; rgba: Uint8Array } | null = null;
  try {
    if (format === "png") raster = decodePng(buffer, maxPixels);
    else if (format === "tiff") raster = decodeTiff(buffer, maxPixels);
    else if (format === "jpeg") raster = decodeJpeg(buffer, maxPixels);
  } catch {
    raster = null;
  }
  const gray = raster ? toGray(raster) : null;
  const run = (id: string, fn: () => ForensicSignal) => {
    if (!wanted.has(id)) return;
    if (Date.now() - started > (config.maximum_ms_per_figure ?? 1500)) {
      signals.push(signal(id, "skipped", 0, "Per-figure forensics budget exceeded."));
      return;
    }
    try {
      signals.push(fn());
    } catch (err) {
      signals.push(
        signal(
          id,
          "skipped",
          0,
          `Detector failed: ${err instanceof Error ? err.message : err}`,
        ),
      );
    }
  };

  run("metadata", () => {
    const ai = AI_STRINGS.filter((s) => text.includes(s));
    const editors = EDITOR_STRINGS.filter((s) => text.includes(s));
    const c2pa = text.includes("c2pa") || text.includes("jumb");
    if (ai.length && figure.declared_origin === "measured")
      return signal(
        "metadata",
        "suspicious",
        0.9,
        `Generator fingerprint in file metadata (${ai.join(", ")}) on a figure declared as measured.`,
        { fingerprints: ai.join(","), c2pa },
      );
    if (ai.length)
      return signal(
        "metadata",
        "neutral",
        0.5,
        `Generator fingerprint present (${ai.join(", ")}); declared origin is ${figure.declared_origin}.`,
        { fingerprints: ai.join(","), c2pa },
      );
    if (editors.length)
      return signal(
        "metadata",
        "neutral",
        0.4,
        `Editor trace in metadata (${editors.join(", ")}). Editing alone is not evidence of manipulation.`,
        { editors: editors.join(","), c2pa },
      );
    return signal(
      "metadata",
      "neutral",
      0.2,
      "No generator or editor fingerprint found in metadata.",
      { c2pa },
    );
  });

  run("quantisation", () => {
    if (format !== "jpeg")
      return signal(
        "quantisation",
        "skipped",
        0,
        "Quantisation analysis applies to JPEG only.",
      );
    const tables = jpegQuantTables(buffer);
    if (!tables.length)
      return signal("quantisation", "skipped", 0, "No DQT segment found.");
    const quality = estimateQuality(tables[0]!);
    const distinct = new Set(tables.map((t) => t.join(","))).size;
    if (distinct > 2)
      return signal(
        "quantisation",
        "suspicious",
        0.6,
        `${distinct} distinct quantisation tables suggest re-compression.`,
        { tables: tables.length, estimated_quality: quality },
      );
    return signal(
      "quantisation",
      "neutral",
      0.3,
      `JPEG quantisation consistent with a single encode at about quality ${quality}.`,
      { tables: tables.length, estimated_quality: quality },
    );
  });

  run("colour", () => {
    if (!raster) return signal("colour", "skipped", 0, "No decoded raster.");
    let mpl = 0;
    let coloured = 0;
    for (let i = 0; i < raster.rgba.length; i += 16) {
      const [r, g, b] = [raster.rgba[i]!, raster.rgba[i + 1]!, raster.rgba[i + 2]!];
      if (Math.max(r, g, b) - Math.min(r, g, b) < 30) continue;
      coloured++;
      if (
        MPL.some(
          ([mr, mg, mb]) =>
            Math.abs(r - mr!) + Math.abs(g - mg!) + Math.abs(b - mb!) < 24,
        )
      )
        mpl++;
    }
    const fraction = coloured ? mpl / coloured : 0;
    if (fraction > 0.5 && figure.declared_origin === "measured")
      return signal(
        "colour",
        "suspicious",
        0.55,
        "Most coloured pixels match the default matplotlib palette on a figure declared as measured.",
        { matplotlib_fraction: round(fraction) },
      );
    return signal("colour", "neutral", 0.25, "Palette statistics recorded.", {
      matplotlib_fraction: round(fraction),
      coloured_samples: coloured,
    });
  });

  run("geometry", () => {
    if (!raster || !gray) return signal("geometry", "skipped", 0, "No decoded raster.");
    const pad = paddingBands(gray, raster.width, raster.height);
    const upscale = nearestUpscale(gray, raster.width, raster.height);
    if (upscale >= 2)
      return signal(
        "geometry",
        "suspicious",
        0.65,
        `Pixels repeat in ${upscale}x${upscale} blocks, consistent with nearest-neighbour upscaling.`,
        { upscale_factor: upscale, padding_bands: pad },
      );
    if (pad >= 3)
      return signal(
        "geometry",
        "neutral",
        0.4,
        `${pad} uniform edge bands, consistent with padding or a slide crop.`,
        { padding_bands: pad },
      );
    return signal(
      "geometry",
      "neutral",
      0.25,
      "No padding bands or block upscale detected.",
      { padding_bands: pad },
    );
  });

  run("noise", () => {
    if (!raster || !gray) return signal("noise", "skipped", 0, "No decoded raster.");
    const cv = tileNoiseCv(gray, raster.width, raster.height);
    if (cv > 1.2)
      return signal(
        "noise",
        "suspicious",
        0.55,
        "Tile noise floors vary sharply across the image, consistent with spliced regions.",
        { tile_cv: round(cv) },
      );
    return signal("noise", "neutral", 0.25, "Tile noise floors are broadly consistent.", {
      tile_cv: round(cv),
    });
  });

  run("resampling", () => {
    if (!raster || !gray) return signal("resampling", "skipped", 0, "No decoded raster.");
    const peak = resamplingPeak(gray, raster.width, raster.height);
    if (peak > 0.35)
      return signal(
        "resampling",
        "suspicious",
        0.55,
        "Second-difference periodicity is consistent with resampling.",
        { periodicity: round(peak) },
      );
    return signal("resampling", "neutral", 0.25, "No strong resampling periodicity.", {
      periodicity: round(peak),
    });
  });

  run("copymove", () => {
    if (!raster || !gray) return signal("copymove", "skipped", 0, "No decoded raster.");
    const clones = copyMove(gray, raster.width, raster.height);
    if (clones >= 4)
      return signal(
        "copymove",
        "suspicious",
        0.7,
        `${clones} duplicated blocks share one offset, consistent with clone stamping or a pasted region.`,
        { clone_blocks: clones },
      );
    return signal("copymove", "neutral", 0.25, "No coherent duplicated blocks found.", {
      clone_blocks: clones,
    });
  });

  run("spectral", () => {
    if (!raster || !gray) return signal("spectral", "skipped", 0, "No decoded raster.");
    const peak = spectralPeak(gray, raster.width, raster.height);
    if (peak > 6)
      return signal(
        "spectral",
        "suspicious",
        0.5,
        "Spectral peak at a fractional frequency, consistent with generative upsampling.",
        { peak_ratio: round(peak) },
      );
    return signal("spectral", "neutral", 0.25, "No strong spectral peak.", {
      peak_ratio: round(peak),
    });
  });

  run("ela", () =>
    signal(
      "ela",
      "skipped",
      0,
      "Error-level analysis needs a JPEG re-encoder, which this build does not include.",
    ),
  );

  let aiSuspected = false;
  run("ai", () => {
    const meta = signals.find((s) => s.detector === "metadata");
    const spec = signals.find((s) => s.detector === "spectral");
    const noise = signals.find((s) => s.detector === "noise");
    let score = 0;
    if (meta?.verdict === "suspicious") score += 0.6;
    if (spec?.verdict === "suspicious") score += 0.25;
    if (noise && Number(noise.metrics.tile_cv ?? 1) < 0.15) score += 0.15;
    aiSuspected = score >= (config.ai?.minimum_confidence ?? 0.85);
    if (score >= 0.5)
      return signal(
        "ai",
        "suspicious",
        round(score),
        "Advisory ensemble signal for AI generation. This does not prove the image was generated.",
        {
          ensemble_score: round(score),
          model: config.ai?.model_path ? "configured" : "none",
        },
      );
    return signal(
      "ai",
      "neutral",
      round(score),
      "No advisory AI-generation signal above threshold.",
      { ensemble_score: round(score) },
    );
  });

  return {
    figure_id: figure.id,
    path: figure.path,
    sha256: figure.hash,
    signals,
    ai_generated_suspected: aiSuspected,
  };
}

const round = (n: number) => Math.round(n * 1000) / 1000;
function toGray(r: { width: number; height: number; rgba: Uint8Array }): Float64Array {
  const out = new Float64Array(r.width * r.height);
  for (let i = 0; i < out.length; i++)
    out[i] =
      0.299 * r.rgba[i * 4]! + 0.587 * r.rgba[i * 4 + 1]! + 0.114 * r.rgba[i * 4 + 2]!;
  return out;
}
function jpegQuantTables(buffer: Buffer): number[][] {
  const tables: number[][] = [];
  for (let i = 0; i + 4 < buffer.length; i++) {
    if (buffer[i] === 0xff && buffer[i + 1] === 0xdb) {
      const len = buffer.readUInt16BE(i + 2);
      let p = i + 4;
      const end = i + 2 + len;
      while (p < end) {
        const precision = buffer[p]! >> 4;
        const size = precision ? 128 : 64;
        tables.push([...buffer.subarray(p + 1, p + 1 + size)]);
        p += 1 + size;
      }
      i = end;
    }
  }
  return tables;
}
const IJG_LUMA = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57,
  69, 56, 14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55,
  64, 81, 104, 113, 92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103,
  99,
];
function estimateQuality(table: number[]): number {
  let best = 50;
  let bestErr = Infinity;
  for (let q = 1; q <= 100; q++) {
    const scale = q < 50 ? 5000 / q : 200 - q * 2;
    let err = 0;
    for (let i = 0; i < 64; i++) {
      const v = Math.max(1, Math.min(255, Math.floor((IJG_LUMA[i]! * scale + 50) / 100)));
      err += Math.abs(v - (table[i] ?? v));
    }
    if (err < bestErr) {
      bestErr = err;
      best = q;
    }
  }
  return best;
}
function paddingBands(gray: Float64Array, w: number, h: number): number {
  let bands = 0;
  const uniformRow = (y: number) => {
    const v = gray[y * w]!;
    for (let x = 0; x < w; x += 7) if (Math.abs(gray[y * w + x]! - v) > 2) return false;
    return true;
  };
  const uniformCol = (x: number) => {
    const v = gray[x]!;
    for (let y = 0; y < h; y += 7) if (Math.abs(gray[y * w + x]! - v) > 2) return false;
    return true;
  };
  if (uniformRow(0) && uniformRow(1)) bands++;
  if (uniformRow(h - 1) && uniformRow(h - 2)) bands++;
  if (uniformCol(0) && uniformCol(1)) bands++;
  if (uniformCol(w - 1) && uniformCol(w - 2)) bands++;
  return bands;
}
function nearestUpscale(gray: Float64Array, w: number, h: number): number {
  for (const k of [4, 3, 2]) {
    if (w < k * 8 || h < k * 8) continue;
    let same = 0;
    let total = 0;
    for (let y = 0; y < h - 1; y += 3)
      for (let x = 0; x < w - 1; x += 3) {
        total++;
        if (gray[y * w + x] === gray[y * w + x + 1] && (x + 1) % k !== 0) same++;
      }
    if (total && same / total > 0.85) return k;
  }
  return 1;
}
function tileNoiseCv(gray: Float64Array, w: number, h: number): number {
  const vars: number[] = [];
  for (let ty = 0; ty + 16 <= h; ty += 16)
    for (let tx = 0; tx + 16 <= w; tx += 16) {
      let sum = 0;
      let n = 0;
      for (let y = ty + 1; y < ty + 16; y++)
        for (let x = tx + 1; x < tx + 16; x++) {
          const lap =
            gray[y * w + x]! - (gray[y * w + x - 1]! + gray[(y - 1) * w + x]!) / 2;
          sum += lap * lap;
          n++;
        }
      vars.push(sum / Math.max(1, n));
    }
  if (vars.length < 4) return 0;
  const mean = vars.reduce((a, b) => a + b, 0) / vars.length;
  const sd = Math.sqrt(vars.reduce((a, b) => a + (b - mean) ** 2, 0) / vars.length);
  return mean > 0 ? sd / mean : 0;
}
function resamplingPeak(gray: Float64Array, w: number, h: number): number {
  const diffs: number[] = [];
  for (let y = 0; y < h; y += 5)
    for (let x = 1; x < w - 1; x++)
      diffs.push(gray[y * w + x - 1]! - 2 * gray[y * w + x]! + gray[y * w + x + 1]!);
  if (diffs.length < 64) return 0;
  const mean = diffs.reduce((a, b) => a + b, 0) / diffs.length;
  const var0 = diffs.reduce((a, b) => a + (b - mean) ** 2, 0) / diffs.length;
  if (!var0) return 0;
  let peak = 0;
  for (let lag = 2; lag <= 8; lag++) {
    let cov = 0;
    for (let i = 0; i + lag < diffs.length; i++)
      cov += (diffs[i]! - mean) * (diffs[i + lag]! - mean);
    peak = Math.max(peak, Math.abs(cov / diffs.length / var0));
  }
  return peak;
}
function copyMove(gray: Float64Array, w: number, h: number): number {
  const seen = new Map<string, Array<[number, number]>>();
  const offsets = new Map<string, number>();
  for (let y = 0; y + 8 <= h; y += 8)
    for (let x = 0; x + 8 <= w; x += 8) {
      let key = "";
      let sum = 0;
      for (let dy = 0; dy < 8; dy += 2)
        for (let dx = 0; dx < 8; dx += 2) {
          const v = Math.round(gray[(y + dy) * w + x + dx]! / 8);
          key += `${v},`;
          sum += v;
        }
      if (sum === 0 || sum > 16 * 30) continue;
      const prior = seen.get(key) ?? [];
      for (const [px, py] of prior) {
        const off = `${x - px},${y - py}`;
        offsets.set(off, (offsets.get(off) ?? 0) + 1);
      }
      prior.push([x, y]);
      seen.set(key, prior);
    }
  return Math.max(0, ...offsets.values());
}
function spectralPeak(gray: Float64Array, w: number, h: number): number {
  const n = 64;
  if (w < n || h < n) return 0;
  const mags: number[] = [];
  for (let fy = 1; fy < n / 2; fy++)
    for (let fx = 1; fx < n / 2; fx++) {
      let re = 0;
      let im = 0;
      for (let y = 0; y < n; y += 2)
        for (let x = 0; x < n; x += 2) {
          const v = gray[y * w + x]! - 128;
          const a = (-2 * Math.PI * (fx * x + fy * y)) / n;
          re += v * Math.cos(a);
          im += v * Math.sin(a);
        }
      mags.push(Math.hypot(re, im));
    }
  mags.sort((a, b) => a - b);
  const median = mags[Math.floor(mags.length / 2)] || 1;
  return (mags[mags.length - 1] ?? 0) / median;
}
