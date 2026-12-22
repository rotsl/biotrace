import { normalInv } from "./stats";

export interface RandomGenerator {
  name: string;
  clone?: () => RandomGenerator;
  nextUint32(): number;
  nextUint64(): bigint;
  random(): number;
  normal(): number;
  integer(min: number, maxExclusive: number): number;
  permutation(n: number): number[];
  shuffle<T>(values: T[]): T[];
  choiceIndex(n: number): number;
}
const U32 = 0xffffffff;
function u32(x: number): number {
  return x >>> 0;
}
function mul32(a: number, b: number): number {
  return Math.imul(a, b) >>> 0;
}
export class MersenneTwister {
  private mt = new Uint32Array(624);
  private index = 624;
  initGenrand(seed: number): void {
    this.mt[0] = u32(seed);
    for (let i = 1; i < 624; i++)
      this.mt[i] = u32(mul32(1812433253, this.mt[i - 1]! ^ (this.mt[i - 1]! >>> 30)) + i);
    this.index = 624;
  }
  initByArray(key: number[]): void {
    this.initGenrand(19650218);
    let i = 1;
    let j = 0;
    const k = Math.max(624, key.length);
    for (let n = 0; n < k; n++) {
      this.mt[i] = u32(
        (this.mt[i]! ^ mul32(this.mt[i - 1]! ^ (this.mt[i - 1]! >>> 30), 1664525)) +
          key[j]! +
          j,
      );
      i++;
      j++;
      if (i >= 624) {
        this.mt[0] = this.mt[623]!;
        i = 1;
      }
      if (j >= key.length) j = 0;
    }
    for (let n = 0; n < 623; n++) {
      this.mt[i] = u32(
        (this.mt[i]! ^ mul32(this.mt[i - 1]! ^ (this.mt[i - 1]! >>> 30), 1566083941)) - i,
      );
      i++;
      if (i >= 624) {
        this.mt[0] = this.mt[623]!;
        i = 1;
      }
    }
    this.mt[0] = 0x80000000;
    this.index = 624;
  }
  setState(state: Uint32Array, index: number): void {
    this.mt.set(state);
    this.index = index;
  }
  clone(): MersenneTwister {
    const copy = new MersenneTwister();
    copy.mt.set(this.mt);
    copy.index = this.index;
    return copy;
  }
  nextUint32(): number {
    if (this.index >= 624) this.generate();
    let y = this.mt[this.index++]!;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return u32(y);
  }
  private generate(): void {
    for (let i = 0; i < 624; i++) {
      const y = (this.mt[i]! & 0x80000000) | (this.mt[(i + 1) % 624]! & 0x7fffffff);
      this.mt[i] = u32(this.mt[(i + 397) % 624]! ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0));
    }
    this.index = 0;
  }
}
function seedWords(seed: number): number[] {
  let s = BigInt(Math.abs(Math.trunc(seed)));
  if (s === 0n) return [0];
  const words: number[] = [];
  while (s > 0n) {
    words.push(Number(s & 0xffffffffn));
    s >>= 32n;
  }
  return words;
}
abstract class BaseGenerator implements RandomGenerator {
  abstract name: string;
  abstract nextUint32(): number;
  nextUint64(): bigint {
    return (BigInt(this.nextUint32()) << 32n) | BigInt(this.nextUint32());
  }
  random(): number {
    const a = this.nextUint32() >>> 5;
    const b = this.nextUint32() >>> 6;
    return (a * 67108864 + b) / 9007199254740992;
  }
  normal(): number {
    return normalInv(Math.min(0.999999999, Math.max(1e-12, this.random())));
  }
  integer(min: number, maxExclusive: number): number {
    const range = maxExclusive - min;
    if (range <= 0) return min;
    let mask = range - 1;
    mask |= mask >>> 1;
    mask |= mask >>> 2;
    mask |= mask >>> 4;
    mask |= mask >>> 8;
    mask |= mask >>> 16;
    let v = this.nextUint32() & mask;
    let guard = 0;
    while (v >= range && guard++ < 100000) v = this.nextUint32() & mask;
    return min + (v % range);
  }
  choiceIndex(n: number): number {
    return this.integer(0, n);
  }
  permutation(n: number): number[] {
    return this.shuffle(Array.from({ length: n }, (_, i) => i));
  }
  shuffle<T>(values: T[]): T[] {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.integer(0, i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
}
class PythonRandom extends BaseGenerator {
  name = "python_random";
  private mt = new MersenneTwister();
  private gaussNext: number | null = null;
  constructor(seed: number) {
    super();
    this.mt.initByArray(seedWords(seed));
  }
  nextUint32(): number {
    return this.mt.nextUint32();
  }
  clone(): RandomGenerator {
    const copy = Object.create(PythonRandom.prototype) as PythonRandom;
    copy.name = this.name;
    copy.mt = this.mt.clone();
    copy.gaussNext = this.gaussNext;
    return copy;
  }
  private randbelow(n: number): number {
    if (n <= 0) return 0;
    const k = n.toString(2).length;
    let r = this.getrandbits(k);
    while (r >= n) r = this.getrandbits(k);
    return r;
  }
  private getrandbits(k: number): number {
    if (k <= 32) return this.nextUint32() >>> (32 - k);
    let value = 0;
    let remaining = k;
    let shift = 0;
    while (remaining > 0) {
      const take = Math.min(32, remaining);
      value += (this.nextUint32() >>> (32 - take)) * 2 ** shift;
      shift += take;
      remaining -= take;
    }
    return value;
  }
  integer(min: number, maxExclusive: number): number {
    return min + this.randbelow(maxExclusive - min);
  }
  choiceIndex(n: number): number {
    return this.randbelow(n);
  }
  shuffle<T>(values: T[]): T[] {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = this.randbelow(i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
  sampleIndices(n: number, k: number): number[] {
    const setsize = k <= 5 ? 21 : 21 + 4 ** Math.ceil(Math.log(3 * k) / Math.log(4));
    if (n <= setsize) {
      const pool = Array.from({ length: n }, (_, i) => i);
      const out: number[] = [];
      for (let i = 0; i < k; i++) {
        const j = this.randbelow(n - i);
        out.push(pool[j]!);
        pool[j] = pool[n - i - 1]!;
      }
      return out;
    }
    const selected = new Set<number>();
    const out: number[] = [];
    while (out.length < k) {
      const j = this.randbelow(n);
      if (!selected.has(j)) {
        selected.add(j);
        out.push(j);
      }
    }
    return out;
  }
  normal(): number {
    if (this.gaussNext !== null) {
      const v = this.gaussNext;
      this.gaussNext = null;
      return v;
    }
    const u = this.random();
    let v = this.random();
    while (v <= 1e-12) v = this.random();
    const r = Math.sqrt(-2 * Math.log(1 - v));
    const theta = 2 * Math.PI * u;
    this.gaussNext = r * Math.sin(theta);
    return r * Math.cos(theta);
  }
}
class NumpyLegacy extends BaseGenerator {
  name = "numpy_legacy_randomstate";
  private mt = new MersenneTwister();
  private gaussNext: number | null = null;
  constructor(seed: number) {
    super();
    if (seed >= 0 && seed <= U32) this.mt.initGenrand(seed);
    else this.mt.initByArray(seedWords(seed));
  }
  nextUint32(): number {
    return this.mt.nextUint32();
  }
  clone(): RandomGenerator {
    const copy = Object.create(NumpyLegacy.prototype) as NumpyLegacy;
    copy.name = this.name;
    copy.mt = this.mt.clone();
    copy.gaussNext = this.gaussNext;
    return copy;
  }
  normal(): number {
    if (this.gaussNext !== null) {
      const v = this.gaussNext;
      this.gaussNext = null;
      return v;
    }
    let x1: number;
    let x2: number;
    let r2: number;
    do {
      x1 = 2 * this.random() - 1;
      x2 = 2 * this.random() - 1;
      r2 = x1 * x1 + x2 * x2;
    } while (r2 >= 1 || r2 === 0);
    const f = Math.sqrt((-2 * Math.log(r2)) / r2);
    this.gaussNext = f * x1;
    return f * x2;
  }
}
function seedSequenceState(seed: number, words64: number): bigint[] {
  const words = seedWords(seed);
  const pool = [0, 0, 0, 0];
  let hashConst = 0x43b0d7e5;
  const hashmix = (value: number): number => {
    let v = u32(value ^ hashConst);
    hashConst = mul32(hashConst, 0x931e8875);
    v = mul32(v, hashConst);
    v ^= v >>> 16;
    return u32(v);
  };
  const mix = (x: number, y: number): number => {
    let r = u32(mul32(0xca01f9dd, x) - mul32(0x4973f715, y));
    r ^= r >>> 16;
    return u32(r);
  };
  for (let i = 0; i < 4; i++) pool[i] = hashmix(words[i] ?? 0);
  for (let src = 0; src < 4; src++)
    for (let dst = 0; dst < 4; dst++)
      if (src !== dst) pool[dst] = mix(pool[dst]!, hashmix(pool[src]!));
  hashConst = 0x8b51f9dd;
  const state32: number[] = [];
  for (let i = 0; i < words64 * 2; i++) {
    let v = u32(pool[i % 4]! ^ hashConst);
    hashConst = mul32(hashConst, 0x58f38ded);
    v = mul32(v, hashConst);
    v ^= v >>> 16;
    state32.push(u32(v));
  }
  return Array.from(
    { length: words64 },
    (_, k) => BigInt(state32[2 * k]!) | (BigInt(state32[2 * k + 1]!) << 32n),
  );
}
const MASK64 = (1n << 64n) - 1n;
const MASK128 = (1n << 128n) - 1n;
let zigTables: { wi: number[]; fi: number[]; ki: bigint[] } | null = null;
function zigguratTables(): { wi: number[]; fi: number[]; ki: bigint[] } {
  if (zigTables) return zigTables;
  const r = 3.6541528853610088;
  const v = 0.00492867323399;
  const scale = 2 ** 52;
  const x = new Array<number>(256).fill(0);
  x[255] = r;
  for (let i = 254; i >= 1; i--)
    x[i] = Math.sqrt(-2 * Math.log(v / x[i + 1]! + Math.exp(-0.5 * x[i + 1]! ** 2)));
  const q = v / Math.exp(-0.5 * r * r);
  const wi = [q / scale, ...x.slice(1).map((value) => value / scale)];
  const fi = [1, ...x.slice(1).map((value) => Math.exp(-0.5 * value ** 2))];
  const ki = [
    BigInt(Math.floor((scale * r) / q)),
    0n,
    ...Array.from({ length: 254 }, (_, j) =>
      BigInt(Math.floor((scale * x[j + 1]!) / x[j + 2]!)),
    ),
  ];
  zigTables = { wi, fi, ki };
  return zigTables;
}
class NumpyPcg64 extends BaseGenerator {
  name: string;
  private state: bigint;
  private inc: bigint;
  private dxsm: boolean;
  private buffered32: number | null = null;
  constructor(seed: number, dxsm = false) {
    super();
    this.dxsm = dxsm;
    this.name = dxsm ? "numpy_pcg64dxsm" : "numpy_pcg64";
    const s = seedSequenceState(seed, 4);
    const initState = (s[0]! << 64n) | s[1]!;
    const initSeq = (s[2]! << 64n) | s[3]!;
    this.state = 0n;
    this.inc = ((initSeq << 1n) | 1n) & MASK128;
    this.stepFull();
    this.state = (this.state + initState) & MASK128;
    this.stepFull();
  }
  clone(): RandomGenerator {
    const copy = Object.create(NumpyPcg64.prototype) as NumpyPcg64;
    copy.name = this.name;
    copy.state = this.state;
    copy.inc = this.inc;
    copy.dxsm = this.dxsm;
    copy.buffered32 = this.buffered32;
    return copy;
  }
  private stepFull(): void {
    this.state = (this.state * 0x2360ed051fc65da44385df649fccf645n + this.inc) & MASK128;
  }
  nextUint64(): bigint {
    if (this.dxsm) {
      const state = this.state;
      this.state = (this.state * 0xda942042e4dd58b5n + this.inc) & MASK128;
      let hi = state >> 64n;
      const lo = (state & MASK64) | 1n;
      hi ^= hi >> 32n;
      hi = (hi * 0xda942042e4dd58b5n) & MASK64;
      hi ^= hi >> 48n;
      return (hi * lo) & MASK64;
    }
    this.stepFull();
    const state = this.state;
    const rot = Number(state >> 122n);
    const x = ((state >> 64n) ^ state) & MASK64;
    return ((x >> BigInt(rot)) | (x << BigInt(-rot & 63))) & MASK64;
  }
  nextUint32(): number {
    if (this.buffered32 !== null) {
      const v = this.buffered32;
      this.buffered32 = null;
      return v;
    }
    const v = this.nextUint64();
    this.buffered32 = Number(v >> 32n);
    return Number(v & 0xffffffffn);
  }
  random(): number {
    return Number(this.nextUint64() >> 11n) / 9007199254740992;
  }
  integer(min: number, maxExclusive: number): number {
    const rangeNumber = maxExclusive - min;
    if (rangeNumber <= 0) return min;
    if (rangeNumber <= 4294967296) {
      let x = this.nextUint32();
      let m = BigInt(x) * BigInt(rangeNumber);
      let l = Number(m & 0xffffffffn);
      if (l < rangeNumber) {
        const threshold = (4294967296 - rangeNumber) % rangeNumber;
        while (l < threshold) {
          x = this.nextUint32();
          m = BigInt(x) * BigInt(rangeNumber);
          l = Number(m & 0xffffffffn);
        }
      }
      return min + Number(m >> 32n);
    }
    const range = BigInt(rangeNumber);
    // Lemire bounded sampling, as used for 64-bit bounded integers.
    let x = this.nextUint64();
    let m = x * range;
    let l = m & MASK64;
    if (l < range) {
      const threshold = ((1n << 64n) - range) % range;
      while (l < threshold) {
        x = this.nextUint64();
        m = x * range;
        l = m & MASK64;
      }
    }
    return min + Number(m >> 64n);
  }
  shuffle<T>(values: T[]): T[] {
    const out = [...values];
    for (let i = out.length - 1; i > 0; i--) {
      const j = super.integer(0, i + 1);
      [out[i], out[j]] = [out[j]!, out[i]!];
    }
    return out;
  }
  normal(): number {
    const { wi, fi, ki } = zigguratTables();
    const r = 3.6541528853610088;
    for (;;) {
      let bits = this.nextUint64();
      const idx = Number(bits & 0xffn);
      bits >>= 8n;
      const sign = Number(bits & 1n);
      const rabs = (bits >> 1n) & 0x000fffffffffffffn;
      let x = Number(rabs) * wi[idx]!;
      if (sign) x = -x;
      if (rabs < ki[idx]!) return x;
      if (idx === 0) {
        for (;;) {
          const xx = -(1 / r) * Math.log1p(-this.random());
          const yy = -Math.log1p(-this.random());
          if (yy + yy > xx * xx) return ((rabs >> 8n) & 1n) === 1n ? -(r + xx) : r + xx;
        }
      } else if (
        (fi[idx - 1]! - fi[idx]!) * this.random() + fi[idx]! <
        Math.exp(-0.5 * x * x)
      )
        return x;
    }
  }
}
class RRandom extends BaseGenerator {
  name = "r_mersenne_twister";
  private mt = new MersenneTwister();
  constructor(seed: number) {
    super();
    let s = u32(Math.abs(Math.trunc(seed)) % 2147483647);
    if (s === 0) s = 1;
    for (let i = 0; i < 50; i++) s = u32(mul32(69069, s) + 1);
    const state = new Uint32Array(624);
    for (let j = 0; j <= 624; j++) {
      s = u32(mul32(69069, s) + 1);
      if (j > 0) state[j - 1] = s;
    }
    this.mt.setState(state, 624);
  }
  nextUint32(): number {
    return this.mt.nextUint32();
  }
  clone(): RandomGenerator {
    const copy = Object.create(RRandom.prototype) as RRandom;
    copy.name = this.name;
    copy.mt = this.mt.clone();
    return copy;
  }
  random(): number {
    let x = this.nextUint32() / 4294967296;
    if (x <= 0) x = 0.5 / 4294967296;
    if (x >= 1) x = 1 - 0.5 / 4294967296;
    return x;
  }
  normal(): number {
    const u = this.random() + this.random() / 4294967296;
    return normalInv(Math.min(0.999999999999, u));
  }
  integer(min: number, maxExclusive: number): number {
    return min + Math.floor(this.random() * (maxExclusive - min));
  }
  sampleRounding(n: number, k: number): number[] {
    const pool = Array.from({ length: n }, (_, i) => i);
    const out: number[] = [];
    let remaining = n;
    for (let i = 0; i < k; i++) {
      const j = Math.floor(remaining * this.random());
      out.push(pool[j]!);
      remaining--;
      pool[j] = pool[remaining]!;
    }
    return out;
  }
  sampleRejection(n: number, k: number): number[] {
    const pool = Array.from({ length: n }, (_, i) => i);
    const out: number[] = [];
    let remaining = n;
    const rbits = (bits: number): number => {
      let v = 0;
      for (let m = 0; m <= bits; m += 16)
        v = 65536 * v + Math.floor(this.random() * 65536);
      return v & ((1 << bits) - 1);
    };
    for (let i = 0; i < k; i++) {
      const bits = Math.ceil(Math.log2(remaining));
      let j = rbits(bits);
      while (j >= remaining) j = rbits(bits);
      out.push(pool[j]!);
      remaining--;
      pool[j] = pool[remaining]!;
    }
    return out;
  }
}
function splitmix32(seed: number): () => number {
  let state = u32(seed);
  return () => {
    state = u32(state + 0x9e3779b9);
    let z = state;
    z = mul32(z ^ (z >>> 16), 0x85ebca6b);
    z = mul32(z ^ (z >>> 13), 0xc2b2ae35);
    return u32(z ^ (z >>> 16));
  };
}
class SimpleGenerator extends BaseGenerator {
  name: string;
  private next: () => number;
  private randomFn: (() => number) | null;
  constructor(name: string, next: () => number, randomFn?: () => number) {
    super();
    this.name = name;
    this.next = next;
    this.randomFn = randomFn ?? null;
  }
  nextUint32(): number {
    return u32(this.next());
  }
  random(): number {
    // LCGs return fewer than 32 bits, so their uniform scaling differs.
    if (this.randomFn) return this.randomFn();
    return this.nextUint32() / 4294967296;
  }
}
function rotl32(x: number, k: number): number {
  return u32((x << k) | (x >>> (32 - k)));
}
function makeSimple(name: string, seed: number): RandomGenerator {
  const sm = splitmix32(seed);
  if (name === "mulberry32") {
    let a = u32(seed);
    return new SimpleGenerator(name, () => {
      a = u32(a + 0x6d2b79f5);
      let t = a;
      t = mul32(t ^ (t >>> 15), t | 1);
      t ^= u32(t + mul32(t ^ (t >>> 7), t | 61));
      return u32(t ^ (t >>> 14));
    });
  }
  if (name === "splitmix32") return new SimpleGenerator(name, sm);
  if (name === "sfc32") {
    let a = sm();
    let b = sm();
    let c = sm();
    let d = sm();
    return new SimpleGenerator(name, () => {
      const t = u32(a + b + d);
      d = u32(d + 1);
      a = u32(b ^ (b >>> 9));
      b = u32(c + (c << 3));
      c = u32(rotl32(c, 21) + t);
      return t;
    });
  }
  if (name === "jsf32") {
    let a = 0xf1ea5eed;
    let b = u32(seed);
    let c = u32(seed);
    let d = u32(seed);
    const next = (): number => {
      const e = u32(a - rotl32(b, 27));
      a = u32(b ^ rotl32(c, 17));
      b = u32(c + d);
      c = u32(d + e);
      d = u32(e + a);
      return d;
    };
    for (let i = 0; i < 20; i++) next();
    return new SimpleGenerator(name, next);
  }
  if (name === "xoshiro128") {
    const s = [sm(), sm(), sm(), sm()];
    return new SimpleGenerator(name, () => {
      const result = mul32(rotl32(mul32(s[1]!, 5), 7), 9);
      const t = u32(s[1]! << 9);
      s[2] = u32(s[2]! ^ s[0]!);
      s[3] = u32(s[3]! ^ s[1]!);
      s[1] = u32(s[1]! ^ s[2]!);
      s[0] = u32(s[0]! ^ s[3]!);
      s[2] = u32(s[2]! ^ t);
      s[3] = rotl32(s[3]!, 11);
      return result;
    });
  }
  if (name === "xoshiro256") {
    let state = BigInt(u32(seed));
    const splitmix64 = (): bigint => {
      state = (state + 0x9e3779b97f4a7c15n) & MASK64;
      let z = state;
      z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
      z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
      return (z ^ (z >> 31n)) & MASK64;
    };
    const s = [splitmix64(), splitmix64(), splitmix64(), splitmix64()];
    const rotl = (x: bigint, k: bigint): bigint => ((x << k) | (x >> (64n - k))) & MASK64;
    const gen = new SimpleGenerator(name, () => 0);
    gen.nextUint64 = (): bigint => {
      const result = (rotl((s[1]! * 5n) & MASK64, 7n) * 9n) & MASK64;
      const t = (s[1]! << 17n) & MASK64;
      s[2] = s[2]! ^ s[0]!;
      s[3] = s[3]! ^ s[1]!;
      s[1] = s[1]! ^ s[2]!;
      s[0] = s[0]! ^ s[3]!;
      s[2] = s[2]! ^ t;
      s[3] = rotl(s[3]!, 45n);
      return result;
    };
    gen.nextUint32 = (): number => Number(gen.nextUint64() >> 32n);
    gen.random = (): number => Number(gen.nextUint64() >> 11n) / 9007199254740992;
    return gen;
  }
  if (name === "lcg_glibc") {
    let state = u32(seed);
    const next = (): number => {
      state = u32(mul32(1103515245, state) + 12345);
      return state & 0x7fffffff;
    };
    return new SimpleGenerator(name, next, () => next() / 2147483648);
  }
  if (name === "lcg_msvc") {
    let state = u32(seed);
    const next = (): number => {
      state = u32(mul32(214013, state) + 2531011);
      return (state >>> 16) & 0x7fff;
    };
    return new SimpleGenerator(name, next, () => next() / 32768);
  }
  if (name === "java_random") {
    let state = (BigInt(seed) ^ 0x5deece66dn) & ((1n << 48n) - 1n);
    const nextBits = (bits: number): number => {
      state = (state * 0x5deece66dn + 0xbn) & ((1n << 48n) - 1n);
      return Number(state >> BigInt(48 - bits));
    };
    const gen = new SimpleGenerator(name, () => nextBits(32));
    gen.random = (): number =>
      (nextBits(26) * 134217728 + nextBits(27)) / 9007199254740992;
    gen.integer = (min: number, maxExclusive: number): number => {
      const range = maxExclusive - min;
      if ((range & -range) === range)
        return min + Math.floor((range * nextBits(31)) / 2147483648);
      let bits = nextBits(31);
      let val = bits % range;
      while (bits - val + (range - 1) < 0) {
        bits = nextBits(31);
        val = bits % range;
      }
      return min + val;
    };
    return gen;
  }
  throw new Error(`Unknown generator: ${name}`);
}
export const GENERATOR_NAMES = [
  "python_random",
  "numpy_legacy_randomstate",
  "numpy_pcg64",
  "numpy_pcg64dxsm",
  "r_mersenne_twister",
  "mulberry32",
  "splitmix32",
  "xoshiro128",
  "xoshiro256",
  "sfc32",
  "jsf32",
  "lcg_glibc",
  "lcg_msvc",
  "java_random",
];
export function createGenerator(name: string, seed: number): RandomGenerator {
  if (name === "python_random") return new PythonRandom(seed);
  if (name === "numpy_legacy_randomstate") return new NumpyLegacy(seed);
  if (name === "numpy_pcg64") return new NumpyPcg64(seed, false);
  if (name === "numpy_pcg64dxsm") return new NumpyPcg64(seed, true);
  if (name === "r_mersenne_twister") return new RRandom(seed);
  return makeSimple(name, seed);
}
export function generatorSample(
  gen: RandomGenerator,
  n: number,
  k: number,
  variant: string,
): number[] {
  if (gen instanceof PythonRandom) return gen.sampleIndices(n, k);
  if (gen instanceof RRandom)
    return variant === "rounding" ? gen.sampleRounding(n, k) : gen.sampleRejection(n, k);
  return gen.permutation(n).slice(0, k);
}
