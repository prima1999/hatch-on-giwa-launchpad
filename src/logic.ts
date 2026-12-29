export const PREFERRED_OWNER_FEE_PERCENT = 1.5;
export const FEE_PRESET_CANDIDATES_BPS = [85, 100, 125, 150, 200, 250] as const;

export function percentToBps(percent: number): number {
  if (!Number.isFinite(percent) || percent < 0) {
    throw new Error("Percent must be a non-negative finite number.");
  }
  return Math.round(percent * 100);
}

export function bpsToPercent(bps: number): string {
  if (!Number.isInteger(bps) || bps < 0) {
    throw new Error("Basis points must be a non-negative integer.");
  }
  return `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;
}

export function chooseFeePreset(
  preferredBps: number,
  supportedBps: readonly number[],
): number | null {
  return supportedBps.includes(preferredBps) ? preferredBps : null;
}

export function isPlanExpired(expiresAtMs: number, nowMs: number): boolean {
  return nowMs >= expiresAtMs;
}

export function parseSlippagePercent(value: string): number {
  const percent = Number(value);
  if (!Number.isFinite(percent) || percent < 0.01 || percent > 10) {
    throw new Error("Slippage must be between 0.01% and 10%.");
  }
  return percentToBps(percent);
}

export function shortAddress(address: string): string {
  return address.length > 14
    ? `${address.slice(0, 6)}…${address.slice(-4)}`
    : address;
}
