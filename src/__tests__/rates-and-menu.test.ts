import { describe, expect, test } from "bun:test";
import {
  buildTokenRateChart,
  localMidnightMs,
  parseDateKeyToDayNumber,
  recordDailyModelTokens,
  ymdToDayNumber,
} from "../rates";
import {
  buildActionMenuOptions,
  findNextEnabledIndex,
  pickNextFocus,
  type ActionMenuConfig,
  type ActionMenuState,
} from "../cli-menu";
import { generateTokenRateImage } from "../image/generator";

describe("buildTokenRateChart", () => {
  test("computes 3-day weighted mean, respects first-use boundaries, and handles elapsed today", () => {
    const first = ymdToDayNumber(2026, 2, 1);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();

    // Day 0..3: Model A has 86400 tokens/day (= 1 tok/s on full days); Model B starts on day 2
    for (let offset = 0; offset < 4; offset++) {
      recordDailyModelTokens(dailyTotals, dailyByModel, first + offset, "Model A", 86_400);
    }
    recordDailyModelTokens(dailyTotals, dailyByModel, first + 2, "Model B", 86_400);
    recordDailyModelTokens(dailyTotals, dailyByModel, first + 3, "Model B", 3_600);

    // 1 hour into day 3
    const nowMs = localMidnightMs(first + 3) + 3_600_000;
    const chart = buildTokenRateChart({
      year: 2026,
      dailyTotals,
      dailyByModel,
      nowMs,
    });

    expect(chart).not.toBeNull();
    expect(chart!.days).toHaveLength(4);
    expect(chart!.isFullCalendarDays).toBe(false);
    expect(chart!.series.map((s) => s.name)).toEqual(["Model A", "Model B"]);
    expect(chart!.series[1].firstUsageIndex).toBe(2);

    // Day 1 cannot borrow from Day 2 because Model B starts on Day 2
    expect(chart!.days[1].seriesSmooth[1]).toBe(0);
    // Day 2: Model B = 1 tok/s, Day 3 elapsed = 3600s -> Model B = 3600 / 3600 = 1 tok/s
    expect(chart!.days[2].seriesSmooth[1]).toBeCloseTo(1, 6);
    // Day 3: Model A = 86400 / 3600 = 24 tok/s, Model B = 1 tok/s -> totalRaw = 25 tok/s
    expect(chart!.days[3].seconds).toBeCloseTo(3600, 6);
    expect(chart!.days[3].totalRaw).toBeCloseTo(25, 6);
    expect(chart!.peakIndex).toBe(3);
  });

  test("treats activity hints without tokens as missing days and idle days as zero", () => {
    const start = ymdToDayNumber(2026, 8, 1);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();

    recordDailyModelTokens(dailyTotals, dailyByModel, start, "Model A", 86_400);
    // start + 1: idle day (no tokens, no activity hint -> 0 tok/s)
    // start + 2: missing day (activity hint, no tokens -> null)
    recordDailyModelTokens(dailyTotals, dailyByModel, start + 3, "Model A", 86_400 * 2);

    const chart = buildTokenRateChart({
      year: 2026,
      dailyTotals,
      dailyByModel,
      activityHintDays: new Set([start, start + 2, start + 3]),
      nowMs: localMidnightMs(start + 3) + 86_400_000 - 1000,
    });

    expect(chart).not.toBeNull();
    expect(chart!.activeDays).toBe(2);
    expect(chart!.missingDays).toBe(1);
    expect(chart!.isFullCalendarDays).toBe(false);
    expect(chart!.days[1].totalTokens).toBe(0);
    expect(chart!.days[1].missing).toBe(false);
    expect(chart!.days[2].totalTokens).toBeNull();
    expect(chart!.days[2].totalSmooth).toBeNull();
    expect(chart!.days[2].missing).toBe(true);
    // Day 3 isolated from missing Day 2 on the left -> smooth equals raw (~2 tok/s)
    expect(chart!.days[3].totalSmooth).toBeCloseTo(2, 3);
  });

  test("caps the window to the trailing 360 days and ranks top 3 models within the window", () => {
    const jan1 = ymdToDayNumber(2025, 1, 1);
    const dec31 = ymdToDayNumber(2025, 12, 31);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();

    // Huge day outside the trailing 360-day window
    recordDailyModelTokens(dailyTotals, dailyByModel, jan1, "Ancient Giant", 99_000_000);
    for (let d = dec31 - 10; d <= dec31; d++) {
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 1", 400);
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 2", 300);
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 3", 200);
      recordDailyModelTokens(dailyTotals, dailyByModel, d, "Model 4", 100);
    }

    const chart = buildTokenRateChart({
      year: 2025,
      dailyTotals,
      dailyByModel,
      nowMs: localMidnightMs(dec31 + 10),
    });

    expect(chart).not.toBeNull();
    expect(chart!.isFullCalendarDays).toBe(true);
    expect(chart!.days).toHaveLength(360);
    expect(chart!.days[0].dayNumber).toBe(ymdToDayNumber(2025, 1, 6));
    expect(chart!.days[chart!.days.length - 1].dayNumber).toBe(dec31);
    expect(chart!.series.map((s) => s.name)).toEqual(["Model 1", "Model 2", "Model 3"]);
    expect(chart!.hasOtherModels).toBe(true);
    expect(chart!.totalTokens).toBe(11 * 1000);
  });

  test("returns null for future years or empty usage and parses YYYY-MM-DD safely", () => {
    expect(parseDateKeyToDayNumber("2026-08-18")).toBe(ymdToDayNumber(2026, 8, 18));
    expect(parseDateKeyToDayNumber("invalid")).toBeNull();

    const empty = buildTokenRateChart({
      year: 2026,
      dailyTotals: new Map(),
      dailyByModel: new Map(),
      nowMs: localMidnightMs(ymdToDayNumber(2026, 6, 1)),
    });
    expect(empty).toBeNull();

    const future = buildTokenRateChart({
      year: 2027,
      dailyTotals: new Map([[ymdToDayNumber(2027, 1, 1), 100]]),
      dailyByModel: new Map(),
      nowMs: localMidnightMs(ymdToDayNumber(2026, 12, 19)),
    });
    expect(future).toBeNull();
  });
});

