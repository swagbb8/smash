import { describe, expect, it } from "vitest";
import { assertSimulationDatabase, parseCount, DEFAULT_COUNT, MAX_COUNT } from "../../../scripts/simulate-catalog";

// Pure checks only: no database connection is opened.
describe("simulation script safety guard", () => {
  const base = "postgresql://smash:smash_dev@localhost:5432";

  it("accepts databases whose name contains sim or test as a word", () => {
    expect(assertSimulationDatabase(`${base}/smash_w1_sim?schema=public`)).toBe("smash_w1_sim");
    expect(assertSimulationDatabase(`${base}/smash_w1_test?schema=public`)).toBe("smash_w1_test");
    expect(assertSimulationDatabase(`${base}/sim-scale`)).toBe("sim-scale");
    expect(assertSimulationDatabase(`${base}/smash_w9_bench?schema=public`)).toBe("smash_w9_bench");
  });

  it("refuses names without the word sim or test, including look-alikes", () => {
    for (const name of ["smash_w1", "smash_market", "smash_w10", "simulation_prod", "latest_orders", "contest_shop", "benchmark_prod", "workbench"]) {
      expect(() => assertSimulationDatabase(`${base}/${name}?schema=public`)).toThrow(/must contain the word "sim", "test" or "bench"/);
    }
  });

  it("refuses a URL that cannot be parsed", () => {
    expect(() => assertSimulationDatabase("not a url")).toThrow(/could not be parsed/);
  });
});

describe("simulation count", () => {
  it("defaults to 10000 and accepts up to 1000000", () => {
    expect(parseCount(undefined)).toBe(DEFAULT_COUNT);
    expect(DEFAULT_COUNT).toBe(10_000);
    expect(parseCount("1")).toBe(1);
    expect(parseCount(String(MAX_COUNT))).toBe(1_000_000);
  });

  it("refuses zero, negatives, fractions, text and anything above one million", () => {
    for (const bad of ["0", "-5", "2.5", "abc", "1000001"]) {
      expect(() => parseCount(bad)).toThrow(/integer from 1 to 1000000/);
    }
  });
});
