// bridgePair on its own (owner decision, 26 Nov 2026; src/worker/bridge.ts). The route test in
// test/worker/slices.test.ts shows a bridge pair arrives; these pin down which pair it picks.
import { describe, expect, it } from "vitest";
import { PAIRING } from "../../src/rating/config";
import { pairKey, type IssuedPair, type PairingState } from "../../src/rating/pairs";
import { bridgePair } from "../../src/worker/bridge";

function state(mine: string[], outside: string[], o: Partial<PairingState> = {}): PairingState {
  const all = [...mine, ...outside];
  return {
    items: mine,
    beta: new Map(all.map((id) => [id, 0])),
    se: new Map(all.map((id) => [id, 1])),
    games: new Map(all.map((id) => [id, 0])),
    done: new Set(),
    history: [],
    repeated: new Set(),
    trials: 0,
    ...o,
  } as PairingState;
}

/** A fixed sequence, so a test can say which draw it wants. */
const seq = (...xs: number[]) => {
  let k = 0;
  return () => xs[k++ % xs.length];
};

describe("bridgePair", () => {
  it("always sets one question of the set beside one in play outside it", () => {
    const st = state(["a", "b", "c"], ["x", "y"]);
    for (let k = 0; k < 50; k++) {
      const p = bridgePair(st, [], Math.random)!;
      const sides = [p.left, p.right];
      expect(sides.filter((id) => ["a", "b", "c"].includes(id))).toHaveLength(1);
      expect(sides.filter((id) => ["x", "y"].includes(id))).toHaveLength(1);
      expect(p.isRepeat).toBe(false);
    }
  });

  it("gives nothing when no question outside the set is in play, or the judge has seen every bridging pair", () => {
    expect(bridgePair(state(["a", "b"], []), [], Math.random)).toBeNull();
    const done = new Set([pairKey("a", "x"), pairKey("b", "x")]);
    expect(bridgePair(state(["a", "b"], ["x"], { done }), [], Math.random)).toBeNull();
  });

  it("never repeats a pair already in the batch", () => {
    const issued: IssuedPair[] = [{ left: "a", right: "x", isRepeat: false, reason: "info" }];
    for (let k = 0; k < 30; k++) {
      const p = bridgePair(state(["a", "b"], ["x"]), issued, Math.random)!;
      expect(pairKey(p.left, p.right)).toBe(pairKey("b", "x"));
    }
  });

  it("passes over a question already in the batch MAX_PER_ITEM_PER_BATCH times while another will do, and uses it when none will", () => {
    const full: IssuedPair[] = Array.from({ length: PAIRING.MAX_PER_ITEM_PER_BATCH }, (_, k) => ({ left: "a", right: `z${k}`, isRepeat: false, reason: "info" }));
    for (let k = 0; k < 30; k++) {
      const p = bridgePair(state(["a", "b"], ["x"]), full, Math.random)!;
      expect([p.left, p.right]).toContain("b");
    }
    // Only "a" is in the set: the full question is used rather than give no bridge pair.
    const p = bridgePair(state(["a"], ["x"]), full, Math.random)!;
    expect(pairKey(p.left, p.right)).toBe(pairKey("a", "x"));
  });

  it("weights a pair by p(1 - p)(se_a^2 + se_b^2): an even, unsettled pair is picked, a lopsided settled one is not", () => {
    // a vs x: even odds, large SEs (weight 0.25 * 8 = 2). b vs x: beta 6 apart, small SEs (weight about 0.0025 * 0.02).
    const st = state(["a", "b"], ["x"], {
      beta: new Map([["a", 0], ["b", 6], ["x", 0]]),
      se: new Map([["a", 2], ["b", 0.1], ["x", 0]]),
    });
    let even = 0;
    for (let k = 0; k < 200; k++) {
      const p = bridgePair(st, [], Math.random)!;
      if (pairKey(p.left, p.right) === pairKey("a", "x")) even++;
    }
    expect(even).toBeGreaterThan(195);
  });

  it("falls back to an even draw when every weight is zero, and picks the side order from the draw", () => {
    const st = state(["a", "b"], ["x"], { se: new Map([["a", 0], ["b", 0], ["x", 0]]) });
    const first = bridgePair(st, [], seq(0.1, 0.1))!;
    const second = bridgePair(st, [], seq(0.9, 0.9))!;
    expect(pairKey(first.left, first.right)).toBe(pairKey("a", "x"));
    expect(pairKey(second.left, second.right)).toBe(pairKey("b", "x"));
    expect(first.left).toBe("a");
    expect(second.left).toBe("x");
  });
});
