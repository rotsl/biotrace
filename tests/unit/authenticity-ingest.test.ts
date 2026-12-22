import { describe, it, expect } from "vitest";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import {
  buildTable,
  detectFormat,
  parseDatasetBuffer,
  parseNumeric,
  readInside,
  resolveInside,
  SUPPORTED_FORMATS,
  UNSUPPORTED_FORMATS,
} from "../../src/integrity/ingest";

const fixtures = path.resolve(__dirname, "../../fixtures/authenticity");
function parse(text: string, format: string) {
  return parseDatasetBuffer(Buffer.from(text, "utf-8"), format, {});
}
function npy(values: number[], shape: number[]): Buffer {
  const header = `{'descr': '<f8', 'fortran_order': False, 'shape': (${shape.join(", ")}${shape.length === 1 ? "," : ""}), }`;
  const padded = header.padEnd(Math.ceil((header.length + 11) / 64) * 64 - 11) + "\n";
  const head = Buffer.alloc(10);
  head.write("\x93NUMPY", 0, "latin1");
  head[6] = 1;
  head.writeUInt16LE(padded.length, 8);
  const body = Buffer.alloc(values.length * 8);
  values.forEach((v, i) => body.writeDoubleLE(v, i * 8));
  return Buffer.concat([head, Buffer.from(padded, "latin1"), body]);
}
function zipStore(entries: Array<[string, Buffer]>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    parts.push(local, nameBuf, data);
    const cen = Buffer.alloc(46);
    cen.writeUInt32LE(0x02014b50, 0);
    cen.writeUInt16LE(20, 4);
    cen.writeUInt16LE(20, 6);
    cen.writeUInt32LE(data.length, 20);
    cen.writeUInt32LE(data.length, 24);
    cen.writeUInt16LE(nameBuf.length, 28);
    cen.writeUInt32LE(offset, 42);
    central.push(cen, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const centralSize = central.reduce((a, b) => a + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, ...central, end]);
}

