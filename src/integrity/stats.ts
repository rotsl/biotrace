export function mean(v: number[]): number {
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}
export function variance(v: number[], sample = true): number {
  if (v.length < (sample ? 2 : 1)) return NaN;
  const m = mean(v);
  return v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - (sample ? 1 : 0));
}
export function sd(v: number[]): number {
  return Math.sqrt(variance(v));
}
export function median(v: number[]): number {
  if (!v.length) return NaN;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}
export function quantile(v: number[], q: number): number {
  const s = [...v].sort((a, b) => a - b);
  if (!s.length) return NaN;
  const p = (s.length - 1) * q;
  const lo = Math.floor(p);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (p - lo);
}
export function erf(x: number): number {
  const s = x < 0 ? -1 : 1;
  x = Math.abs(x);
  const t = 1 / (1 + 0.3275911 * x);
  const y =
    1 -
    ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t *
      Math.exp(-x * x);
  return s * y;
}
export function normalCdf(x: number): number {
  return 0.5 * (1 + erf(x / Math.SQRT2));
}
export function normalInv(p: number): number {
  if (p <= 0) return -Infinity;
  if (p >= 1) return Infinity;
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ];
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ];
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ];
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416,
  ];
  const plow = 0.02425;
  let q: number;
  const r = (p - 0.5) * (p - 0.5);
  if (p < plow) {
    q = Math.sqrt(-2 * Math.log(p));
    return (
      (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1)
    );
  }
  if (p > 1 - plow) return -normalInv(1 - p);
  q = p - 0.5;
  return (
    ((((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q) /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1)
  );
}
function gammaP(a: number, x: number): number {
  if (x <= 0) return 0;
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let i = 0; i < 200; i++) {
      ap++;
      del *= x / ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-12) break;
    }
    return sum * Math.exp(-x + a * Math.log(x) - lgamma(a));
  }
  let b = x + 1 - a;
  let c = 1e300;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 200; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    c = b + an / c;
    if (Math.abs(c) < 1e-300) c = 1e-300;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-12) break;
  }
  return 1 - Math.exp(-x + a * Math.log(x) - lgamma(a)) * h;
}
export function lgamma(x: number): number {
  const c = [
    0.9999999999998099, 676.5203681218851, -1259.1392167224028, 771.3234287776531,
    -176.6150291621406, 12.507343278686905, -0.13857109526572012, 9.984369578019572e-6,
    1.5056327351493116e-7,
  ];
  if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - lgamma(1 - x);
  x -= 1;
  let a = c[0]!;
  const t = x + 7.5;
  for (let i = 1; i < 9; i++) a += c[i]! / (x + i);
  return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
}
export function chiSquareP(stat: number, df: number): number {
  return Math.max(0, Math.min(1, 1 - gammaP(df / 2, stat / 2)));
}
export function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(
    lgamma(a + b) - lgamma(a) - lgamma(b) + a * Math.log(x) + b * Math.log(1 - x),
  );
  const cf = (aa: number, bb: number, xx: number): number => {
    const qab = aa + bb;
    const qap = aa + 1;
    const qam = aa - 1;
    let c = 1;
    let d = 1 - (qab * xx) / qap;
    if (Math.abs(d) < 1e-300) d = 1e-300;
    d = 1 / d;
    let h = d;
    for (let m = 1; m < 200; m++) {
      const m2 = 2 * m;
      let aa2 = (m * (bb - m) * xx) / ((qam + m2) * (aa + m2));
      d = 1 + aa2 * d;
      if (Math.abs(d) < 1e-300) d = 1e-300;
      c = 1 + aa2 / c;
      if (Math.abs(c) < 1e-300) c = 1e-300;
      d = 1 / d;
      h *= d * c;
      aa2 = (-(aa + m) * (qab + m) * xx) / ((aa + m2) * (qap + m2));
      d = 1 + aa2 * d;
      if (Math.abs(d) < 1e-300) d = 1e-300;
      c = 1 + aa2 / c;
      if (Math.abs(c) < 1e-300) c = 1e-300;
      d = 1 / d;
      const del = d * c;
      h *= del;
      if (Math.abs(del - 1) < 1e-12) break;
    }
    return h;
  };
  if (x < (a + 1) / (a + b + 2)) return (bt * cf(a, b, x)) / a;
  return 1 - (bt * cf(b, a, 1 - x)) / b;
}
export function tP(t: number, df: number): number {
  return betaInc(df / 2, 0.5, df / (df + t * t));
}
export function fP(f: number, d1: number, d2: number): number {
  return 1 - betaInc(d1 / 2, d2 / 2, (d1 * f) / (d1 * f + d2));
}
export function ksNormal(v: number[]): { statistic: number; p: number } {
  const m = mean(v);
  const s = sd(v);
  if (!s) return { statistic: 1, p: 0 };
  const sorted = [...v].sort((a, b) => a - b);
  let d = 0;
  sorted.forEach((x, i) => {
    const cdf = normalCdf((x - m) / s);
    d = Math.max(
      d,
      Math.abs((i + 1) / sorted.length - cdf),
      Math.abs(cdf - i / sorted.length),
    );
  });
  // Lilliefors-style correction is approximated by reducing effective n.
  const n = sorted.length;
  const lambda = (Math.sqrt(n) + 0.12 + 0.11 / Math.sqrt(n)) * d;
  let p = 0;
  for (let k = 1; k <= 100; k++)
    p += 2 * (k % 2 ? 1 : -1) * Math.exp(-2 * k * k * lambda * lambda);
  return { statistic: d, p: Math.max(0, Math.min(1, p)) };
}
export function andersonNormal(v: number[]): { statistic: number; p: number } {
  const m = mean(v);
  const s = sd(v);
  const z = [...v]
    .sort((a, b) => a - b)
    .map((x) => Math.min(0.999999, Math.max(0.000001, normalCdf((x - m) / s))));
  const n = z.length;
  let sum = 0;
  for (let i = 0; i < n; i++)
    sum += (2 * (i + 1) - 1) * (Math.log(z[i]!) + Math.log(1 - z[n - 1 - i]!));
  const a2 = -n - sum / n;
  const adj = a2 * (1 + 0.75 / n + 2.25 / (n * n));
  let p: number;
  if (adj < 0.2) p = 1 - Math.exp(-13.436 + 101.14 * adj - 223.73 * adj * adj);
  else if (adj < 0.34) p = 1 - Math.exp(-8.318 + 42.796 * adj - 59.938 * adj * adj);
  else if (adj < 0.6) p = Math.exp(0.9177 - 4.279 * adj - 1.38 * adj * adj);
  else p = Math.exp(1.2937 - 5.709 * adj + 0.0186 * adj * adj);
  return { statistic: adj, p: Math.max(0, Math.min(1, p)) };
}
export function correlation(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  if (n < 3) return NaN;
  const ma = mean(a.slice(0, n));
  const mb = mean(b.slice(0, n));
  let num = 0;
  let da = 0;
  let db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i]! - ma) * (b[i]! - mb);
    da += (a[i]! - ma) ** 2;
    db += (b[i]! - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : NaN;
}
export function benjaminiHochberg(p: Array<number | null>): Array<number | null> {
  const indexed = p.map((v, i) => ({ v, i })).filter((x) => x.v !== null) as Array<{
    v: number;
    i: number;
  }>;
  indexed.sort((a, b) => a.v - b.v);
  const out: Array<number | null> = p.map(() => null);
  let prev = 1;
  for (let k = indexed.length - 1; k >= 0; k--) {
    const q = Math.min(prev, (indexed[k]!.v * indexed.length) / (k + 1));
    prev = q;
    out[indexed[k]!.i] = Math.min(1, q);
  }
  return out;
}
export function chiSquareCounts(
  observed: number[],
  expected: number[],
): { statistic: number; p: number } {
  let stat = 0;
  observed.forEach((o, i) => {
    const e = expected[i]!;
    if (e > 0) stat += (o - e) ** 2 / e;
  });
  return { statistic: stat, p: chiSquareP(stat, Math.max(1, observed.length - 1)) };
}
export function runsTest(v: number[]): { statistic: number; p: number } {
  const med = median(v);
  const signs = v.filter((x) => x !== med).map((x) => (x > med ? 1 : 0));
  const n1 = signs.filter((x) => x === 1).length;
  const n2 = signs.length - n1;
  if (!n1 || !n2) return { statistic: 1, p: 0 };
  let runs = 1;
  for (let i = 1; i < signs.length; i++) if (signs[i] !== signs[i - 1]) runs++;
  const mu = (2 * n1 * n2) / (n1 + n2) + 1;
  const sigma = Math.sqrt(
    (2 * n1 * n2 * (2 * n1 * n2 - n1 - n2)) / ((n1 + n2) ** 2 * (n1 + n2 - 1)),
  );
  const z = sigma ? (runs - mu) / sigma : 0;
  return { statistic: runs, p: 2 * (1 - normalCdf(Math.abs(z))) };
}
export function roundTo(x: number, places: number): number {
  const f = 10 ** places;
  return Math.round(x * f) / f;
}
export function decimalPlaces(raw: string): number | null {
  const t = raw.trim().replace(/^[+-]/, "");
  if (/[eE]/.test(t)) {
    const m = t.match(/\.(\d+)[eE]/);
    return m ? m[1]!.length : 0;
  }
  const m = t.match(/[.,](\d+)$/);
  return m ? m[1]!.length : /^\d+$/.test(t) ? 0 : null;
}
