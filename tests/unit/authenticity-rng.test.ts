import { describe, it, expect } from "vitest";
import {
  createGenerator,
  generatorSample,
  GENERATOR_NAMES,
} from "../../src/integrity/rng";

// Reference values were cross-checked against the language documentation
// examples and a local reference runtime for Python and NumPy, and against
// published R output for set.seed(42). Simple JavaScript generators use the
// seeding convention stated in docs/authenticity.md.
function seq(name: string, seed: number, n: number, kind: "random" | "normal") {
  const gen = createGenerator(name, seed);
  return Array.from({ length: n }, () => gen[kind]());
}
function close(actual: number[], expected: number[], digits = 12) {
  actual.forEach((v, i) => expect(v).toBeCloseTo(expected[i]!, digits));
}

describe("seed replay generators", () => {
  it("lists every implemented generator once", () => {
    expect(new Set(GENERATOR_NAMES).size).toBe(GENERATOR_NAMES.length);
    expect(GENERATOR_NAMES).toContain("python_random");
    expect(GENERATOR_NAMES).toContain("r_mersenne_twister");
  });
  it("matches Python random with seed 42", () => {
    close(
      seq("python_random", 42, 5, "random"),
      [
        0.6394267984578837, 0.025010755222666936, 0.27502931836911926,
        0.22321073814882275, 0.7364712141640124,
      ],
    );
  });
  it("matches Python gauss with its cached second value", () => {
    close(
      seq("python_random", 42, 5, "normal"),
      [
        -0.14409032957792836, -0.1729036003315193, -0.11131586156766246,
        0.7019837250988631, -0.12758828378288709,
      ],
    );
  });
  it("matches Python randint and shuffle", () => {
    const gen = createGenerator("python_random", 42);
    expect(Array.from({ length: 5 }, () => gen.integer(1, 11))).toEqual([2, 1, 5, 4, 4]);
    const gen2 = createGenerator("python_random", 42);
    expect(gen2.shuffle([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toEqual([
      8, 4, 3, 9, 6, 7, 10, 5, 1, 2,
    ]);
  });
  it("matches NumPy legacy RandomState with seed 42", () => {
    close(
      seq("numpy_legacy_randomstate", 42, 5, "random"),
      [
        0.3745401188473625, 0.9507143064099162, 0.7319939418114051, 0.5986584841970366,
        0.15601864044243652,
      ],
    );
    close(
      seq("numpy_legacy_randomstate", 42, 5, "normal"),
      [
        0.4967141530112327, -0.13826430117118466, 0.6476885381006925, 1.5230298564080254,
        -0.23415337472333597,
      ],
    );
    const gen = createGenerator("numpy_legacy_randomstate", 42);
    expect(Array.from({ length: 5 }, () => gen.integer(1, 11))).toEqual([7, 4, 8, 5, 7]);
    expect(createGenerator("numpy_legacy_randomstate", 42).permutation(10)).toEqual([
      8, 1, 5, 0, 7, 2, 9, 4, 3, 6,
    ]);
  });
  it("matches NumPy Generator PCG64 with seed 42", () => {
    close(
      seq("numpy_pcg64", 42, 5, "random"),
      [
        0.7739560485559633, 0.4388784397520523, 0.8585979199113825, 0.6973680290593639,
        0.09417734788764953,
      ],
    );
    close(
      seq("numpy_pcg64", 42, 5, "normal"),
      [
        0.3047170797534314, -1.0399841062404955, 0.7504511958064572, 0.9405647163912139,
        -1.9510351886538364,
      ],
      9,
    );
    const gen = createGenerator("numpy_pcg64", 42);
    expect(Array.from({ length: 5 }, () => gen.integer(1, 11))).toEqual([1, 8, 7, 5, 5]);
    expect(createGenerator("numpy_pcg64", 42).permutation(10)).toEqual([
      5, 6, 0, 7, 3, 2, 4, 9, 1, 8,
    ]);
  });
  it("matches NumPy Generator PCG64DXSM with seed 42", () => {
    close(
      seq("numpy_pcg64dxsm", 42, 5, "random"),
      [
        0.6684007764691958, 0.00680500951834906, 0.6579981066789486, 0.37125421479459286,
        0.20666724566918737,
      ],
    );
  });
  it("matches R runif and rnorm with set.seed(42)", () => {
    close(
      seq("r_mersenne_twister", 42, 5, "random"),
      [
        0.9148060434963554, 0.9370754132978618, 0.2861395347863436, 0.8304476260673255,
        0.6417455188930035,
      ],
      9,
    );
    close(
      seq("r_mersenne_twister", 42, 5, "normal"),
      [
        1.3709584382000672, -0.5646981841648778, 0.36312841105610405, 0.6328626037781814,
        0.4042683200187565,
      ],
      6,
    );
  });
  it("matches R sample under both sample.kind settings", () => {
    const rejection = generatorSample(
      createGenerator("r_mersenne_twister", 42),
      10,
      10,
      "rejection",
    ).map((v) => v + 1);
    expect(rejection).toEqual([1, 5, 10, 8, 2, 4, 6, 9, 7, 3]);
    const rounding = generatorSample(
      createGenerator("r_mersenne_twister", 42),
      10,
      10,
      "rounding",
    ).map((v) => v + 1);
    expect(rounding).toEqual([10, 9, 3, 6, 4, 8, 5, 1, 2, 7]);
  });
  it("matches Java Random nextDouble with seed 42", () => {
    close(
      seq("java_random", 42, 5, "random"),
      [
        0.7275636800328681, 0.6832234717598454, 0.30871945533265976, 0.27707849007413665,
        0.6655489517945736,
      ],
    );
  });
  it("produces values in range for the simple seeded generators", () => {
    for (const name of [
      "mulberry32",
      "splitmix32",
      "xoshiro128",
      "xoshiro256",
      "sfc32",
      "jsf32",
      "lcg_glibc",
      "lcg_msvc",
    ]) {
      const values = seq(name, 42, 50, "random");
      expect(values.every((v) => v >= 0 && v < 1)).toBe(true);
      expect(new Set(values).size).toBeGreaterThan(40);
      const again = seq(name, 42, 50, "random");
      expect(again).toEqual(values);
    }
  });
  it("rejects an unknown generator name", () => {
    expect(() => createGenerator("not_a_generator", 1)).toThrow();
  });
});