describe("dataset ingestion", () => {
  it("detects formats from file names and config", () => {
    expect(detectFormat("data/results.csv")).toBe("csv");
    expect(detectFormat("data/results.parquet")).toBe("parquet");
    expect(detectFormat("data/results.txt", "tsv")).toBe("tsv");
    expect(SUPPORTED_FORMATS).toContain("xlsx");
    expect(UNSUPPORTED_FORMATS["rds"]).toBe("RDS");
  });
  it("parses CSV with quoted fields, comments and recorded decimals", () => {
    const table = parse('# comment\nsample_id,value\n"S,1",1.250\nS2,2.5\n', "csv");
    expect(table.headers).toEqual(["sample_id", "value"]);
    expect(table.rows[0]).toEqual(["S,1", "1.250"]);
    expect(table.warnings.join(" ")).toContain("comment");
  });
  it("parses TSV, semicolon, pipe and whitespace text", () => {
    expect(parse("a\tb\n1\t2\n", "tsv").rows).toEqual([["1", "2"]]);
    expect(parse("a;b\n1,5;2,5\n", "semicolon").rows).toEqual([["1,5", "2,5"]]);
    expect(parse("a|b\n1|2\n", "pipe").rows).toEqual([["1", "2"]]);
    expect(parse("a b\n1 2\n", "whitespace").rows).toEqual([["1", "2"]]);
  });
  it("handles decimal commas and thousands separators unambiguously", () => {
    expect(parseNumeric("1,5")).toBe(1.5);
    expect(parseNumeric("1,234.5")).toBe(1234.5);
    expect(parseNumeric("NA")).toBeNull();
    expect(parseNumeric("12%")).toBe(12);
  });
  it("parses JSON objects, column objects and JSON Lines", () => {
    expect(parse('[{"a":1,"b":2},{"a":3,"b":4}]', "json").rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
    expect(parse('{"a":[1,3],"b":[2,4]}', "json").headers).toEqual(["a", "b"]);
    expect(parse('{"a":1}\n{"a":2}\n', "json_lines").rows).toEqual([["1"], ["2"]]);
  });
  it("rejects deeply nested JSON", () => {
    const deep = "[".repeat(80) + "]".repeat(80);
    expect(() => parse(deep, "json")).toThrow();
  });
  it("parses YAML and XML tables and rejects XML entities", () => {
    expect(parse("- a: 1\n  b: 2\n- a: 3\n  b: 4\n", "yaml").rows).toEqual([
      ["1", "2"],
      ["3", "4"],
    ]);
    const xml = "<table><row><a>1</a><b>2</b></row><row><a>3</a><b>4</b></row></table>";
    expect(parse(xml, "xml").headers).toEqual(["a", "b"]);
    expect(() => parse('<!DOCTYPE x [<!ENTITY e "boom">]><table/>', "xml")).toThrow();
  });
  it("parses XLSX sheets and reports random formula cells", () => {
    const buffer = fs.readFileSync(path.join(fixtures, "synthetic-workbook.xlsx"));
    const table = parseDatasetBuffer(buffer, "xlsx", { sheet: "Results" });
    expect(table.headers).toContain("value");
    expect(table.rows.length).toBeGreaterThanOrEqual(4);
    expect(table.formula_calls.join(" ")).toMatch(/RAND/i);
  });
  it("parses ODS spreadsheets", () => {
    const buffer = fs.readFileSync(path.join(fixtures, "synthetic-table.ods"));
    const table = parseDatasetBuffer(buffer, "ods", {});
    expect(table.headers).toEqual(["sample_id", "value"]);
    expect(table.rows).toEqual([
      ["S1", "1.25"],
      ["S2", "2.5"],
    ]);
  });
  it("parses Parquet plain encoding with missing values", () => {
    const buffer = fs.readFileSync(path.join(fixtures, "synthetic-table.parquet"));
    const table = parseDatasetBuffer(buffer, "parquet", {});
    expect(table.headers).toEqual(["value", "count"]);
    expect(table.rows[0]).toEqual(["1.5", "10"]);
    expect(table.rows[2]![0]).toBeNull();
    expect(table.rows[5]).toEqual(["6.125", "60"]);
  });
  it("parses NumPy npy and npz arrays", () => {
    const single = parseDatasetBuffer(npy([1.5, 2.5, 3.5], [3]), "npy", {});
    expect(single.rows.flat()).toContain("2.5");
    const npz = zipStore([
      ["a.npy", npy([1, 2], [2])],
      ["b.npy", npy([3, 4], [2])],
    ]);
    const table = parseDatasetBuffer(npz, "npz", {});
    expect(table.headers).toEqual(["a", "b"]);
    expect(table.rows).toEqual([
      ["1", "3"],
      ["2", "4"],
    ]);
  });
  it("parses FASTA and FASTQ into sequence tables", () => {
    const fasta = parse(">seq1\nACGTACGT\n>seq2\nTTTT\n", "fasta");
    expect(fasta.headers).toContain("gc_content");
    expect(fasta.rows).toHaveLength(2);
    const fastq = parse("@r1\nACGT\n+\nIIII\n@r2\nACGT\n+\n!!!!\n", "fastq");
    expect(fastq.headers).toContain("mean_quality");
    expect(fastq.rows).toHaveLength(2);
  });
  it("parses VCF, BED and GFF3 tables", () => {
    const vcf = parse(
      "##fileformat=VCFv4.2\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\nchr1\t100\t.\tA\tG\t50\tPASS\t.\n",
      "vcf",
    );
    expect(vcf.rows).toHaveLength(1);
    expect(parse("chr1\t10\t20\tgene1\n", "bed").rows).toHaveLength(1);
    const gff = parse("chr1\tsrc\tgene\t10\t20\t.\t+\t.\tID=g1\n", "gff3");
    expect(gff.rows).toHaveLength(1);
  });
  it("strips footnote markers from plain text tables", () => {
    const table = parse("group mean\ncontrol 1.25*\ntreatment 2.5†\n", "text_table");
    expect(table.rows[0]![1]).toBe("1.25");
  });
  it("does not strip suffixes from sample IDs", () => {
    const table = parse(
      "sample_id,group,height\nA01C,cross,23.5\nA01S,self,17.375\n",
      "csv",
    );
    expect(table.rows[0]![0]).toBe("A01C");
    expect(table.rows[1]![0]).toBe("A01S");
    expect(table.warnings.join(" ")).not.toContain("footnote");
  });
  it("keeps raw text, decimal places and inferred types in the table model", () => {
    const parsed = parse("sample_id,value\nS1,1.250\nS2,2.500\n", "csv");
    const table = buildTable(
      "d",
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
    const value = table.columns.find((c) => c.name === "value")!;
    expect(value.raw).toEqual(["1.250", "2.500"]);
    expect(value.decimal_places).toEqual([3, 3]);
    expect(table.columns[0]!.inferred_type).toBe("identifier");
  });
  it("samples deterministically when the row limit is hit", () => {
    const rows = Array.from({ length: 50 }, (_, i) => `S${i},${i}`).join("\n");
    const parsed = parse(`sample_id,value\n${rows}\n`, "csv");
    const limits = { maximum_rows: 10, maximum_columns: 10 };
    const first = buildTable("d", "d.csv", "csv", parsed, {}, "unknown", limits, "abc");
    const second = buildTable("d", "d.csv", "csv", parsed, {}, "unknown", limits, "abc");
    expect(first.row_count).toBe(10);
    expect(first.sampled).toBe(true);
    expect(first.columns[0]!.raw).toEqual(second.columns[0]!.raw);
    expect(first.warnings.join(" ")).toContain("deterministic hash sample");
  });
  it("blocks path traversal and symlink escape", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-ingest-"));
    fs.writeFileSync(path.join(root, "inside.csv"), "a\n1\n");
    expect(resolveInside(root, "inside.csv")).not.toBeNull();
    expect(resolveInside(root, "../outside.csv")).toBeNull();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "biotrace-outside-"));
    fs.writeFileSync(path.join(outside, "secret.csv"), "a\n1\n");
    try {
      fs.symlinkSync(path.join(outside, "secret.csv"), path.join(root, "link.csv"));
      expect(resolveInside(root, "link.csv")).toBeNull();
    } catch {
      // Symlinks may be unavailable on some test systems.
    }
    expect(readInside(root, "inside.csv", 3)).toHaveProperty("error");
  });
  it("caps decompressed zip content", () => {
    const big = Buffer.alloc(1024 * 1024, 65);
    const compressed = zlib.deflateRawSync(big);
    const entry = zipStore([["big.npy", compressed]]);
    expect(entry.length).toBeGreaterThan(0);
    expect(() => parseDatasetBuffer(entry, "npz", {})).toThrow();
  });
});
