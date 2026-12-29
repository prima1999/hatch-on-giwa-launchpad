import assert from "node:assert/strict";
import test from "node:test";
import {
  bpsToPercent,
  chooseFeePreset,
  isPlanExpired,
  parseSlippagePercent,
  percentToBps,
  shortAddress,
} from "../src/logic.ts";

test("preferred owner fee converts to 150 bps", () => {
  assert.equal(percentToBps(1.5), 150);
  assert.equal(bpsToPercent(150), "1.5%");
  assert.equal(bpsToPercent(85), "0.85%");
});

test("unsupported preferred fee is never substituted", () => {
  assert.equal(chooseFeePreset(150, [85, 100, 125]), null);
  assert.equal(chooseFeePreset(150, [100, 150, 200]), 150);
});

test("preview expiry is fail-closed at the deadline", () => {
  assert.equal(isPlanExpired(1_000, 999), false);
  assert.equal(isPlanExpired(1_000, 1_000), true);
  assert.equal(isPlanExpired(1_000, 1_001), true);
});

test("slippage bounds are enforced", () => {
  assert.equal(parseSlippagePercent("1"), 100);
  assert.equal(parseSlippagePercent("0.5"), 50);
  assert.throws(() => parseSlippagePercent("0"));
  assert.throws(() => parseSlippagePercent("11"));
});

test("addresses are shortened only for display", () => {
  assert.equal(
    shortAddress("0x35353a2Dab7426EcCAe6f5FB267702a542ab68fA"),
    "0x3535…68fA",
  );
});
