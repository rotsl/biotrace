import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import * as zlib from "node:zlib";
import * as yaml from "js-yaml";
import type {
  ColumnType,
  DeclaredOrigin,
  IntegrityDatasetConfig,
  InternalTable,
  TableColumn,
} from "./types";
import { decimalPlaces } from "./stats";
import { redactSecrets } from "../utils/patterns";

export const SUPPORTED_FORMATS = [
  "csv",
  "tsv",
  "semicolon",
  "pipe",
  "whitespace",
  "text_table",
  "json",
  "json_lines",
  "xlsx",
  "ods",
  "parquet",
  "npy",
  "npz",
  "xml",
  "yaml",
  "fasta",
  "fastq",
  "vcf",
  "bed",
  "gff3",
  "gtf",
];
export const UNSUPPORTED_FORMATS: Record<string, string> = {
  xls: "legacy XLS",
  arrow: "Arrow IPC",
  feather: "Feather",
  hdf5: "HDF5",
  h5: "HDF5",
  h5ad: "H5AD",
  rds: "RDS",
  rdata: "RData",
  sav: "SPSS SAV",
  dta: "Stata DTA",
  xport: "SAS XPORT",
  xpt: "SAS XPORT",
  mat: "MATLAB MAT",
  sqlite: "SQLite",
  db: "SQLite",
  docx: "DOCX manuscript",
};
export interface ParsedTable {
  headers: string[];
  rows: Array<Array<string | null>>;
  warnings: string[];
  metadata: Record<string, string>;
  formula_calls: string[];
  sheet?: string;
}
export function resolveInside(workspace: string, filePath: string): string | null {
  const root = path.resolve(workspace);
  const resolved = path.resolve(root, filePath);
  if (resolved !== root && !resolved.startsWith(root + path.sep)) return null;
  try {
    const lstat = fs.lstatSync(resolved, { throwIfNoEntry: false });
    if (!lstat || !lstat.isFile()) return null;
    const real = fs.realpathSync(resolved);
    const realRoot = fs.realpathSync(root);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
  } catch {
    return null;
  }
  return resolved;
}
export function readInside(
  workspace: string,
  filePath: string,
  maxBytes: number,
): { buffer: Buffer; size: number } | { error: string } {
  const resolved = resolveInside(workspace, filePath);
  if (!resolved) return { error: "path is missing, unsafe, or escapes the workspace" };
  const stat = fs.statSync(resolved);
  if (stat.size > maxBytes)
    return { error: `file is ${stat.size} bytes, above the ${maxBytes} byte limit` };
  return { buffer: fs.readFileSync(resolved), size: stat.size };
}
export function detectFormat(filePath: string, configured?: string): string {
  if (configured && configured !== "auto") return configured.toLowerCase();
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".csv")) return "csv";
  if (lower.endsWith(".tsv") || lower.endsWith(".tab")) return "tsv";
  if (lower.endsWith(".psv")) return "pipe";
  if (lower.endsWith(".jsonl") || lower.endsWith(".ndjson")) return "json_lines";
  if (lower.endsWith(".json")) return "json";
  if (lower.endsWith(".xlsx")) return "xlsx";
  if (lower.endsWith(".ods")) return "ods";
  if (lower.endsWith(".parquet") || lower.endsWith(".pq")) return "parquet";
  if (lower.endsWith(".npy")) return "npy";
  if (lower.endsWith(".npz")) return "npz";
  if (lower.endsWith(".xml")) return "xml";
  if (lower.endsWith(".yaml") || lower.endsWith(".yml")) return "yaml";
  if (/\.(fa|fasta|faa|fna)$/.test(lower)) return "fasta";
  if (/\.(fq|fastq)$/.test(lower)) return "fastq";
  if (lower.endsWith(".vcf")) return "vcf";
  if (lower.endsWith(".bed")) return "bed";
  if (lower.endsWith(".gff3") || lower.endsWith(".gff")) return "gff3";
  if (lower.endsWith(".gtf")) return "gtf";
  if (lower.endsWith(".txt") || lower.endsWith(".text")) return "text_table";
  const ext = lower.split(".").pop() ?? "";
  return UNSUPPORTED_FORMATS[ext] ? ext : "csv";
}
function parseDelimitedText(text: string, format: string): ParsedTable {
  const warnings: string[] = [];
  const lines = text.split(/\r?\n/);
  const contentLines: string[] = [];
  let comments = 0;
  for (const line of lines) {
    if (/^\s*#/.test(line) && format !== "text_table") comments++;
    else if (line.trim()) contentLines.push(line);
  }
  if (comments) warnings.push(`${comments} comment line(s) skipped`);
  if (!contentLines.length)
    return { headers: [], rows: [], warnings, metadata: {}, formula_calls: [] };
  let delimiter: string;
  if (format === "csv") delimiter = ",";
  else if (format === "tsv") delimiter = "\t";
  else if (format === "semicolon") delimiter = ";";
  else if (format === "pipe") delimiter = "|";
  else if (format === "whitespace" || format === "text_table") delimiter = " ";
  else {
    const sample = contentLines.slice(0, 10).join("\n");
    const counts: Array<[string, number]> = [
      ["\t", (sample.match(/\t/g) ?? []).length],
      [";", (sample.match(/;/g) ?? []).length],
      ["|", (sample.match(/\|/g) ?? []).length],
      [",", (sample.match(/,/g) ?? []).length],
    ];
    counts.sort((a, b) => b[1] - a[1]);
    delimiter = counts[0]![1] > 0 ? counts[0]![0] : " ";
  }
  const records: string[][] = [];
  if (delimiter === " ") {
    for (const line of contentLines) records.push(line.trim().split(/\s{2,}|\t|\s+/));
  } else {
    let field = "";
    let record: string[] = [];
    let quoted = false;
    const joined = contentLines.join("\n");
    for (let i = 0; i < joined.length; i++) {
      const ch = joined[i]!;
      if (quoted) {
        if (ch === '"') {
          if (joined[i + 1] === '"') {
            field += '"';
            i++;
          } else quoted = false;
        } else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delimiter) {
        record.push(field);
        field = "";
      } else if (ch === "\n") {
        record.push(field);
        field = "";
        records.push(record);
        record = [];
      } else field += ch;
    }
    record.push(field);
    if (record.some((v) => v.trim())) records.push(record);
  }
  let footnote = 0;
  const cleaned = records.map((row) =>
    row.map((cell) => {
      const trimmed = cell.trim();
      // Footnote markers are stripped only from cells that are otherwise
      // numeric, so identifier values such as sample IDs stay intact.
      const stripped = /^-?\d+(?:[.,]\d+)?(?:\*\*?|†|‡|[a-z])$/i.test(trimmed)
        ? trimmed.replace(/(?:\*\*?|†|‡|[a-z])$/i, "")
        : trimmed;
      if (stripped !== trimmed) footnote++;
      return stripped;
    }),
  );
  if (footnote) warnings.push(`${footnote} footnote marker(s) stripped`);
  const first = cleaned[0]!;
  const second = cleaned[1] ?? [];
  const numeric = (v: string): boolean =>
    /^-?(?:\d+(?:[.,]\d*)?|[.,]\d+)(?:[eE][+-]?\d+)?%?$/.test(v.trim());
  const headerLike =
    first.some((v) => v && !numeric(v)) &&
    (second.length === 0 ||
      second.some((v) => numeric(v)) ||
      first.every((v) => !numeric(v)));
  const headers = headerLike
    ? first.map((v, i) => v || `column_${i + 1}`)
    : first.map((_, i) => `column_${i + 1}`);
  if (!headerLike) warnings.push("no header row detected; generated column names used");
  const rows = (headerLike ? cleaned.slice(1) : cleaned).map((row) => {
    if (row.length !== headers.length)
      warnings.push(`row has ${row.length} fields; expected ${headers.length}`);
    return headers.map((_, i) =>
      row[i] === "" || row[i] === undefined ? null : row[i]!,
    );
  });
  return {
    headers,
    rows,
    warnings: [...new Set(warnings)].slice(0, 20),
    metadata: { delimiter: delimiter === " " ? "whitespace" : delimiter },
    formula_calls: [],
  };
}
function rowsFromObjects(objects: Array<Record<string, unknown>>): ParsedTable {
  const headers: string[] = [];
  for (const obj of objects)
    for (const key of Object.keys(obj)) if (!headers.includes(key)) headers.push(key);
  const rows = objects.map((obj) =>
    headers.map((h) => {
      const v = obj[h];
      if (v === null || v === undefined) return null;
      return typeof v === "object" ? JSON.stringify(v) : String(v);
    }),
  );
  return { headers, rows, warnings: [], metadata: {}, formula_calls: [] };
}
function checkDepth(value: unknown, depth = 0): boolean {
  if (depth > 64) return false;
  if (Array.isArray(value)) return value.every((v) => checkDepth(v, depth + 1));
  if (value && typeof value === "object")
    return Object.values(value).every((v) => checkDepth(v, depth + 1));
  return true;
}
function parseJson(text: string, lines: boolean): ParsedTable {
  let value: unknown;
  if (lines) {
    value = text
      .split(/\r?\n/)
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as unknown);
  } else value = JSON.parse(text) as unknown;
  if (!checkDepth(value)) throw new Error("JSON nesting exceeds 64 levels");
  if (Array.isArray(value)) {
    if (value.every((v) => v && typeof v === "object" && !Array.isArray(v)))
      return rowsFromObjects(value as Array<Record<string, unknown>>);
    const width = Math.max(0, ...value.map((v) => (Array.isArray(v) ? v.length : 1)));
    const headers = Array.from({ length: width }, (_, i) => `column_${i + 1}`);
    return {
      headers,
      rows: value.map((v) =>
        headers.map((_, i) => {
          const cell = Array.isArray(v) ? v[i] : i === 0 ? v : null;
          return cell === null || cell === undefined ? null : String(cell);
        }),
      ),
      warnings: [],
      metadata: {},
      formula_calls: [],
    };
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const arrayValues = Object.values(obj).filter(Array.isArray) as unknown[][];
    if (arrayValues.length && arrayValues.length === Object.keys(obj).length) {
      const headers = Object.keys(obj);
      const n = Math.max(...arrayValues.map((a) => a.length));
      return {
        headers,
        rows: Array.from({ length: n }, (_, i) =>
          headers.map((h) => {
            const cell = (obj[h] as unknown[])[i];
            return cell === null || cell === undefined ? null : String(cell);
          }),
        ),
        warnings: [],
        metadata: {},
        formula_calls: [],
      };
    }
    return rowsFromObjects([obj]);
  }
  throw new Error("JSON value is not a table");
}
function decodeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) =>
      String.fromCodePoint(parseInt(h, 16)),
    )
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&amp;/g, "&");
}
function stripTags(xml: string): string {
  return decodeXml(xml.replace(/<[^>]+>/g, ""));
}
export interface ZipEntry {
  name: string;
  data: Buffer;
}
export function readZip(buffer: Buffer, maxTotal = 200 * 1024 * 1024): ZipEntry[] {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("zip end of central directory not found");
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50)
      throw new Error("invalid zip central directory");
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLen = buffer.readUInt16LE(offset + 28);
    const extraLen = buffer.readUInt16LE(offset + 30);
    const commentLen = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLen).toString("utf-8");
    if (name.includes("..") || path.isAbsolute(name))
      throw new Error(`unsafe zip entry name: ${name}`);
    total += size;
    if (total > maxTotal) throw new Error("zip decompressed size exceeds limit");
    if (size > 10 * 1024 * 1024 && compressedSize > 0 && size / compressedSize > 100)
      throw new Error("zip decompression ratio exceeds limit");
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50)
      throw new Error("invalid zip local header");
    const localNameLen = buffer.readUInt16LE(localOffset + 26);
    const localExtraLen = buffer.readUInt16LE(localOffset + 28);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize);
    let data: Buffer;
    if (method === 0) data = Buffer.from(compressed);
    else if (method === 8)
      data = zlib.inflateRawSync(compressed, { maxOutputLength: Math.max(size, 1) });
    else throw new Error(`unsupported zip compression method ${method}`);
    if (data.length !== size) throw new Error(`zip entry size mismatch: ${name}`);
    entries.push({ name, data });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}