describe("CLI action menu", () => {
  const baseConfig: ActionMenuConfig = {
    wrappedFilename: "cc-wrapped-2026.png",
    rateFilename: "cc-token-rate-2026.png",
    hasTokenRate: true,
    dashboardHint: "explore sessions, projects & models",
  };

  test("keeps completed actions visible as disabled and skips them during cursor navigation", () => {
    const state: ActionMenuState = {
      wrappedSaved: false,
      hasRateImage: false,
      rateSaved: false,
      dashboardOpened: false,
      shared: false,
      clipboardCard: "wrapped",
    };

    const initial = buildActionMenuOptions(state, baseConfig);
    expect(initial.map((o) => o.value)).toEqual([
      "save-wrapped",
      "show-rate",
      "dashboard",
      "share",
      "done",
    ]);
    expect(initial.every((o) => !o.disabled)).toBe(true);
    expect(initial.find((o) => o.value === "share")?.hint).toBe("clipboard: wrapped card");

    // Save wrapped -> stays in list as disabled; focus jumps to show-rate
    state.wrappedSaved = true;
    expect(pickNextFocus("save-wrapped", state, baseConfig)).toBe("show-rate");
    const afterSaveWrapped = buildActionMenuOptions(state, baseConfig);
    expect(afterSaveWrapped[0]).toMatchObject({ value: "save-wrapped", disabled: true, hint: "saved" });
    // Moving up from show-rate (index 1) wraps past disabled save-wrapped (index 0) to done (index 4)
    expect(findNextEnabledIndex(afterSaveWrapped, 1, -1)).toBe(4);

    // Show token rate -> stays in list as disabled; save-rate and copy-wrapped appear below it
    state.hasRateImage = true;
    state.clipboardCard = "rate";
    const afterRate = buildActionMenuOptions(state, baseConfig);
    expect(afterRate.map((o) => o.value)).toEqual([
      "save-wrapped",
      "show-rate",
      "save-rate",
      "copy-wrapped",
      "dashboard",
      "share",
      "done",
    ]);
    expect(afterRate.find((o) => o.value === "show-rate")?.disabled).toBe(true);
    expect(afterRate.find((o) => o.value === "save-rate")?.disabled).toBe(false);
    expect(afterRate.find((o) => o.value === "share")?.hint).toBe("clipboard: token rate card");
    expect(pickNextFocus("show-rate", state, baseConfig)).toBe("save-rate");

    // Save rate (wrapped already saved) -> save-rate stays visible as disabled; focus jumps to dashboard
    state.rateSaved = true;
    expect(pickNextFocus("save-rate", state, baseConfig)).toBe("dashboard");
    const afterSaveRate = buildActionMenuOptions(state, baseConfig);
    expect(afterSaveRate.find((o) => o.value === "save-rate")).toMatchObject({
      disabled: true,
      hint: "saved",
    });
    // Moving down from done wraps past disabled save-wrapped, show-rate, save-rate -> lands on copy-wrapped (index 3)
    expect(findNextEnabledIndex(afterSaveRate, afterSaveRate.length - 1, 1)).toBe(3);
  });

  test("omits token rate option when no rate data exists and handles missing clipboard", () => {
    const config: ActionMenuConfig = { ...baseConfig, hasTokenRate: false };
    const state: ActionMenuState = {
      wrappedSaved: false,
      hasRateImage: false,
      rateSaved: false,
      dashboardOpened: false,
      shared: false,
      clipboardCard: null,
    };

    const options = buildActionMenuOptions(state, config);
    expect(options.map((o) => o.value)).toEqual(["save-wrapped", "dashboard", "share", "done"]);
    expect(options.find((o) => o.value === "share")?.hint).toBe("attach your saved image");

    state.wrappedSaved = true;
    expect(pickNextFocus("save-wrapped", state, config)).toBe("dashboard");
  });
});

describe("generateTokenRateImage", () => {
  test("renders valid PNG buffers twice in the same process without re-initializing wasm", async () => {
    const start = ymdToDayNumber(2026, 10, 1);
    const dailyTotals = new Map<number, number>();
    const dailyByModel = new Map<number, Map<string, number>>();
    for (let i = 0; i < 10; i++) {
      recordDailyModelTokens(dailyTotals, dailyByModel, start + i, "Claude Opus 5.5", 10_000_000 * (i + 1));
      if (i >= 4) {
        recordDailyModelTokens(dailyTotals, dailyByModel, start + i, "Claude Fable 5.2", 5_000_000 * i);
      }
    }

    const chart = buildTokenRateChart({
      year: 2026,
      dailyTotals,
      dailyByModel,
      nowMs: localMidnightMs(start + 10),
    })!;

    const first = await generateTokenRateImage(chart);
    const second = await generateTokenRateImage(chart);
    const pngMagic = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    expect(first.fullSize.subarray(0, 8)).toEqual(pngMagic);
    expect(first.displaySize.subarray(0, 8)).toEqual(pngMagic);
    expect(second.fullSize.subarray(0, 8)).toEqual(pngMagic);
    expect(first.fullSize.length).toBeGreaterThan(10_000);
  });
});
