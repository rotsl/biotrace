import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { runFigureForensics } from "../../src/integrity/image-forensics";
import {
  batchElapsedSeconds,
  loadBatchManifest,
  recordBatchElapsedSeconds,
  shardItems,
  summariseReports,
} from "../../src/batch";
import { sha256String } from "../../src/utils/hashes";

function pngWithText(text: string): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crcTable: number[] = [];
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
    let crc = 0xffffffff;
    for (const byte of body) crc = crcTable[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([len, body, crcBuf]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc(16 * (1 + 16 * 3));
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 16; x++) {
      const o = y * 49 + 1 + x * 3;
      raw[o] = (x * 16) % 256;
      raw[o + 1] = (y * 16) % 256;
      raw[o + 2] = 128;
    }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("tEXt", Buffer.from(`parameters\0${text}`)),
    chunk("IDAT", zlib.deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

describe("image forensics", () => {
  it("flags a generator fingerprint on a measured figure", () => {
    const result = runFigureForensics(
      pngWithText("Stable Diffusion, steps 30"),
      { id: "fig", path: "fig.png", hash: "abc", declared_origin: "measured" },
      { enabled: true },
      1000000,
    );
    const meta = result.signals.find((s) => s.detector === "metadata");
    expect(meta?.verdict).toBe("suspicious");
    expect(result.signals.length).toBeGreaterThanOrEqual(8);
  });
  it("does not flag the same fingerprint when simulation is declared", () => {
    const result = runFigureForensics(
      pngWithText("Stable Diffusion, steps 30"),
      { id: "fig", path: "fig.png", hash: "abc", declared_origin: "simulated" },
      { enabled: true },
      1000000,
    );
    expect(result.signals.find((s) => s.detector === "metadata")?.verdict).toBe(
      "neutral",
    );
  });
});

describe("batch", () => {
  it("keeps per-item elapsed time available to merge runs", () => {
    const report = {
      generated_at: "2026-12-27T00:00:00.000Z",
      status: "passed",
      attestation: { report_content_sha256: "old-hash" },
    };
    const seconds = recordBatchElapsedSeconds(report, 1.23456);
    expect(seconds).toBe(1.235);
    expect(batchElapsedSeconds(report)).toBe(1.235);
    expect(batchElapsedSeconds({})).toBe(0);
    expect(report.attestation.report_content_sha256).toBe(
      sha256String(JSON.stringify({ status: "passed", batch_seconds: 1.235 })),
    );
  });

  it("validates manifests, shards deterministically and finds cross-paper duplicates", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-batch-"));
    fs.writeFileSync(
      path.join(dir, "batch.yml"),
      "version: 1\nitems:\n  - id: a\n    config: a.yml\n    report-path: reports/a/report.json\n  - id: b\n    config: b.yml\n    report-path: reports/b/report.json\n",
    );
    const manifest = loadBatchManifest("batch.yml", dir);
    expect(shardItems(manifest.items, 0, 2).map((i) => i.id)).toEqual(["a"]);
    expect(shardItems(manifest.items, 1, 2).map((i) => i.id)).toEqual(["b"]);
    const report = (sha: string) => ({
      status: "passed",
      authenticity: { figures: [{ id: "fig1", sha256: sha, perceptual_hash: "00" }] },
    });
    const summary = summariseReports(
      [
        {
          id: "a",
          status: "passed",
          verdict: "no_concern_detected",
          evidence_score: 0,
          findings: 0,
          figures_flagged: 0,
          seconds: 2,
          report_path: "reports/a/report.json",
        },
        {
          id: "b",
          status: "passed",
          verdict: "no_concern_detected",
          evidence_score: 0,
          findings: 0,
          figures_flagged: 0,
          seconds: 3,
          report_path: "reports/b/report.json",
        },
      ],
      [report("deadbeef"), report("deadbeef")],
    );
    expect(summary.total).toBe(2);
    expect(summary.usage_seconds).toBe(5);
    expect((summary.cross_paper_duplicates as unknown[]).length).toBe(1);
  });
  it("rejects items sharing a report directory", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-batch-"));
    fs.writeFileSync(
      path.join(dir, "batch.yml"),
      "version: 1\nitems:\n  - id: a\n    config: a.yml\n    report-path: reports/a.json\n  - id: b\n    config: b.yml\n    report-path: reports/b.json\n",
    );
    expect(() => loadBatchManifest("batch.yml", dir)).toThrow(/report directory/);
  });
});