function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function parseXlsx(buffer: Buffer, sheetName?: string): ParsedTable {
  const entries = readZip(buffer);
  const byName = new Map(entries.map((e) => [e.name, e.data.toString("utf-8")]));
  const shared: string[] = [];
  const sharedXml = byName.get("xl/sharedStrings.xml") ?? "";
  for (const m of sharedXml.matchAll(/<si[^>]*>([\s\S]*?)<\/si>/g))
    shared.push(stripTags(m[1]!));
  const workbook = byName.get("xl/workbook.xml") ?? "";
  const rels = byName.get("xl/_rels/workbook.xml.rels") ?? "";
  const relMap = new Map<string, string>();
  for (const m of rels.matchAll(/<Relationship\b([^>]*)>/g)) {
    const id = m[1]!.match(/\bId="([^"]+)"/)?.[1];
    const target = m[1]!.match(/\bTarget="([^"]+)"/)?.[1];
    if (id && target) relMap.set(id, target);
  }
  const sheets: Array<{ name: string; target: string }> = [];
  for (const m of workbook.matchAll(/<sheet[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const target = relMap.get(m[2]!) ?? "";
    sheets.push({
      name: decodeXml(m[1]!),
      target: (() => {
        const clean = target.replace(/^\//, "");
        return clean.startsWith("xl/") ? clean : `xl/${clean}`;
      })(),
    });
  }
  const chosen = sheetName ? sheets.find((s) => s.name === sheetName) : sheets[0];
  if (!chosen) throw new Error(sheetName ? `sheet not found: ${sheetName}` : "no sheets");
  const xml = byName.get(chosen.target) ?? "";
  const styles = byName.get("xl/styles.xml") ?? "";
  const dateStyles = new Set<number>();
  const xfs = styles.match(/<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/)?.[1] ?? "";
  [...xfs.matchAll(/<xf[^>]*numFmtId="(\d+)"/g)].forEach((m, i) => {
    const id = Number(m[1]);
    if ((id >= 14 && id <= 22) || (id >= 165 && id <= 180)) dateStyles.add(i);
  });
  const formulaCalls: string[] = [];
  const sparseRows = new Map<number, Map<number, string | null>>();
  let maxCol = 0;
  for (const rowMatch of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
    const rowIndex = Number(rowMatch[1]) - 1;
    const cells = new Map<number, string | null>();
    for (const cell of rowMatch[2]!.matchAll(
      /<c\s+([^>]*)>([\s\S]*?)<\/c>|<c\s+([^>]*)\/>/g,
    )) {
      const attrs = cell[1] ?? cell[3] ?? "";
      const body = cell[2] ?? "";
      const ref = attrs.match(/r="([A-Z]+\d+)"/)?.[1] ?? "A1";
      const col = columnIndex(ref);
      maxCol = Math.max(maxCol, col);
      const type = attrs.match(/t="([^"]+)"/)?.[1];
      const style = Number(attrs.match(/s="(\d+)"/)?.[1] ?? -1);
      const formula = body.match(/<f[^>]*>([\s\S]*?)<\/f>/)?.[1];
      if (formula) {
        const text = stripTags(formula);
        if (/\b(RAND|RANDBETWEEN|NORMINV|NORM\.S\.INV)\s*\(/i.test(text))
          formulaCalls.push(text.slice(0, 120));
      }
      let value: string | null = null;
      const inline = body.match(/<is>([\s\S]*?)<\/is>/)?.[1];
      const rawValue = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      if (inline !== undefined) value = stripTags(inline);
      else if (rawValue !== undefined) {
        const decoded = decodeXml(rawValue);
        if (type === "s") value = shared[Number(decoded)] ?? null;
        else if (type === "b") value = decoded === "1" ? "true" : "false";
        else if (dateStyles.has(style) && Number.isFinite(Number(decoded))) {
          const date = new Date(Date.UTC(1899, 11, 30) + Number(decoded) * 86400000);
          value = date.toISOString().slice(0, 10);
        } else value = decoded;
      }
      cells.set(col, value);
    }
    sparseRows.set(rowIndex, cells);
  }
  const rowIndexes = [...sparseRows.keys()].sort((a, b) => a - b);
  const allRows = rowIndexes.map((r) =>
    Array.from({ length: maxCol + 1 }, (_, c) => sparseRows.get(r)?.get(c) ?? null),
  );
  const headers = (allRows[0] ?? []).map((v, i) => v || `column_${i + 1}`);
  const core = byName.get("docProps/core.xml") ?? "";
  const app = byName.get("docProps/app.xml") ?? "";
  return {
    headers,
    rows: allRows.slice(1),
    warnings: formulaCalls.length
      ? ["formula cells read as cached values only; formulas were not evaluated"]
      : [],
    metadata: {
      sheets: sheets.map((s) => s.name).join(", "),
      creator: stripTags(core.match(/<dc:creator>([\s\S]*?)<\/dc:creator>/)?.[1] ?? ""),
      application: stripTags(
        app.match(/<Application>([\s\S]*?)<\/Application>/)?.[1] ?? "",
      ),
    },
    formula_calls: formulaCalls,
    sheet: chosen.name,
  };
}
function parseOds(buffer: Buffer, sheetName?: string): ParsedTable {
  const entries = readZip(buffer);
  const content =
    entries.find((e) => e.name === "content.xml")?.data.toString("utf-8") ?? "";
  const tables = [
    ...content.matchAll(
      /<table:table[^>]*table:name="([^"]+)"[^>]*>([\s\S]*?)<\/table:table>/g,
    ),
  ];
  const chosen = sheetName
    ? tables.find((t) => decodeXml(t[1]!) === sheetName)
    : tables[0];
  if (!chosen) throw new Error(sheetName ? `sheet not found: ${sheetName}` : "no tables");
  const formulaCalls: string[] = [];
  const allRows: Array<Array<string | null>> = [];
  for (const row of chosen[2]!.matchAll(
    /<table:table-row([^>]*)>([\s\S]*?)<\/table:table-row>/g,
  )) {
    const repeatRows = Math.min(
      1000,
      Number(row[1]!.match(/table:number-rows-repeated="(\d+)"/)?.[1] ?? 1),
    );
    const cells: Array<string | null> = [];
    for (const cell of row[2]!.matchAll(
      /<table:table-cell([^>]*)>([\s\S]*?)<\/table:table-cell>|<table:table-cell([^>]*)\/>/g,
    )) {
      const attrs = cell[1] ?? cell[3] ?? "";
      const repeat = Math.min(
        1000,
        Number(attrs.match(/table:number-columns-repeated="(\d+)"/)?.[1] ?? 1),
      );
      const formula = attrs.match(/table:formula="([^"]+)"/)?.[1];
      if (formula && /\b(RAND|RANDBETWEEN|NORMINV)\b/i.test(formula))
        formulaCalls.push(decodeXml(formula).slice(0, 120));
      const value =
        attrs.match(/office:value="([^"]+)"/)?.[1] ?? (cell[2] ? stripTags(cell[2]) : "");
      for (let i = 0; i < repeat; i++) cells.push(value === "" ? null : decodeXml(value));
    }
    for (let i = 0; i < repeatRows; i++) allRows.push([...cells]);
    if (allRows.length > 1000000) break;
  }
  const width = Math.max(0, ...allRows.map((r) => r.length));
  const normalised = allRows.map((r) =>
    Array.from({ length: width }, (_, i) => r[i] ?? null),
  );
  return {
    headers: (normalised[0] ?? []).map((v, i) => v || `column_${i + 1}`),
    rows: normalised.slice(1),
    warnings: [],
    metadata: { sheets: tables.map((t) => decodeXml(t[1]!)).join(", ") },
    formula_calls: formulaCalls,
    sheet: decodeXml(chosen[1]!),
  };
}
function parseNpy(buffer: Buffer): { values: number[]; shape: number[] } {
  if (buffer.subarray(0, 6).toString("latin1") !== "\x93NUMPY")
    throw new Error("invalid NPY magic");
  const major = buffer[6]!;
  const headerLen = major === 1 ? buffer.readUInt16LE(8) : buffer.readUInt32LE(8);
  const headerStart = major === 1 ? 10 : 12;
  const header = buffer.subarray(headerStart, headerStart + headerLen).toString("latin1");
  const descr = header.match(/'descr':\s*'([^']+)'/)?.[1] ?? "<f8";
  const fortran = /'fortran_order':\s*True/.test(header);
  const shapeText = header.match(/'shape':\s*\(([^)]*)\)/)?.[1] ?? "";
  const shape = shapeText
    .split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .map(Number);
  const count = shape.length ? shape.reduce((a, b) => a * b, 1) : 1;
  if (count > 10000000) throw new Error("NPY element count exceeds limit");
  const data = buffer.subarray(headerStart + headerLen);
  const read = (offset: number): number => {
    switch (descr) {
      case "<f8":
      case "|f8":
        return data.readDoubleLE(offset * 8);
      case "<f4":
        return data.readFloatLE(offset * 4);
      case "<i8":
        return Number(data.readBigInt64LE(offset * 8));
      case "<u8":
        return Number(data.readBigUInt64LE(offset * 8));
      case "<i4":
        return data.readInt32LE(offset * 4);
      case "<u4":
        return data.readUInt32LE(offset * 4);
      case "<i2":
        return data.readInt16LE(offset * 2);
      case "<u2":
        return data.readUInt16LE(offset * 2);
      case "|i1":
        return data.readInt8(offset);
      case "|u1":
      case "|b1":
        return data.readUInt8(offset);
      default:
        throw new Error(`unsupported NPY dtype: ${descr}`);
    }
  };
  const raw = Array.from({ length: count }, (_, i) => read(i));
  if (fortran && shape.length === 2) {
    const [rows, cols] = shape as [number, number];
    const out = new Array<number>(count);
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) out[r * cols + c] = raw[c * rows + r]!;
    return { values: out, shape };
  }
  return { values: raw, shape };
}
function tableFromMatrix(values: number[], shape: number[], name = "value"): ParsedTable {
  if (shape.length <= 1)
    return {
      headers: [name],
      rows: values.map((v) => [String(v)]),
      warnings: [],
      metadata: { shape: shape.join("x") },
      formula_calls: [],
    };
  const rowsCount = shape[0]!;
  const cols = shape[1]!;
  return {
    headers: Array.from({ length: cols }, (_, i) => `column_${i + 1}`),
    rows: Array.from({ length: rowsCount }, (_, r) =>
      Array.from({ length: cols }, (_, c) => String(values[r * cols + c])),
    ),
    warnings: [],
    metadata: { shape: shape.join("x") },
    formula_calls: [],
  };
}
function snappyDecompress(input: Buffer, expected: number): Buffer {
  let pos = 0;
  let length = 0;
  let shift = 0;
  while (pos < input.length) {
    const b = input[pos++]!;
    length |= (b & 0x7f) << shift;
    shift += 7;
    if (!(b & 0x80)) break;
  }
  if (length !== expected) throw new Error("snappy length mismatch");
  const out = Buffer.alloc(length);
  let outPos = 0;
  while (pos < input.length) {
    const tag = input[pos++]!;
    const kind = tag & 3;
    if (kind === 0) {
      let len = tag >> 2;
      if (len >= 60) {
        const bytes = len - 59;
        len = 0;
        for (let i = 0; i < bytes; i++) len |= input[pos++]! << (8 * i);
      }
      len += 1;
      input.copy(out, outPos, pos, pos + len);
      pos += len;
      outPos += len;
    } else {
      let len: number;
      let offset: number;
      if (kind === 1) {
        len = ((tag >> 2) & 7) + 4;
        offset = ((tag & 0xe0) << 3) | input[pos++]!;
      } else if (kind === 2) {
        len = (tag >> 2) + 1;
        offset = input.readUInt16LE(pos);
        pos += 2;
      } else {
        len = (tag >> 2) + 1;
        offset = input.readUInt32LE(pos);
        pos += 4;
      }
      if (!offset || offset > outPos) throw new Error("invalid snappy offset");
      for (let i = 0; i < len; i++) {
        out[outPos] = out[outPos - offset]!;
        outPos++;
      }
    }
  }
  if (outPos !== length) throw new Error("snappy output truncated");
  return out;
}
type ThriftValue =
  number | bigint | string | boolean | Buffer | ThriftValue[] | Map<number, ThriftValue>;
