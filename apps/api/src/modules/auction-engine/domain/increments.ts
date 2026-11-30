/**
 * Bid increment schedule (BidIncrementService).
 *
 * A schedule is an ordered list of bands. Band i covers the half-open interval
 * [fromMinor, toMinor): the lower bound is INCLUSIVE, the upper bound EXCLUSIVE, and the last band
 * is open-ended (toMinor = null). Bands must start at 0, be contiguous (no gaps, no overlaps) and
 * have positive increments. The increment that applies to an amount is the increment of the band
 * containing that amount, so at a boundary the HIGHER band applies (e.g. with bands
 * [0,100)→10 and [100,500)→25, the next bid after 90 is 100 and after 100 is 125).
 *
 * The "ladder" of a lot is the sequence of valid amounts reachable from its opening bid by
 * repeatedly adding the increment that applies at the current amount. With the REJECT
 * off-increment policy every direct bid and every maximum must lie on the ladder.
 */
import { MAX_MINOR } from "./money.js";

export interface IncrementBand {
  fromMinor: bigint;
  toMinor: bigint | null;
  incrementMinor: bigint;
}

export class InvalidScheduleError extends Error {
  constructor(readonly issue: string) {
    super(`INVALID_INCREMENT_SCHEDULE: ${issue}`);
    this.name = "InvalidScheduleError";
  }
}

export const MAX_BANDS = 30;

export class IncrementSchedule {
  readonly bands: readonly IncrementBand[];

  constructor(bands: readonly IncrementBand[]) {
    IncrementSchedule.validate(bands);
    this.bands = bands.map((b) => ({ ...b }));
  }

  /** Throws InvalidScheduleError describing the first problem found. */
  static validate(bands: readonly IncrementBand[]): void {
    if (bands.length === 0) throw new InvalidScheduleError("EMPTY");
    if (bands.length > MAX_BANDS) throw new InvalidScheduleError("TOO_MANY_BANDS");
    let expectedFrom = 0n;
    bands.forEach((b, i) => {
      if (b.fromMinor !== expectedFrom) throw new InvalidScheduleError(i === 0 ? "MUST_START_AT_ZERO" : `GAP_OR_OVERLAP_AT_BAND_${i}`);
      if (b.incrementMinor <= 0n) throw new InvalidScheduleError(`NON_POSITIVE_INCREMENT_AT_BAND_${i}`);
      if (b.incrementMinor > MAX_MINOR) throw new InvalidScheduleError(`INCREMENT_TOO_LARGE_AT_BAND_${i}`);
      const last = i === bands.length - 1;
      if (last && b.toMinor !== null) throw new InvalidScheduleError("LAST_BAND_MUST_BE_OPEN_ENDED");
      if (!last && b.toMinor === null) throw new InvalidScheduleError(`ONLY_LAST_BAND_MAY_BE_OPEN_ENDED_${i}`);
      if (b.toMinor !== null && b.toMinor <= b.fromMinor) throw new InvalidScheduleError(`EMPTY_BAND_${i}`);
      if (b.toMinor !== null && b.toMinor > MAX_MINOR) throw new InvalidScheduleError(`BOUND_TOO_LARGE_AT_BAND_${i}`);
      expectedFrom = b.toMinor ?? 0n;
    });
  }

  /**
   * Builds a schedule from the package-02 increment table ([{fromMinor, incrementMinor}], each
   * band ending where the next starts). An empty table yields the platform default.
   */
  static fromStartPoints(rows: readonly { fromMinor: bigint; incrementMinor: bigint }[]): IncrementSchedule {
    if (rows.length === 0) return DEFAULT_SCHEDULE;
    return new IncrementSchedule(rows.map((r, i) => ({ fromMinor: r.fromMinor, toMinor: rows[i + 1]?.fromMinor ?? null, incrementMinor: r.incrementMinor })));
  }

  bandIndexOf(amount: bigint): number {
    if (amount < 0n) throw new RangeError("negative amount");
    for (let i = this.bands.length - 1; i >= 0; i--) {
      if (amount >= this.bands[i]!.fromMinor) return i;
    }
    return 0;
  }

  /** Increment applying at `amount` (band containing it; boundary belongs to the higher band). */
  incrementAt(amount: bigint): bigint {
    return this.bands[this.bandIndexOf(amount)]!.incrementMinor;
  }

  /** Smallest valid amount strictly above an accepted price: price + increment(price). */
  nextAbove(price: bigint): bigint {
    return price + this.incrementAt(price);
  }

  /**
   * Whether `amount` lies on the ladder that starts at `opening`. Runs in O(number of bands):
   * inside one band the ladder is an arithmetic progression; the first point at or beyond the
   * band's upper bound continues in the next band with that band's increment.
   */
  isOnLadder(amount: bigint, opening: bigint): boolean {
    if (amount < opening) return false;
    let point = opening;
    for (;;) {
      if (point === amount) return true;
      const band = this.bands[this.bandIndexOf(point)]!;
      const step = band.incrementMinor;
      const upper = band.toMinor;
      if (upper === null || amount < upper) {
        // amount is in this band (or beyond the open-ended band): same progression.
        return (amount - point) % step === 0n;
      }
      // Jump to the first ladder point at or above the band's upper bound.
      const steps = (upper - point + step - 1n) / step;
      point = point + steps * step;
      if (point > amount) return false;
    }
  }

  /** Smallest ladder point >= amount (used to suggest a valid amount; never applied silently). */
  ceilToLadder(amount: bigint, opening: bigint): bigint {
    if (amount <= opening) return opening;
    let point = opening;
    for (;;) {
      const band = this.bands[this.bandIndexOf(point)]!;
      const step = band.incrementMinor;
      const upper = band.toMinor;
      if (upper === null || amount < upper) {
        const steps = (amount - point + step - 1n) / step;
        return point + steps * step;
      }
      const steps = (upper - point + step - 1n) / step;
      point = point + steps * step;
      if (point >= amount) return point;
    }
  }

  toJSON(): { fromMinor: string; toMinor: string | null; incrementMinor: string }[] {
    return this.bands.map((b) => ({ fromMinor: b.fromMinor.toString(), toMinor: b.toMinor?.toString() ?? null, incrementMinor: b.incrementMinor.toString() }));
  }
}

/**
 * Platform default (minor units; e.g. agorot/cents): the example schedule of the phase brief
 * expressed in major units ×100. Houses replace it per auction or with reusable schedules.
 */
export const DEFAULT_SCHEDULE = new IncrementSchedule([
  { fromMinor: 0n, toMinor: 10_000n, incrementMinor: 1_000n }, // 0–99.99 → 10
  { fromMinor: 10_000n, toMinor: 50_000n, incrementMinor: 2_500n }, // 100–499.99 → 25
  { fromMinor: 50_000n, toMinor: 100_000n, incrementMinor: 5_000n }, // 500–999.99 → 50
  { fromMinor: 100_000n, toMinor: 500_000n, incrementMinor: 10_000n }, // 1,000–4,999.99 → 100
  { fromMinor: 500_000n, toMinor: 1_000_000n, incrementMinor: 25_000n }, // 5,000–9,999.99 → 250
  { fromMinor: 1_000_000n, toMinor: 5_000_000n, incrementMinor: 50_000n }, // 10,000–49,999.99 → 500
  { fromMinor: 5_000_000n, toMinor: null, incrementMinor: 100_000n }, // 50,000+ → 1,000
]);
