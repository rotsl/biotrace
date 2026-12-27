import * as crypto from "node:crypto";
import * as zlib from "node:zlib";
import type {
  DeclaredOrigin,
  ExtractedPoint,
  FigureResult,
  IntegrityFigureConfig,
  InternalTable,
} from "./types";
import { median } from "./stats";

export interface OcrAdapter {
  readTickLabels(image: {
    width: number;
    height: number;
    rgba: Uint8Array;
  }): Promise<Array<{ text: string; x: number; y: number }>>;
}
interface Raster {
  width: number;
  height: number;
  rgba: Uint8Array;
  metadata: Record<string, string>;
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
export function decodePng(buffer: Buffer, maxPixels: number): Raster {
  if (buffer.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a")
    throw new Error("invalid PNG signature");
  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 8;
  let colorType = 6;
  let interlace = 0;
  const idat: Buffer[] = [];
  const palette: number[][] = [];
  const metadata: Record<string, string> = {};
  while (pos + 12 <= buffer.length) {
    const len = buffer.readUInt32BE(pos);
    const type = buffer.subarray(pos + 4, pos + 8).toString("ascii");
    const data = buffer.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
      if (width * height > maxPixels) throw new Error("figure pixel limit hit");
    } else if (type === "PLTE") {
      for (let i = 0; i + 2 < data.length; i += 3)
        palette.push([data[i]!, data[i + 1]!, data[i + 2]!]);
    } else if (type === "IDAT") idat.push(Buffer.from(data));
    else if (type === "tEXt" || type === "iTXt") {
      const zero = data.indexOf(0);
      if (zero > 0)
        metadata[data.subarray(0, zero).toString("latin1")] = data
          .subarray(zero + 1)
          .toString("latin1")
          .slice(0, 200);
    }
    pos += 12 + len;
    if (type === "IEND") break;
  }
  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : 4;
  if (![8, 16].includes(bitDepth))
    throw new Error(`unsupported PNG bit depth ${bitDepth}`);
  const bytesPerChannel = bitDepth / 8;
  const raw = zlib.inflateSync(Buffer.concat(idat), {
    maxOutputLength: (width * channels * bytesPerChannel + 1) * height * 2,
  });
  const rgba = new Uint8Array(width * height * 4);
  const passes =
    interlace === 1
      ? [
          [0, 0, 8, 8],
          [4, 0, 8, 8],
          [0, 4, 4, 8],
          [2, 0, 4, 4],
          [0, 2, 2, 4],
          [1, 0, 2, 2],
          [0, 1, 1, 2],
        ]
      : [[0, 0, 1, 1]];
  let offset = 0;
  for (const [x0, y0, dx, dy] of passes as Array<[number, number, number, number]>) {
    const passWidth = Math.max(0, Math.ceil((width - x0) / dx));
    const passHeight = Math.max(0, Math.ceil((height - y0) / dy));
    if (!passWidth || !passHeight) continue;
    const bpp = channels * bytesPerChannel;
    const stride = passWidth * bpp;
    let previous = Buffer.alloc(stride);
    for (let row = 0; row < passHeight; row++) {
      const filter = raw[offset++]!;
      const line = Buffer.from(raw.subarray(offset, offset + stride));
      offset += stride;
      for (let i = 0; i < stride; i++) {
        const left = i >= bpp ? line[i - bpp]! : 0;
        const up = previous[i]!;
        const upLeft = i >= bpp ? previous[i - bpp]! : 0;
        if (filter === 1) line[i] = (line[i]! + left) & 255;
        else if (filter === 2) line[i] = (line[i]! + up) & 255;
        else if (filter === 3) line[i] = (line[i]! + Math.floor((left + up) / 2)) & 255;
        else if (filter === 4) line[i] = (line[i]! + paeth(left, up, upLeft)) & 255;
      }
      previous = line;
      const y = y0 + row * dy;
      for (let col = 0; col < passWidth; col++) {
        const x = x0 + col * dx;
        const src = col * bpp;
        const dst = (y * width + x) * 4;
        const sample = (channel: number): number =>
          line[src + channel * bytesPerChannel]!;
        if (colorType === 0) {
          rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = sample(0);
          rgba[dst + 3] = 255;
        } else if (colorType === 3) {
          const colour = palette[sample(0)] ?? [0, 0, 0];
          rgba[dst] = colour[0]!;
          rgba[dst + 1] = colour[1]!;
          rgba[dst + 2] = colour[2]!;
          rgba[dst + 3] = 255;
        } else if (colorType === 4) {
          rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = sample(0);
          rgba[dst + 3] = sample(1);
        } else {
          rgba[dst] = sample(0);
          rgba[dst + 1] = sample(1);
          rgba[dst + 2] = sample(2);
          rgba[dst + 3] = channels === 4 ? sample(3) : 255;
        }
      }
    }
  }
  return { width, height, rgba, metadata };
}
export function decodeTiff(buffer: Buffer, maxPixels: number): Raster {
  const little = buffer.subarray(0, 2).toString() === "II";
  const u16 = (o: number): number =>
    little ? buffer.readUInt16LE(o) : buffer.readUInt16BE(o);
  const u32 = (o: number): number =>
    little ? buffer.readUInt32LE(o) : buffer.readUInt32BE(o);
  if (u16(2) !== 42) throw new Error("invalid TIFF header");
  const ifd = u32(4);
  const count = u16(ifd);
  const tags = new Map<number, number[]>();
  for (let i = 0; i < count; i++) {
    const entry = ifd + 2 + i * 12;
    const tag = u16(entry);
    const type = u16(entry + 2);
    const n = u32(entry + 4);
    const typeSize = type === 3 ? 2 : type === 4 ? 4 : 1;
    const valueOffset = n * typeSize <= 4 ? entry + 8 : u32(entry + 8);
    const values: number[] = [];
    for (let j = 0; j < Math.min(n, 10000); j++) {
      if (type === 3) values.push(u16(valueOffset + j * 2));
      else if (type === 4) values.push(u32(valueOffset + j * 4));
      else values.push(buffer[valueOffset + j]!);
    }
    tags.set(tag, values);
  }
  const width = tags.get(256)?.[0] ?? 0;
  const height = tags.get(257)?.[0] ?? 0;
  if (!width || !height || width * height > maxPixels)
    throw new Error("TIFF dimensions are missing or above the pixel limit");
  const bits = tags.get(258)?.[0] ?? 8;
  const compression = tags.get(259)?.[0] ?? 1;
  const photometric = tags.get(262)?.[0] ?? 2;
  const stripOffsets = tags.get(273) ?? [];
  const samples = tags.get(277)?.[0] ?? 1;
  const rowsPerStrip = tags.get(278)?.[0] ?? height;
  const stripBytes = tags.get(279) ?? [];
  const rgba = new Uint8Array(width * height * 4);
  stripOffsets.forEach((stripOffset, strip) => {
    let data = buffer.subarray(stripOffset, stripOffset + (stripBytes[strip] ?? 0));
    if (compression === 32773) {
      const out: number[] = [];
      for (let i = 0; i < data.length;) {
        const header = data.readInt8(i++);
        if (header >= 0) {
          for (let j = 0; j <= header; j++) out.push(data[i++]!);
        } else if (header !== -128) {
          const value = data[i++]!;
          for (let j = 0; j < -header + 1; j++) out.push(value);
        }
      }
      data = Buffer.from(out);
    } else if (compression !== 1)
      throw new Error(`unsupported TIFF compression ${compression}`);
    const startRow = strip * rowsPerStrip;
    const rows = Math.min(rowsPerStrip, height - startRow);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < width; x++) {
        const src = (y * width + x) * samples * (bits / 8);
        const dst = ((startRow + y) * width + x) * 4;
        const sample = (c: number): number => data[src + c * (bits / 8)] ?? 0;
        if (samples >= 3) {
          rgba[dst] = sample(0);
          rgba[dst + 1] = sample(1);
          rgba[dst + 2] = sample(2);
          rgba[dst + 3] = samples >= 4 ? sample(3) : 255;
        } else {
          const grey = photometric === 0 ? 255 - sample(0) : sample(0);
          rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = grey;
          rgba[dst + 3] = 255;
        }
      }
    }
  });
  return { width, height, rgba, metadata: {} };
}
interface Huffman {
  codes: Map<string, number>;
  maxLen: number;
}
function buildHuffman(counts: number[], symbols: number[]): Huffman {
  const codes = new Map<string, number>();
  let code = 0;
  let index = 0;
  let maxLen = 0;
  counts.forEach((count, i) => {
    const len = i + 1;
    for (let j = 0; j < count; j++) {
      codes.set(`${len}:${code}`, symbols[index++]!);
      code++;
      maxLen = len;
    }
    code <<= 1;
  });
  return { codes, maxLen };
}
export function decodeJpeg(buffer: Buffer, maxPixels: number): Raster {
  let pos = 2;
  const quant: number[][] = [];
  const huffDc: Huffman[] = [];
  const huffAc: Huffman[] = [];
  let width = 0;
  let height = 0;
  interface Component {
    id: number;
    h: number;
    v: number;
    tq: number;
    dc: number;
    ac: number;
  }
  let components: Component[] = [];
  let restartInterval = 0;
  const metadata: Record<string, string> = {};
  while (pos + 4 <= buffer.length) {
    if (buffer[pos] !== 0xff) throw new Error("invalid JPEG marker");
    const marker = buffer[pos + 1]!;
    if (marker === 0xd9) break;
    const len = buffer.readUInt16BE(pos + 2);
    const data = buffer.subarray(pos + 4, pos + 2 + len);
    if (marker === 0xdb) {
      let p = 0;
      while (p < data.length) {
        const pq = data[p]! >> 4;
        const tq = data[p]! & 15;
        p++;
        const table: number[] = [];
        for (let i = 0; i < 64; i++) {
          table.push(pq ? data.readUInt16BE(p) : data[p]!);
          p += pq ? 2 : 1;
        }
        quant[tq] = table;
      }
    } else if (marker === 0xc4) {
      let p = 0;
      while (p < data.length) {
        const tc = data[p]! >> 4;
        const th = data[p]! & 15;
        p++;
        const counts = [...data.subarray(p, p + 16)];
        p += 16;
        const total = counts.reduce((a, b) => a + b, 0);
        const symbols = [...data.subarray(p, p + total)];
        p += total;
        if (tc === 0) huffDc[th] = buildHuffman(counts, symbols);
        else huffAc[th] = buildHuffman(counts, symbols);
      }
    } else if (marker === 0xc0 || marker === 0xc1) {
      height = data.readUInt16BE(1);
      width = data.readUInt16BE(3);
      if (width * height > maxPixels) throw new Error("figure pixel limit hit");
      const n = data[5]!;
      components = Array.from({ length: n }, (_, i) => ({
        id: data[6 + i * 3]!,
        h: data[7 + i * 3]! >> 4,
        v: data[7 + i * 3]! & 15,
        tq: data[8 + i * 3]!,
        dc: 0,
        ac: 0,
      }));
    } else if (marker === 0xdd) restartInterval = data.readUInt16BE(0);
    else if (marker >= 0xe0 && marker <= 0xef)
      metadata[`jpeg_app${marker - 0xe0}`] = data
        .toString("latin1")
        .replace(/[^\x20-\x7e]/g, "")
        .slice(0, 120);
    else if (marker === 0xda) {
      const n = data[0]!;
      for (let i = 0; i < n; i++) {
        const comp = components.find((c) => c.id === data[1 + i * 2]);
        if (comp) {
          comp.dc = data[2 + i * 2]! >> 4;
          comp.ac = data[2 + i * 2]! & 15;
        }
      }
      const scanStart = pos + 2 + len;
      return decodeJpegScan(
        buffer.subarray(scanStart),
        width,
        height,
        components,
        quant,
        huffDc,
        huffAc,
        restartInterval,
        metadata,
      );
    }
    pos += 2 + len;
  }
  throw new Error("JPEG scan not found");
}
function decodeJpegScan(
  scan: Buffer,
  width: number,
  height: number,
  components: Array<{
    id: number;
    h: number;
    v: number;
    tq: number;
    dc: number;
    ac: number;
  }>,
  quant: number[][],
  huffDc: Huffman[],
  huffAc: Huffman[],
  restartInterval: number,
  metadata: Record<string, string>,
): Raster {
  const bytes: number[] = [];
  for (let i = 0; i < scan.length; i++) {
    if (scan[i] === 0xff) {
      const next = scan[i + 1];
      if (next === 0) {
        bytes.push(0xff);
        i++;
      } else if (next !== undefined && next >= 0xd0 && next <= 0xd7) {
        bytes.push(-1);
        i++;
      } else break;
    } else bytes.push(scan[i]!);
  }
  let bytePos = 0;
  let bitBuffer = 0;
  let bitCount = 0;
  const nextBit = (): number => {
    if (!bitCount) {
      const b = bytes[bytePos++];
      if (b === undefined || b < 0) return 1;
      bitBuffer = b;
      bitCount = 8;
    }
    const bit = (bitBuffer >> 7) & 1;
    bitBuffer = (bitBuffer << 1) & 255;
    bitCount--;
    return bit;
  };
  const receive = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + nextBit();
    return v;
  };
  const decodeSymbol = (table: Huffman): number => {
    let code = 0;
    for (let len = 1; len <= table.maxLen; len++) {
      code = code * 2 + nextBit();
      const value = table.codes.get(`${len}:${code}`);
      if (value !== undefined) return value;
    }
    throw new Error("invalid JPEG Huffman code");
  };
  const extend = (v: number, n: number): number =>
    n && v < 2 ** (n - 1) ? v - (2 ** n - 1) : v;
  const zigzag = [
    0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41,
    34, 27, 20, 13, 6, 7, 14, 21, 28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30,
    37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
  ];
  const maxH = Math.max(...components.map((c) => c.h));
  const maxV = Math.max(...components.map((c) => c.v));
  const planes = components.map((c) => ({
    width: Math.ceil((width * c.h) / maxH / 8) * 8,
    height: Math.ceil((height * c.v) / maxV / 8) * 8,
    data: new Float64Array(
      Math.ceil((width * c.h) / maxH / 8) * 8 * Math.ceil((height * c.v) / maxV / 8) * 8,
    ),
  }));
  const dcPred = components.map(() => 0);
  const mcuX = Math.ceil(width / (8 * maxH));
  const mcuY = Math.ceil(height / (8 * maxV));
  let mcuCount = 0;
  const idct = (
    input: number[],
    out: Float64Array,
    planeWidth: number,
    ox: number,
    oy: number,
  ): void => {
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        let sum = 0;
        for (let v = 0; v < 8; v++) {
          for (let u = 0; u < 8; u++) {
            const cu = u === 0 ? Math.SQRT1_2 : 1;
            const cv = v === 0 ? Math.SQRT1_2 : 1;
            sum +=
              cu *
              cv *
              input[v * 8 + u]! *
              Math.cos(((2 * x + 1) * u * Math.PI) / 16) *
              Math.cos(((2 * y + 1) * v * Math.PI) / 16);
          }
        }
        out[(oy + y) * planeWidth + ox + x] = sum / 4 + 128;
      }
    }
  };
  for (let my = 0; my < mcuY; my++) {
    for (let mx = 0; mx < mcuX; mx++) {
      if (restartInterval && mcuCount && mcuCount % restartInterval === 0) {
        dcPred.fill(0);
        bitCount = 0;
        if (bytes[bytePos] === -1) bytePos++;
      }
      components.forEach((comp, ci) => {
        for (let by = 0; by < comp.v; by++) {
          for (let bx = 0; bx < comp.h; bx++) {
            const coeff = new Array<number>(64).fill(0);
            const dcSize = decodeSymbol(huffDc[comp.dc]!);
            dcPred[ci]! += dcSize ? extend(receive(dcSize), dcSize) : 0;
            coeff[0] = dcPred[ci]! * quant[comp.tq]![0]!;
            let k = 1;
            while (k < 64) {
              const symbol = decodeSymbol(huffAc[comp.ac]!);
              const run = symbol >> 4;
              const size = symbol & 15;
              if (!size) {
                if (run !== 15) break;
                k += 16;
              } else {
                k += run;
                if (k >= 64) break;
                coeff[zigzag[k]!] = extend(receive(size), size) * quant[comp.tq]![k]!;
                k++;
              }
            }
            const plane = planes[ci]!;
            idct(
              coeff,
              plane.data,
              plane.width,
              (mx * comp.h + bx) * 8,
              (my * comp.v + by) * 8,
            );
          }
        }
      });
      mcuCount++;
    }
  }
  const rgba = new Uint8Array(width * height * 4);
  const samplePlane = (ci: number, x: number, y: number): number => {
    const comp = components[ci]!;
    const plane = planes[ci]!;
    const px = Math.min(plane.width - 1, Math.floor((x * comp.h) / maxH));
    const py = Math.min(plane.height - 1, Math.floor((y * comp.v) / maxV));
    return plane.data[py * plane.width + px]!;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const dst = (y * width + x) * 4;
      if (components.length === 1) {
        const grey = Math.max(0, Math.min(255, Math.round(samplePlane(0, x, y))));
        rgba[dst] = rgba[dst + 1] = rgba[dst + 2] = grey;
      } else {
        const yy = samplePlane(0, x, y);
        const cb = samplePlane(1, x, y) - 128;
        const cr = samplePlane(2, x, y) - 128;
        rgba[dst] = Math.max(0, Math.min(255, Math.round(yy + 1.402 * cr)));
        rgba[dst + 1] = Math.max(
          0,
          Math.min(255, Math.round(yy - 0.34414 * cb - 0.71414 * cr)),
        );
        rgba[dst + 2] = Math.max(0, Math.min(255, Math.round(yy + 1.772 * cb)));
      }
      rgba[dst + 3] = 255;
    }
  }
  return { width, height, rgba, metadata };
}
function perceptualHash(raster: Raster): string {
  const cells: number[] = [];
  for (let gy = 0; gy < 8; gy++) {
    for (let gx = 0; gx < 8; gx++) {
      let sum = 0;
      let n = 0;
      const x0 = Math.floor((gx * raster.width) / 8);
      const x1 = Math.floor(((gx + 1) * raster.width) / 8);
      const y0 = Math.floor((gy * raster.height) / 8);
      const y1 = Math.floor(((gy + 1) * raster.height) / 8);
      for (let y = y0; y < y1; y += Math.max(1, Math.floor((y1 - y0) / 8)))
        for (let x = x0; x < x1; x += Math.max(1, Math.floor((x1 - x0) / 8))) {
          const i = (y * raster.width + x) * 4;
          sum += (raster.rgba[i]! + raster.rgba[i + 1]! + raster.rgba[i + 2]!) / 3;
          n++;
        }
      cells.push(n ? sum / n : 0);
    }
  }
  const avg = cells.reduce((a, b) => a + b, 0) / cells.length;
  let bits = 0n;
  cells.forEach((v, i) => {
    if (v >= avg) bits |= 1n << BigInt(i);
  });
  return bits.toString(16).padStart(16, "0");
}
interface ComponentInfo {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  centroidX: number;
  centroidY: number;
  area: number;
  colour: string;
  fill: number;
  wideTopY: number;
}
function colourName(r: number, g: number, b: number): string {
  if (Math.max(r, g, b) - Math.min(r, g, b) < 25) return r < 80 ? "black" : "grey";
  if (r > g && r > b) return "red";
  if (g > r && g > b) return "green";
  if (b > r && b > g) return "blue";
  if (r > 180 && g > 150 && b < 100) return "orange";
  return `rgb-${r >> 5}-${g >> 5}-${b >> 5}`;
}
function analyseRaster(
  raster: Raster,
  config: IntegrityFigureConfig,
): {
  points: ExtractedPoint[];
  bars: FigureResult["bars"];
  errorBars: FigureResult["error_bars"];
  panels: number;
  series: string[];
  calibration: string;
  absolute: boolean;
  warnings: string[];
  type: string;
} {
  const { width, height, rgba } = raster;
  const warnings: string[] = [];
  const background = [rgba[0]!, rgba[1]!, rgba[2]!];
  const isInk = (x: number, y: number): boolean => {
    const i = (y * width + x) * 4;
    if (rgba[i + 3]! < 20) return false;
    const dist =
      Math.abs(rgba[i]! - background[0]!) +
      Math.abs(rgba[i + 1]! - background[1]!) +
      Math.abs(rgba[i + 2]! - background[2]!);
    return dist > 90;
  };
  const rowInk = new Array<number>(height).fill(0);
  const colInk = new Array<number>(width).fill(0);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++)
      if (isInk(x, y)) {
        rowInk[y]!++;
        colInk[x]!++;
      }
  // An axis is a long contiguous run; bars and heatmap cells also cover
  // much of a row, but with gaps, so total ink alone misclassifies them.
  const longestRun = (length: number, inkAt: (i: number) => boolean): number => {
    let best = 0;
    let run = 0;
    for (let i = 0; i < length; i++) {
      run = inkAt(i) ? run + 1 : 0;
      if (run > best) best = run;
    }
    return best;
  };
  const axisRows = rowInk
    .map((v, i) => ({ v, i }))
    .filter(({ i }) => longestRun(width, (x) => isInk(x, i)) > width * 0.45);
  const axisCols = colInk
    .map((v, i) => ({ v, i }))
    .filter(({ i }) => longestRun(height, (y) => isInk(i, y)) > height * 0.45);
  const plotLeft =
    config.x_axis?.pixel_minimum ?? axisCols[0]?.i ?? Math.floor(width * 0.08);
  const plotRight = config.x_axis?.pixel_maximum ?? Math.floor(width * 0.97);
  const plotBottom =
    config.y_axis?.pixel_minimum ??
    axisRows[axisRows.length - 1]?.i ??
    Math.floor(height * 0.92);
  const plotTop = config.y_axis?.pixel_maximum ?? Math.floor(height * 0.05);
  const xMin = config.x_axis?.minimum;
  const xMax = config.x_axis?.maximum;
  const yMin = config.y_axis?.minimum;
  const yMax = config.y_axis?.maximum;
  const absolute =
    xMin !== undefined && xMax !== undefined && yMin !== undefined && yMax !== undefined;
  const calibration = absolute
    ? "config axis calibration"
    : axisRows.length || axisCols.length
      ? "axis lines only; relative coordinates"
      : "image bounds; relative coordinates";
  if (!absolute)
    warnings.push(
      "axis calibration missing; points are in relative axis coordinates. Add x_axis and y_axis minimum and maximum to unlock absolute-value tests",
    );
  const transform = (
    value: number,
    _min: number,
    _max: number,
    scale: string | undefined,
    inverse = false,
  ): number => {
    if (!scale || scale === "linear") return value;
    const base = scale === "log10" ? 10 : scale === "log2" ? 2 : Math.E;
    if (inverse) return base ** value;
    return Math.log(Math.max(value, Number.EPSILON)) / Math.log(base);
  };
  const toData = (
    px: number,
    py: number,
  ): { x: number; y: number; xu: number; yu: number } => {
    const fx = (px - plotLeft) / Math.max(1, plotRight - plotLeft);
    const fy = (plotBottom - py) / Math.max(1, plotBottom - plotTop);
    if (!absolute)
      return {
        x: fx,
        y: fy,
        xu: 1.5 / Math.max(1, plotRight - plotLeft),
        yu: 1.5 / Math.max(1, plotBottom - plotTop),
      };
    const xLo = transform(xMin!, xMin!, xMax!, config.x_axis?.scale);
    const xHi = transform(xMax!, xMin!, xMax!, config.x_axis?.scale);
    const yLo = transform(yMin!, yMin!, yMax!, config.y_axis?.scale);
    const yHi = transform(yMax!, yMin!, yMax!, config.y_axis?.scale);
    const x = transform(xLo + fx * (xHi - xLo), xMin!, xMax!, config.x_axis?.scale, true);
    const y = transform(yLo + fy * (yHi - yLo), yMin!, yMax!, config.y_axis?.scale, true);
    return {
      x,
      y,
      xu:
        Math.abs(xHi - xLo) *
        (1.5 / Math.max(1, plotRight - plotLeft)) *
        (config.x_axis?.scale && config.x_axis.scale !== "linear" ? Math.abs(x) : 1),
      yu:
        Math.abs(yHi - yLo) *
        (1.5 / Math.max(1, plotBottom - plotTop)) *
        (config.y_axis?.scale && config.y_axis.scale !== "linear" ? Math.abs(y) : 1),
    };
  };
  const axisRowSet = new Set(axisRows.map(({ i }) => i));
  const axisColSet = new Set(axisCols.map(({ i }) => i));
  const visited = new Uint8Array(width * height);
  const components: ComponentInfo[] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (visited[start] || !isInk(x, y) || axisRowSet.has(y) || axisColSet.has(x))
        continue;
      const stack = [start];
      visited[start] = 1;
      let area = 0;
      let sumX = 0;
      let sumY = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      const rowSpan = new Map<number, [number, number]>();
      while (stack.length) {
        const p = stack.pop()!;
        const px = p % width;
        const py = Math.floor(p / width);
        area++;
        sumX += px;
        sumY += py;
        const span = rowSpan.get(py);
        if (span) {
          span[0] = Math.min(span[0], px);
          span[1] = Math.max(span[1], px);
        } else rowSpan.set(py, [px, px]);
        minX = Math.min(minX, px);
        maxX = Math.max(maxX, px);
        minY = Math.min(minY, py);
        maxY = Math.max(maxY, py);
        const i = p * 4;
        rSum += rgba[i]!;
        gSum += rgba[i + 1]!;
        bSum += rgba[i + 2]!;
        for (const [nx, ny] of [
          [px + 1, py],
          [px - 1, py],
          [px, py + 1],
          [px, py - 1],
        ] as const) {
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const np = ny * width + nx;
          if (
            !visited[np] &&
            isInk(nx, ny) &&
            !axisRowSet.has(ny) &&
            !axisColSet.has(nx)
          ) {
            visited[np] = 1;
            stack.push(np);
          }
        }
      }
      if (area >= 2) {
        const bboxWidth = maxX - minX + 1;
        let wideTopY = minY;
        for (let yy = minY; yy <= maxY; yy++) {
          const span = rowSpan.get(yy);
          if (span && span[1] - span[0] + 1 > bboxWidth * 0.5) {
            wideTopY = yy;
            break;
          }
        }
        components.push({
          minX,
          maxX,
          minY,
          maxY,
          centroidX: sumX / area,
          centroidY: sumY / area,
          area,
          colour: colourName(rSum / area, gSum / area, bSum / area),
          fill: area / ((maxX - minX + 1) * (maxY - minY + 1)),
          wideTopY,
        });
      }
    }
  }
  const requested = (config.type ?? "auto").toLowerCase();
  const inPlot = components.filter(
    (c) =>
      c.centroidX >= plotLeft - 2 &&
      c.centroidX <= plotRight + 2 &&
      c.centroidY >= plotTop - 2 &&
      c.centroidY <= plotBottom + 2,
  );
  const small = inPlot.filter(
    (c) =>
      c.maxX - c.minX <= Math.max(18, width * 0.04) &&
      c.maxY - c.minY <= Math.max(18, height * 0.04) &&
      c.area <= width * height * 0.004,
  );
  const rects = inPlot.filter(
    (c) => c.fill > 0.72 && c.maxX - c.minX >= 6 && c.maxY - c.minY >= 8,
  );
  let type = requested;
  if (type === "auto") {
    if (rects.length >= 2 && rects.some((c) => Math.abs(c.maxY - plotBottom) <= 4))
      type = "bar";
    else if (small.length >= 3) type = "scatter";
    else if (inPlot.some((c) => c.maxX - c.minX > width * 0.35)) type = "line";
    else type = "unknown";
  }
  const points: ExtractedPoint[] = [];
  const bars: FigureResult["bars"] = [];
  const errorBars: FigureResult["error_bars"] = [];
  const addPoint = (
    px: number,
    py: number,
    series: string,
    kind: string,
    confidence: number,
  ): void => {
    const d = toData(px, py);
    points.push({
      x: d.x,
      y: d.y,
      x_uncertainty: d.xu,
      y_uncertainty: d.yu,
      series,
      panel: config.panels?.[0]?.label ?? "panel_1",
      pixel_x: px,
      pixel_y: py,
      method: "raster_connected_components",
      confidence,
      kind,
    });
  };
  if (["scatter", "volcano", "ma", "unknown"].includes(type)) {
    for (const c of small) {
      const overlap = c.area > 80 || c.maxX - c.minX > 14 || c.maxY - c.minY > 14;
      addPoint(c.centroidX, c.centroidY, c.colour, "marker", overlap ? 0.55 : 0.85);
      if (overlap)
        warnings.push("possible overlapping markers; extraction uncertainty raised");
    }
  }
  if (["bar", "histogram"].includes(type)) {
    const ordered = [...rects].sort((a, b) => a.minX - b.minX);
    for (const c of ordered) {
      const cx = (c.minX + c.maxX) / 2;
      const d = toData(cx, c.wideTopY);
      bars.push({ value: d.y, series: c.colour, panel: "panel_1" });
      addPoint(
        cx,
        c.wideTopY,
        c.colour,
        type === "histogram" ? "histogram_bin" : "bar",
        0.85,
      );
    }
  }
  if (["line", "step", "kaplan_meier", "kaplan-meier"].includes(type)) {
    const byColour = new Map<string, Map<number, number[]>>();
    for (let y = Math.floor(plotTop); y <= plotBottom; y++) {
      for (let x = Math.floor(plotLeft); x <= plotRight; x++) {
        if (!isInk(x, y) || axisRowSet.has(y) || axisColSet.has(x)) continue;
        const i = (y * width + x) * 4;
        const colour = colourName(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!);
        if (!byColour.has(colour)) byColour.set(colour, new Map());
        const cols = byColour.get(colour)!;
        if (!cols.has(x)) cols.set(x, []);
        cols.get(x)!.push(y);
      }
    }
    for (const [colour, cols] of byColour) {
      const xs = [...cols.keys()].sort((a, b) => a - b);
      const step = Math.max(1, Math.floor(xs.length / 100));
      for (let i = 0; i < xs.length; i += step) {
        const x = xs[i]!;
        addPoint(x, median(cols.get(x)!), colour, "line_sample", 0.65);
      }
    }
    warnings.push(
      "line points are interpolated samples along a path, not raw observations",
    );
  }
  if (type === "box") {
    const boxes = inPlot
      .filter((c) => c.maxX - c.minX >= 24 && c.maxY - c.minY >= 16)
      .sort((a, b) => a.minX - b.minX);
    for (const c of boxes) {
      const cx = (c.minX + c.maxX) / 2;
      addPoint(cx, c.minY, c.colour, "box_upper_quartile", 0.6);
      addPoint(cx, (c.minY + c.maxY) / 2, c.colour, "box_median_approx", 0.45);
      addPoint(cx, c.maxY, c.colour, "box_lower_quartile", 0.6);
    }
    for (const c of small)
      addPoint(c.centroidX, c.centroidY, c.colour, "box_outlier", 0.7);
    warnings.push(
      "box median is approximated from the box bounds when no median line is separable",
    );
  }
  if (type === "heatmap") {
    for (const c of rects) {
      const d = toData(c.centroidX, c.centroidY);
      points.push({
        x: d.x,
        y: d.y,
        x_uncertainty: d.xu,
        y_uncertainty: d.yu,
        series: c.colour,
        panel: "panel_1",
        pixel_x: c.centroidX,
        pixel_y: c.centroidY,
        method: "raster_cell_grid",
        confidence: absolute ? 0.7 : 0.5,
        kind: "heatmap_cell",
      });
    }
    if (!absolute)
      warnings.push(
        "heatmap values are relative because no colour scale calibration was supplied",
      );
  }
  for (const c of inPlot) {
    const w = c.maxX - c.minX + 1;
    const h = c.maxY - c.minY + 1;
    if (w <= 5 && h >= 12 && c.fill < 0.65) {
      const top = toData(c.centroidX, c.minY);
      const bottom = toData(c.centroidX, c.maxY);
      errorBars.push({
        length: Math.abs(top.y - bottom.y),
        series: c.colour,
        panel: "panel_1",
      });
    }
  }
  const gutterCols = colInk.filter((v) => v === 0).length;
  const panels =
    config.panels?.length ?? (axisCols.length > 1 || gutterCols > width * 0.2 ? 2 : 1);
  return {
    points,
    bars,
    errorBars,
    panels,
    series: [...new Set(points.map((p) => p.series))],
    calibration,
    absolute,
    warnings: [...new Set(warnings)],
    type,
  };
}
function parseSvg(
  text: string,
  config: IntegrityFigureConfig,
): {
  points: ExtractedPoint[];
  bars: FigureResult["bars"];
  warnings: string[];
  absolute: boolean;
  calibration: string;
  type: string;
  series: string[];
} {
  if (/<script|href\s*=\s*["']https?:|xlink:href\s*=\s*["']https?:/i.test(text))
    throw new Error("SVG script or external reference is not accepted");
  const viewBox = text
    .match(/viewBox="([\d.\s-]+)"/)?.[1]
    ?.split(/\s+/)
    .map(Number);
  const width =
    viewBox?.[2] ?? Number(text.match(/<svg[^>]*width="([\d.]+)"/)?.[1] ?? 800);
  const height =
    viewBox?.[3] ?? Number(text.match(/<svg[^>]*height="([\d.]+)"/)?.[1] ?? 600);
  const texts: Array<{ text: string; x: number; y: number }> = [];
  for (const m of text.matchAll(/<text([^>]*)>([^<]*)<\/text>/g)) {
    texts.push({
      text: m[2]!.trim(),
      x: Number(m[1]!.match(/x="([\d.-]+)"/)?.[1] ?? 0),
      y: Number(m[1]!.match(/y="([\d.-]+)"/)?.[1] ?? 0),
    });
  }
  const numericTexts = texts
    .map((t) => ({ ...t, value: Number(t.text) }))
    .filter((t) => Number.isFinite(t.value));
  const xTicks = numericTexts.filter((t) => t.y > height * 0.75);
  const yTicks = numericTexts.filter((t) => t.x < width * 0.25);
  const fit = (
    ticks: Array<{ value: number }>,
    coords: number[],
  ): { a: number; b: number } | null => {
    if (ticks.length < 2) return null;
    const pairs = ticks
      .map((t, i) => ({ value: t.value, coord: coords[i]! }))
      .sort((p, q) => p.coord - q.coord);
    const first = pairs[0]!;
    const last = pairs[pairs.length - 1]!;
    if (last.coord === first.coord || last.value === first.value) return null;
    const a = (last.value - first.value) / (last.coord - first.coord);
    return { a, b: first.value - a * first.coord };
  };
  const xFit =
    config.x_axis?.minimum !== undefined && config.x_axis?.maximum !== undefined
      ? {
          a: (config.x_axis.maximum - config.x_axis.minimum) / width,
          b: config.x_axis.minimum,
        }
      : fit(
          xTicks,
          xTicks.map((t) => t.x),
        );
  const yFit =
    config.y_axis?.minimum !== undefined && config.y_axis?.maximum !== undefined
      ? {
          a: -(config.y_axis.maximum - config.y_axis.minimum) / height,
          b: config.y_axis.maximum,
        }
      : fit(
          yTicks,
          yTicks.map((t) => t.y),
        );
  const absolute = Boolean(xFit && yFit);
  const points: ExtractedPoint[] = [];
  const bars: FigureResult["bars"] = [];
  const add = (px: number, py: number, series: string, kind: string): void => {
    points.push({
      x: xFit ? xFit.a * px + xFit.b : px / width,
      y: yFit ? yFit.a * py + yFit.b : 1 - py / height,
      x_uncertainty: xFit ? Math.abs(xFit.a) : 1 / width,
      y_uncertainty: yFit ? Math.abs(yFit.a) : 1 / height,
      series,
      panel: "panel_1",
      pixel_x: px,
      pixel_y: py,
      method: "svg_vector",
      confidence: 0.95,
      kind,
    });
  };
  const transformOf = (
    attrs: string,
  ): { tx: number; ty: number; sx: number; sy: number } => {
    const t = attrs.match(/transform="([^"]+)"/)?.[1] ?? "";
    const translate = t.match(/translate\(([\d.-]+)[ ,]+([\d.-]+)\)/);
    const scale = t.match(/scale\(([\d.-]+)(?:[ ,]+([\d.-]+))?\)/);
    const matrix = t
      .match(/matrix\(([^)]+)\)/)?.[1]
      ?.split(/[ ,]+/)
      .map(Number);
    if (matrix && matrix.length === 6)
      return { tx: matrix[4]!, ty: matrix[5]!, sx: matrix[0]!, sy: matrix[3]! };
    return {
      tx: Number(translate?.[1] ?? 0),
      ty: Number(translate?.[2] ?? 0),
      sx: Number(scale?.[1] ?? 1),
      sy: Number(scale?.[2] ?? scale?.[1] ?? 1),
    };
  };
  for (const m of text.matchAll(/<(circle|ellipse)([^>]*)\/?>/g)) {
    const attrs = m[2]!;
    const tr = transformOf(attrs);
    const cx = Number(attrs.match(/cx="([\d.-]+)"/)?.[1] ?? 0) * tr.sx + tr.tx;
    const cy = Number(attrs.match(/cy="([\d.-]+)"/)?.[1] ?? 0) * tr.sy + tr.ty;
    const fill = attrs.match(/fill="([^"]+)"/)?.[1] ?? "series_1";
    add(cx, cy, fill, "marker");
  }
  for (const m of text.matchAll(/<rect([^>]*)\/?>/g)) {
    const attrs = m[1]!;
    const tr = transformOf(attrs);
    const x = Number(attrs.match(/\bx="([\d.-]+)"/)?.[1] ?? 0) * tr.sx + tr.tx;
    const y = Number(attrs.match(/\by="([\d.-]+)"/)?.[1] ?? 0) * tr.sy + tr.ty;
    const w = Number(attrs.match(/width="([\d.-]+)"/)?.[1] ?? 0);
    const h = Number(attrs.match(/height="([\d.-]+)"/)?.[1] ?? 0);
    if (w > width * 0.8 && h > height * 0.8) continue;
    const fill = attrs.match(/fill="([^"]+)"/)?.[1] ?? "series_1";
    if (w <= 12 && h <= 12) add(x + w / 2, y + h / 2, fill, "marker");
    else {
      add(x + w / 2, y, fill, "bar");
      bars.push({ value: points[points.length - 1]!.y, series: fill, panel: "panel_1" });
    }
  }
  for (const m of text.matchAll(/<(?:polyline|polygon)([^>]*)>/g)) {
    const attrs = m[1]!;
    const coords = (attrs.match(/points="([^"]+)"/)?.[1] ?? "")
      .trim()
      .split(/\s+/)
      .map((pair) => pair.split(",").map(Number));
    const stroke = attrs.match(/stroke="([^"]+)"/)?.[1] ?? "series_1";
    coords.forEach(([x, y]) => {
      if (x !== undefined && y !== undefined) add(x, y, stroke, "line_sample");
    });
  }
  for (const m of text.matchAll(/<path([^>]*)>/g)) {
    const attrs = m[1]!;
    const d = attrs.match(/\bd="([^"]+)"/)?.[1] ?? "";
    const stroke = attrs.match(/stroke="([^"]+)"/)?.[1] ?? "series_1";
    const tokens = d.match(/[MLHVCSQTAZmlhvcsqtaz]|-?\d*\.?\d+(?:e[-+]?\d+)?/g) ?? [];
    let cmd = "";
    let x = 0;
    let y = 0;
    const nums: number[] = [];
    const flush = (): void => {
      if ((cmd === "M" || cmd === "L") && nums.length >= 2) {
        x = nums[0]!;
        y = nums[1]!;
        add(x, y, stroke, "path_point");
      } else if (cmd === "H" && nums.length) {
        x = nums[0]!;
        add(x, y, stroke, "path_point");
      } else if (cmd === "V" && nums.length) {
        y = nums[0]!;
        add(x, y, stroke, "path_point");
      } else if ((cmd === "C" || cmd === "Q") && nums.length >= 2) {
        x = nums[nums.length - 2]!;
        y = nums[nums.length - 1]!;
        add(x, y, stroke, "path_point");
      }
      nums.length = 0;
    };
    for (const token of tokens) {
      if (/^[A-Za-z]$/.test(token)) {
        flush();
        cmd = token.toUpperCase();
      } else nums.push(Number(token));
    }
    flush();
  }
  return {
    points,
    bars,
    warnings: absolute
      ? []
      : ["SVG tick calibration incomplete; relative coordinates used"],
    absolute,
    calibration: absolute ? "vector tick labels or config" : "relative coordinates",
    type: config.type ?? (bars.length ? "bar" : "scatter"),
    series: [...new Set(points.map((p) => p.series))],
  };
}
function parsePdf(
  buffer: Buffer,
  config: IntegrityFigureConfig,
): {
  points: ExtractedPoint[];
  bars: FigureResult["bars"];
  warnings: string[];
  absolute: boolean;
  calibration: string;
  type: string;
  series: string[];
  metadata: Record<string, string>;
} {
  const raw = buffer.toString("latin1");
  const metadata: Record<string, string> = {};
  metadata.producer = raw.match(/\/Producer\s*\(([^)]*)\)/)?.[1] ?? "";
  metadata.creator = raw.match(/\/Creator\s*\(([^)]*)\)/)?.[1] ?? "";
  const streams: string[] = [];
  let pos = 0;
  while (pos < buffer.length) {
    const start = buffer.indexOf("stream", pos);
    if (start < 0) break;
    let dataStart = start + 6;
    if (buffer[dataStart] === 13) dataStart++;
    if (buffer[dataStart] === 10) dataStart++;
    const end = buffer.indexOf("endstream", dataStart);
    if (end < 0) break;
    const data = buffer.subarray(dataStart, end);
    try {
      const inflated = zlib.inflateSync(data, { maxOutputLength: 50 * 1024 * 1024 });
      streams.push(inflated.toString("latin1"));
    } catch {
      if (data.length < 5 * 1024 * 1024) streams.push(data.toString("latin1"));
    }
    pos = end + 9;
  }
  const content = streams.join("\n");
  const points: ExtractedPoint[] = [];
  const bars: FigureResult["bars"] = [];
  const xMin = config.x_axis?.minimum;
  const xMax = config.x_axis?.maximum;
  const yMin = config.y_axis?.minimum;
  const yMax = config.y_axis?.maximum;
  const absolute =
    xMin !== undefined && xMax !== undefined && yMin !== undefined && yMax !== undefined;
  const add = (px: number, py: number, kind: string): void => {
    points.push({
      x: absolute ? xMin! + (px / 612) * (xMax! - xMin!) : px / 612,
      y: absolute ? yMin! + (py / 792) * (yMax! - yMin!) : py / 792,
      x_uncertainty: absolute ? Math.abs(xMax! - xMin!) / 612 : 1 / 612,
      y_uncertainty: absolute ? Math.abs(yMax! - yMin!) / 792 : 1 / 792,
      series: "series_1",
      panel: "panel_1",
      pixel_x: px,
      pixel_y: py,
      method: "pdf_vector",
      confidence: 0.9,
      kind,
    });
  };
  for (const m of content.matchAll(
    /(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s+re/g,
  )) {
    const x = Number(m[1]);
    const y = Number(m[2]);
    const w = Number(m[3]);
    const h = Number(m[4]);
    if (Math.abs(w) <= 12 && Math.abs(h) <= 12) add(x + w / 2, y + h / 2, "marker");
    else if (Math.abs(w) < 500 && Math.abs(h) < 700) {
      add(x + w / 2, y + h, "bar");
      bars.push({
        value: points[points.length - 1]!.y,
        series: "series_1",
        panel: "panel_1",
      });
    }
  }
  for (const m of content.matchAll(/(-?[\d.]+)\s+(-?[\d.]+)\s+[ml]\b/g))
    add(Number(m[1]), Number(m[2]), "path_point");
  return {
    points: points.slice(0, 10000),
    bars,
    warnings: absolute
      ? ["PDF vector coordinates mapped with config axis ranges and page bounds"]
      : ["PDF axis calibration missing; relative page coordinates used"],
    absolute,
    calibration: absolute ? "config axis ranges" : "relative page coordinates",
    type: config.type ?? (bars.length ? "bar" : "scatter"),
    series: ["series_1"],
    metadata,
  };
}
export function figureFormat(filePath: string): string {
  const lower = filePath.toLowerCase();
  if (lower.endsWith(".png")) return "png";
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return "jpeg";
  if (lower.endsWith(".webp")) return "webp";
  if (lower.endsWith(".tif") || lower.endsWith(".tiff")) return "tiff";
  if (lower.endsWith(".svg")) return "svg";
  if (lower.endsWith(".pdf")) return "pdf";
  return "unknown";
}
export function parseFigure(
  buffer: Buffer,
  id: string,
  filePath: string,
  config: IntegrityFigureConfig,
  origin: DeclaredOrigin,
  maxPixels: number,
): FigureResult {
  const format = figureFormat(filePath);
  const hash = crypto.createHash("sha256").update(buffer).digest("hex");
  const base: FigureResult = {
    id,
    path: filePath,
    format,
    type: config.type ?? "auto",
    panels: config.panels?.length ?? 1,
    series: [],
    points: [],
    calibration_source: "none",
    absolute_values: false,
    warnings: [],
    metadata: {},
    hash,
    perceptual_hash: "",
    declared_origin: origin,
    config,
    error_bars: [],
    bars: [],
  };
  if (format === "svg") {
    const parsed = parseSvg(buffer.toString("utf-8"), config);
    return {
      ...base,
      points: parsed.points,
      bars: parsed.bars,
      warnings: parsed.warnings,
      absolute_values: parsed.absolute,
      calibration_source: parsed.calibration,
      type: parsed.type,
      series: parsed.series,
      panels: config.panels?.length ?? 1,
      error_bars: [],
      perceptual_hash: hash.slice(0, 16),
    };
  }
  if (format === "pdf") {
    const parsed = parsePdf(buffer, config);
    return {
      ...base,
      points: parsed.points,
      bars: parsed.bars,
      warnings: parsed.warnings,
      absolute_values: parsed.absolute,
      calibration_source: parsed.calibration,
      type: parsed.type,
      series: parsed.series,
      metadata: parsed.metadata,
      panels: config.panels?.length ?? 1,
      error_bars: [],
      perceptual_hash: hash.slice(0, 16),
    };
  }
  if (format === "webp") {
    return {
      ...base,
      warnings: [
        "WebP container read, but pixel decoding is not available in this build; extraction abstained. Export PNG, TIFF, SVG or PDF for figure tests",
      ],
      metadata: { container: buffer.subarray(0, 12).toString("latin1") },
      perceptual_hash: hash.slice(0, 16),
    };
  }
  let raster: Raster;
  if (format === "png") raster = decodePng(buffer, maxPixels);
  else if (format === "tiff") raster = decodeTiff(buffer, maxPixels);
  else if (format === "jpeg") raster = decodeJpeg(buffer, maxPixels);
  else throw new Error(`unsupported figure format: ${format}`);
  const analysed = analyseRaster(raster, config);
  return {
    ...base,
    type: analysed.type,
    panels: analysed.panels,
    series: analysed.series,
    points: analysed.points,
    calibration_source: analysed.calibration,
    absolute_values: analysed.absolute,
    warnings: analysed.warnings,
    metadata: raster.metadata,
    perceptual_hash: perceptualHash(raster),
    error_bars: analysed.errorBars,
    bars: analysed.bars,
  };
}
export function compareFigureToDataset(
  figure: FigureResult,
  table: InternalTable,
): {
  matched: number;
  unmatched_figure: number;
  missing_dataset: number;
  dataset_n: number;
  figure_n: number;
} {
  const compare = figure.config.compare_to;
  const xCol = table.columns.find((c) => c.name === compare?.x_column);
  const yCol = table.columns.find((c) => c.name === compare?.y_column);
  const rows: Array<{ x: number; y: number }> = [];
  for (let i = 0; i < table.row_count; i++) {
    const x = xCol?.numeric[i];
    const y = yCol?.numeric[i];
    if (x !== null && x !== undefined && y !== null && y !== undefined)
      rows.push({ x, y });
  }
  const used = new Set<number>();
  let matched = 0;
  for (const point of figure.points.filter(
    (p) => p.kind === "marker" || p.kind === "bar",
  )) {
    let best = -1;
    let bestDist = Infinity;
    rows.forEach((row, i) => {
      if (used.has(i)) return;
      const dx = Math.abs(row.x - point.x) / Math.max(point.x_uncertainty * 3, 1e-9);
      const dy = Math.abs(row.y - point.y) / Math.max(point.y_uncertainty * 3, 1e-9);
      const dist = dx + dy;
      if (dist < bestDist) {
        bestDist = dist;
        best = i;
      }
    });
    if (best >= 0 && bestDist <= 2) {
      matched++;
      used.add(best);
    }
  }
  const figureN = figure.points.filter(
    (p) => p.kind === "marker" || p.kind === "bar",
  ).length;
  return {
    matched,
    unmatched_figure: figureN - matched,
    missing_dataset: rows.length - used.size,
    dataset_n: rows.length,
    figure_n: figureN,
  };
}
export function hammingHex(a: string, b: string): number {
  if (!a || !b || a.length !== b.length) return 64;
  let dist = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16);
    while (x) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}