function parseThriftCompact(
  buffer: Buffer,
  offset: number,
): { value: Map<number, ThriftValue>; next: number } {
  let pos = offset;
  const readVarint = (): bigint => {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const b = buffer[pos++]!;
      result |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
      shift += 7n;
      if (shift > 70n) throw new Error("thrift varint too long");
    }
  };
  const zigzag = (v: bigint): bigint => (v >> 1n) ^ -(v & 1n);
  const readValue = (type: number): ThriftValue => {
    switch (type) {
      case 1:
        return true;
      case 2:
        return false;
      case 3:
        return buffer.readInt8(pos++);
      case 4:
        return Number(zigzag(readVarint()));
      case 5:
      case 6:
        return zigzag(readVarint());
      case 7: {
        const v = buffer.readDoubleBE(pos);
        pos += 8;
        return v;
      }
      case 8: {
        const len = Number(readVarint());
        if (len < 0 || pos + len > buffer.length)
          throw new Error("thrift binary exceeds buffer");
        const bytes = buffer.subarray(pos, pos + len);
        pos += len;
        return Buffer.from(bytes);
      }
      case 9:
      case 10: {
        const header = buffer[pos++]!;
        let size = header >> 4;
        const elemType = header & 15;
        if (size === 15) size = Number(readVarint());
        if (size > 1000000) throw new Error("thrift list too large");
        return Array.from({ length: size }, () => readValue(elemType));
      }
      case 11: {
        const size = Number(readVarint());
        if (size === 0) return [];
        const types = buffer[pos++]!;
        const keyType = types >> 4;
        const valueType = types & 15;
        const out: ThriftValue[] = [];
        for (let i = 0; i < size; i++) {
          out.push(readValue(keyType));
          out.push(readValue(valueType));
        }
        return out;
      }
      case 12:
        return readStruct();
      default:
        throw new Error(`unsupported thrift type ${type}`);
    }
  };
  const readStruct = (): Map<number, ThriftValue> => {
    const out = new Map<number, ThriftValue>();
    let lastId = 0;
    for (;;) {
      const header = buffer[pos++]!;
      if (header === 0) break;
      const delta = header >> 4;
      const type = header & 15;
      let fieldId: number;
      if (delta === 0) {
        fieldId = buffer.readInt16BE(pos);
        pos += 2;
      } else fieldId = lastId + delta;
      lastId = fieldId;
      out.set(fieldId, type === 1 || type === 2 ? type === 1 : readValue(type));
    }
    return out;
  };
  const value = readStruct();
  return { value, next: pos };
}
function thriftString(v: ThriftValue | undefined): string {
  return Buffer.isBuffer(v) ? v.toString("utf-8") : String(v ?? "");
}
function thriftNumber(v: ThriftValue | undefined): number {
  return typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : 0;
}
function decodeRleBitPacked(
  buffer: Buffer,
  bitWidth: number,
  count: number,
  withLength: boolean,
): number[] {
  let pos = 0;
  let end = buffer.length;
  if (withLength) {
    end = 4 + buffer.readUInt32LE(0);
    pos = 4;
  }
  const out: number[] = [];
  const readVarint = (): number => {
    let result = 0;
    let shift = 0;
    for (;;) {
      const b = buffer[pos++]!;
      result |= (b & 0x7f) << shift;
      if (!(b & 0x80)) return result;
      shift += 7;
    }
  };
  while (out.length < count && pos < end) {
    const header = readVarint();
    if ((header & 1) === 0) {
      const runs = header >> 1;
      const byteWidth = Math.ceil(bitWidth / 8);
      let value = 0;
      for (let i = 0; i < byteWidth; i++) value |= buffer[pos++]! << (8 * i);
      for (let i = 0; i < runs && out.length < count; i++) out.push(value);
    } else {
      const groups = header >> 1;
      const total = groups * 8;
      let bitPos = 0;
      const bytesNeeded = Math.ceil((total * bitWidth) / 8);
      const chunk = buffer.subarray(pos, pos + bytesNeeded);
      pos += bytesNeeded;
      for (let i = 0; i < total && out.length < count; i++) {
        let value = 0;
        for (let b = 0; b < bitWidth; b++) {
          const p = bitPos + b;
          if ((chunk[p >> 3]! >> (p & 7)) & 1) value |= 1 << b;
        }
        bitPos += bitWidth;
        out.push(value);
      }
    }
  }
  return out;
}
function parseParquet(buffer: Buffer): ParsedTable {
  if (buffer.length < 12 || buffer.subarray(buffer.length - 4).toString() !== "PAR1")
    throw new Error("invalid Parquet footer");
  const footerLen = buffer.readUInt32LE(buffer.length - 8);
  if (footerLen > buffer.length - 8) throw new Error("Parquet footer exceeds file");
  const footerStart = buffer.length - 8 - footerLen;
  const meta = parseThriftCompact(buffer, footerStart).value;
  const schema = meta.get(2) as Array<Map<number, ThriftValue>>;
  const rowGroups = meta.get(4) as Array<Map<number, ThriftValue>>;
  const leaves = schema.slice(1).filter((e) => e.has(1));
  const columns: Array<Array<string | null>> = leaves.map(() => []);
  const warnings: string[] = [];
  for (const group of rowGroups ?? []) {
    const chunks = group.get(1) as Array<Map<number, ThriftValue>>;
    const groupRows = thriftNumber(group.get(3));
    chunks.forEach((chunk, colIndex) => {
      const leaf = leaves[colIndex]!;
      const type = thriftNumber(leaf.get(1));
      const repetition = thriftNumber(leaf.get(3));
      const metaData = chunk.get(3) as Map<number, ThriftValue>;
      const codec = thriftNumber(metaData.get(4));
      const numValues = thriftNumber(metaData.get(5));
      const totalCompressed = thriftNumber(metaData.get(7));
      const dictOffset = metaData.has(11) ? thriftNumber(metaData.get(11)) : undefined;
      const dataOffset = thriftNumber(metaData.get(9));
      let pos = Math.min(dictOffset ?? dataOffset, dataOffset);
      const end = pos + totalCompressed;
      let dictionary: Array<string | null> = [];
      const values: Array<string | null> = [];
      while (pos < end && values.length < groupRows) {
        const page = parseThriftCompact(buffer, pos);
        const header = page.value;
        const pageType = thriftNumber(header.get(1));
        const uncompressedSize = thriftNumber(header.get(2));
        const compressedSize = thriftNumber(header.get(3));
        let pageData = buffer.subarray(page.next, page.next + compressedSize);
        pos = page.next + compressedSize;
        if (codec === 1) pageData = snappyDecompress(pageData, uncompressedSize);
        else if (codec === 2) pageData = zlib.gunzipSync(pageData);
        else if (codec !== 0)
          throw new Error(
            `unsupported Parquet codec ${codec}; export uncompressed, snappy or gzip Parquet`,
          );
        const readPlain = (data: Buffer, count: number): Array<string | null> => {
          const out: Array<string | null> = [];
          let p = 0;
          for (let i = 0; i < count; i++) {
            if (type === 0) {
              out.push(String((data[p >> 3]! >> (p & 7)) & 1));
              p++;
            } else if (type === 1) {
              out.push(String(data.readInt32LE(p)));
              p += 4;
            } else if (type === 2) {
              out.push(String(data.readBigInt64LE(p)));
              p += 8;
            } else if (type === 3) {
              throw new Error(
                "Parquet INT96 columns are not supported; export as timestamp or string",
              );
            } else if (type === 4) {
              out.push(String(data.readFloatLE(p)));
              p += 4;
            } else if (type === 5) {
              out.push(String(data.readDoubleLE(p)));
              p += 8;
            } else if (type === 6) {
              const len = data.readUInt32LE(p);
              p += 4;
              out.push(data.subarray(p, p + len).toString("utf-8"));
              p += len;
            } else if (type === 7) {
              const len = thriftNumber(leaf.get(2));
              out.push(data.subarray(p, p + len).toString("utf-8"));
              p += len;
            } else throw new Error(`unsupported Parquet physical type ${type}`);
          }
          return out;
        };
        if (pageType === 2) {
          const dictHeader = header.get(7) as Map<number, ThriftValue>;
          dictionary = readPlain(pageData, thriftNumber(dictHeader.get(1)));
          continue;
        }
        if (pageType !== 0)
          throw new Error("Parquet data page v2 is not supported; export data page v1");
        const dataHeader = header.get(5) as Map<number, ThriftValue>;
        const pageValues = thriftNumber(dataHeader.get(1));
        const encoding = thriftNumber(dataHeader.get(2));
        let offset = 0;
        let defLevels: number[] = Array.from({ length: pageValues }, () => 1);
        if (repetition === 1) {
          const len = pageData.readUInt32LE(0);
          defLevels = decodeRleBitPacked(
            pageData.subarray(0, 4 + len),
            1,
            pageValues,
            true,
          );
          offset = 4 + len;
        }
        const present = defLevels.filter((v) => v > 0).length;
        let presentValues: Array<string | null>;
        if (encoding === 0) presentValues = readPlain(pageData.subarray(offset), present);
        else if (encoding === 2 || encoding === 8) {
          const bitWidth = pageData[offset]!;
          const indices = decodeRleBitPacked(
            pageData.subarray(offset + 1),
            bitWidth,
            present,
            false,
          );
          presentValues = indices.map((i) => dictionary[i] ?? null);
        } else throw new Error(`unsupported Parquet encoding ${encoding}`);
        let presentIndex = 0;
        for (const level of defLevels)
          values.push(level > 0 ? presentValues[presentIndex++]! : null);
        void numValues;
      }
      columns[colIndex]!.push(...values.slice(0, groupRows));
    });
  }
  const headers = leaves.map((leaf, i) => thriftString(leaf.get(4)) || `column_${i + 1}`);
  const rowCount = Math.max(0, ...columns.map((c) => c.length));
  return {
    headers,
    rows: Array.from({ length: rowCount }, (_, r) => columns.map((c) => c[r] ?? null)),
    warnings,
    metadata: { created_by: thriftString(meta.get(6)) },
    formula_calls: [],
  };
}
function parseSequence(text: string, format: string): ParsedTable {
  const rows: Array<Array<string | null>> = [];
  if (format === "fasta") {
    let id = "";
    let seq = "";
    const flush = (): void => {
      if (!id) return;
      const gc = seq.length
        ? [...seq].filter((c) => /[GCgc]/.test(c)).length / seq.length
        : 0;
      rows.push([id, String(seq.length), String(gc), seq]);
    };
    for (const line of text.split(/\r?\n/)) {
      if (line.startsWith(">")) {
        flush();
        id = line.slice(1).trim().split(/\s+/)[0] ?? "";
        seq = "";
      } else seq += line.trim();
    }
    flush();
    return {
      headers: ["id", "length", "gc_content", "sequence"],
      rows,
      warnings: [],
      metadata: {},
      formula_calls: [],
    };
  }
  const lines = text.split(/\r?\n/).filter((l) => l.length);
  for (let i = 0; i + 3 < lines.length; i += 4) {
    const id = lines[i]!.replace(/^@/, "").split(/\s+/)[0] ?? "";
    const seq = lines[i + 1]!;
    const qual = lines[i + 3]!;
    const meanQual = qual.length
      ? [...qual].reduce((a, c) => a + c.charCodeAt(0) - 33, 0) / qual.length
      : 0;
    const gc = seq.length
      ? [...seq].filter((c) => /[GCgc]/.test(c)).length / seq.length
      : 0;
    rows.push([id, String(seq.length), String(gc), String(meanQual), seq, qual]);
  }
  return {
    headers: ["id", "length", "gc_content", "mean_quality", "sequence", "quality"],
    rows,
    warnings: [],
    metadata: {},
    formula_calls: [],
  };
}
function parseBioTable(text: string, format: string): ParsedTable {
  const lines = text.split(/\r?\n/).filter((l) => l.trim() && !l.startsWith("##"));
  if (format === "vcf") {
    const header = lines
      .find((l) => l.startsWith("#CHROM"))
      ?.replace(/^#/, "")
      .split("\t");
    const rows = lines
      .filter((l) => !l.startsWith("#"))
      .map((l) => {
        const f = l.split("\t");
        const info = Object.fromEntries(
          (f[7] ?? "").split(";").map((part) => {
            const [k, v] = part.split("=");
            return [k, v ?? "1"];
          }),
        );
        return [
          f[0] ?? null,
          f[1] ?? null,
          f[3] ?? null,
          f[4] ?? null,
          f[5] ?? null,
          f[6] ?? null,
          info.DP ?? null,
          info.AF ?? null,
        ];
      });
    void header;
    return {
      headers: [
        "chrom",
        "pos",
        "ref",
        "alt",
        "qual",
        "filter",
        "depth",
        "allele_frequency",
      ],
      rows,
      warnings: [],
      metadata: {},
      formula_calls: [],
    };
  }
  if (format === "bed") {
    return {
      headers: ["chrom", "start", "end", "name", "score", "strand"],
      rows: lines.map((l) => {
        const f = l.split(/\t|\s+/);
        return [
          f[0] ?? null,
          f[1] ?? null,
          f[2] ?? null,
          f[3] ?? null,
          f[4] ?? null,
          f[5] ?? null,
        ];
      }),
      warnings: [],
      metadata: {},
      formula_calls: [],
    };
  }
  return {
    headers: ["seqid", "source", "type", "start", "end", "score", "strand", "phase"],
    rows: lines.map((l) => {
      const f = l.split("\t");
      return f.slice(0, 8).map((v) => (v === "." ? null : v));
    }),
    warnings: [],
    metadata: {},
    formula_calls: [],
  };
}
function parseXmlTable(text: string): ParsedTable {
  if (/<!DOCTYPE|<!ENTITY/i.test(text))
    throw new Error("XML document type and entities are not accepted");
  const rowMatches = [
    ...text.matchAll(/<(?:row|record|item)[^>]*>([\s\S]*?)<\/(?:row|record|item)>/gi),
  ];
  if (!rowMatches.length) throw new Error("no row, record or item elements found in XML");
  const objects = rowMatches.map((row) => {
    const obj: Record<string, unknown> = {};
    for (const cell of row[1]!.matchAll(/<([A-Za-z_][\w.-]*)[^>]*>([^<]*)<\/\1>/g))
      obj[cell[1]!] = decodeXml(cell[2]!);
    return obj;
  });
  return rowsFromObjects(objects);
}
export function parseDatasetBuffer(
  buffer: Buffer,
  format: string,
  config: IntegrityDatasetConfig,
): ParsedTable {
  if (format === "xlsx") return parseXlsx(buffer, config.sheet);
  if (format === "ods") return parseOds(buffer, config.sheet);
  if (format === "parquet") return parseParquet(buffer);
  if (format === "npy") {
    const parsed = parseNpy(buffer);
    return tableFromMatrix(parsed.values, parsed.shape);
  }
  if (format === "npz") {
    const entries = readZip(buffer).filter((e) => e.name.endsWith(".npy"));
    if (!entries.length) throw new Error("NPZ contains no .npy arrays");
    const arrays = entries.map((e) => ({
      name: e.name.replace(/\.npy$/, ""),
      ...parseNpy(e.data),
    }));
    if (arrays.length === 1)
      return tableFromMatrix(arrays[0]!.values, arrays[0]!.shape, arrays[0]!.name);
    const n = Math.max(...arrays.map((a) => a.values.length));
    return {
      headers: arrays.map((a) => a.name),
      rows: Array.from({ length: n }, (_, i) =>
        arrays.map((a) => (a.values[i] === undefined ? null : String(a.values[i]))),
      ),
      warnings: [],
      metadata: { arrays: arrays.map((a) => a.name).join(", ") },
      formula_calls: [],
    };
  }
  const text = buffer.toString("utf-8");
  if (format === "json" || format === "json_lines")
    return parseJson(text, format === "json_lines");
  if (format === "yaml") {
    const aliases = (text.match(/(^|\s)\*[A-Za-z0-9_-]+/g) ?? []).length;
    if (aliases > 100) throw new Error("YAML alias count exceeds limit");
    const value = yaml.load(text) as unknown;
    if (!checkDepth(value)) throw new Error("YAML nesting exceeds 64 levels");
    return parseJson(JSON.stringify(value), false);
  }
  if (format === "xml") return parseXmlTable(text);
  if (format === "fasta" || format === "fastq") return parseSequence(text, format);
  if (["vcf", "bed", "gff3", "gtf"].includes(format)) return parseBioTable(text, format);
  return parseDelimitedText(text, format);
}
export function parseNumeric(raw: string | null): number | null {
  if (raw === null) return null;
  let text = raw.trim();
  if (!text || /^(na|n\/a|null|nan|none|\.|-|missing)$/i.test(text)) return null;
  const percent = text.endsWith("%");
  if (percent) text = text.slice(0, -1).trim();
  if (/^-?\d+(?:[.,]\d+)?(?:\*\*?|†|‡|[a-z])$/i.test(text))
    text = text.replace(/(?:\*\*?|†|‡|[a-z])$/i, "");
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?$/.test(text)) text = text.replace(/,/g, "");
  else if (/^-?\d+,\d+$/.test(text)) text = text.replace(",", ".");
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}
function inferType(
  name: string,
  raw: Array<string | null>,
  numeric: Array<number | null>,
  declared?: ColumnType,
): ColumnType {
  if (declared) return declared;
  if (/(^id$|_id$|identifier|sample|barcode)/i.test(name)) return "identifier";
  const present = raw.filter((v) => v !== null && v !== "");
  const numericPresent = numeric.filter((v) => v !== null) as number[];
  if (present.length && numericPresent.length / present.length < 0.8) {
    if (present.every((v) => /^\d{4}-\d{2}-\d{2}/.test(v!))) return "date";
    return "categorical";
  }
  if (numericPresent.length && numericPresent.every((v) => v === 0 || v === 1))
    return "binary";
  if (
    numericPresent.length &&
    numericPresent.every((v) => Number.isInteger(v) && v >= 0) &&
    /(count|reads|depth|n_|_n$)/i.test(name)
  )
    return "count";
  if (numericPresent.length && numericPresent.every((v) => Number.isInteger(v)))
    return "integer";
  if (/percent|pct/i.test(name)) return "percentage";
  if (/proportion|fraction|frequency/i.test(name)) return "proportion";
  return "continuous";
}
export function buildTable(
  id: string,
  filePath: string,
  format: string,
  parsed: ParsedTable,
  config: IntegrityDatasetConfig,
  origin: DeclaredOrigin,
  limits: { maximum_rows: number; maximum_columns: number },
  fileHash: string,
): InternalTable {
  const warnings = [...parsed.warnings];
  let headers = parsed.headers;
  let rows = parsed.rows;
  if (headers.length > limits.maximum_columns) {
    warnings.push(
      `column limit ${limits.maximum_columns} hit; ${headers.length - limits.maximum_columns} column(s) skipped`,
    );
    headers = headers.slice(0, limits.maximum_columns);
    rows = rows.map((r) => r.slice(0, limits.maximum_columns));
  }
  const include = config.columns?.include;
  const exclude = new Set(config.columns?.exclude ?? []);
  const selected = headers
    .map((h, i) => ({ h, i }))
    .filter(({ h }) => (!include || include.includes(h)) && !exclude.has(h));
  let sampled = false;
  let rowIndexes = rows.map((_, i) => i);
  if (rows.length > limits.maximum_rows) {
    sampled = true;
    warnings.push(
      `row limit ${limits.maximum_rows} hit; deterministic hash sample of ${limits.maximum_rows} from ${rows.length} rows used`,
    );
    rowIndexes = rowIndexes
      .map((i) => ({
        i,
        hash: crypto.createHash("sha256").update(`${fileHash}:${i}`).digest("hex"),
      }))
      .sort((a, b) => a.hash.localeCompare(b.hash))
      .slice(0, limits.maximum_rows)
      .map((x) => x.i)
      .sort((a, b) => a - b);
  }
  const columns: TableColumn[] = selected.map(({ h, i }) => {
    const raw = rowIndexes.map((r) => rows[r]?.[i] ?? null);
    const numeric = raw.map(parseNumeric);
    return {
      name: h,
      values: raw.map((v, j) => numeric[j] ?? v),
      raw,
      numeric,
      decimal_places: raw.map((v) => (v === null ? null : decimalPlaces(v))),
      inferred_type: inferType(h, raw, numeric, config.column_rules?.[h]?.type),
    };
  });
  // Low-cardinality categorical columns from the file, selected or not, so
  // group subsequences can be searched without splitting by unique IDs.
  const groupColumns: TableColumn[] = [];
  headers.forEach((h, i) => {
    if (groupColumns.length >= 4) return;
    const raw = rowIndexes.map((r) => rows[r]?.[i] ?? null);
    const present = raw.filter((v) => v !== null && v !== "") as string[];
    if (present.length < 8) return;
    const counts = new Map<string, number>();
    present.forEach((v) => counts.set(v, (counts.get(v) ?? 0) + 1));
    if (counts.size < 2 || counts.size > 12) return;
    if (counts.size > present.length / 3) return;
    if ([...counts.values()].some((c) => c < 4)) return;
    const numeric = raw.map(parseNumeric);
    groupColumns.push({
      name: h,
      values: raw.map((v, j) => numeric[j] ?? v),
      raw,
      numeric,
      decimal_places: raw.map((v) => (v === null ? null : decimalPlaces(v))),
      inferred_type: inferType(h, raw, numeric, config.column_rules?.[h]?.type),
    });
  });
  return {
    id,
    path: filePath.split(path.sep).join("/"),
    format,
    sheet: parsed.sheet,
    columns,
    file_columns: headers.length,
    group_columns: groupColumns,
    row_count: rowIndexes.length,
    warnings: warnings.map(redactSecrets),
    metadata: Object.fromEntries(
      Object.entries(parsed.metadata).map(([k, v]) => [k, redactSecrets(v)]),
    ),
    formula_calls: parsed.formula_calls,
    declared_origin: origin,
    config,
    sampled,
    values_used: columns.reduce(
      (sum, c) => sum + c.numeric.filter((v) => v !== null).length,
      0,
    ),
  };
}
