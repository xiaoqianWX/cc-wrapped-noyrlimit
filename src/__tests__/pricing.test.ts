import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  __testing as pricingTesting,
  calculateCostUSD,
  getModelPricing,
  type ModelPricing,
} from "../pricing";
import {
  MODELS_DEV_URL,
  PRICING_URL,
  installFetchMock,
  jsonResponse,
} from "./helpers";

const cleanups: Array<() => void | Promise<void>> = [];

function registerCleanup(cleanup: () => void | Promise<void>): void {
  cleanups.push(cleanup);
}

beforeEach(() => {
  pricingTesting.resetPricingCache();
});

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }

  pricingTesting.resetPricingCache();
});

describe("getModelPricing", () => {
  test("falls back to models.dev before LiteLLM and prefers first-party providers", async () => {
    const requested: string[] = [];
    registerCleanup(
      installFetchMock((url) => {
        requested.push(url);
        expect(url).toBe(MODELS_DEV_URL);

        return jsonResponse({
          aihubmix: {
            name: "AIHubMix",
            models: {
              "claude-future-6": {
                name: "Claude Future 6",
                cost: { input: 99, output: 199, cache_read: 9, cache_write: 99 },
              },
            },
          },
          anthropic: {
            name: "Anthropic",
            models: {
              "claude-future-6": {
                name: "Claude Future 6",
                cost: {
                  input: 6,
                  output: 30,
                  cache_read: 0.3,
                  cache_write: 7.5,
                  tiers: [
                    {
                      input: 12,
                      output: 45,
                      cache_read: 0.6,
                      cache_write: 15,
                      tier: { type: "context", size: 200_000 },
                    },
                  ],
                },
              },
            },
          },
        });
      })
    );

    const pricing = await getModelPricing("claude-future-6");
    expect(requested).toEqual([MODELS_DEV_URL]);
    expect(pricing).toEqual({
      inputCostPerToken: 6 / 1_000_000,
      inputCostPerTokenAbove200k: null,
      cacheCreationCostPerToken: 7.5 / 1_000_000,
      cacheCreationCostPerTokenAbove200k: null,
      cachedInputCostPerToken: 0.3 / 1_000_000,
      cachedInputCostPerTokenAbove200k: null,
      outputCostPerToken: 30 / 1_000_000,
      outputCostPerTokenAbove200k: null,
      longContextPricing: {
        promptTokenThreshold: 200_000,
        inputCostPerToken: 12 / 1_000_000,
        cacheCreationCostPerToken: 15 / 1_000_000,
        cachedInputCostPerToken: 0.6 / 1_000_000,
        outputCostPerToken: 45 / 1_000_000,
      },
    });
  });

  test("falls back to LiteLLM when models.dev misses and matches exact IDs and aliases", async () => {
    registerCleanup(
      installFetchMock((url) => {
        if (url === MODELS_DEV_URL) {
          return jsonResponse({});
        }
        expect(url).toBe(PRICING_URL);

        return jsonResponse({
          "gpt-4o": {
            input_cost_per_token: 0.1,
            output_cost_per_token: 0.2,
          },
          "anthropic/claude-3-opus-20240229": {
            input_cost_per_token: 0.3,
            output_cost_per_token: 0.4,
            cache_creation_input_token_cost: 0.5,
            cache_read_input_token_cost: 0.6,
          },
          "claude-future-lite": {
            input_cost_per_token: 1e-6,
            output_cost_per_token: 5e-6,
            cache_creation_input_token_cost: 1.25e-6,
            cache_read_input_token_cost: 1e-7,
            input_cost_per_token_above_100k_tokens: 5e-6,
            output_cost_per_token_above_100k_tokens: 2.5e-5,
            cache_creation_input_token_cost_above_100k_tokens: 6.25e-6,
            cache_read_input_token_cost_above_100k_tokens: 5e-7,
          },
        });
      })
    );

    await expect(getModelPricing("gpt-4o")).resolves.toEqual({
      inputCostPerToken: 0.1,
      inputCostPerTokenAbove200k: null,
      cacheCreationCostPerToken: 0,
      cacheCreationCostPerTokenAbove200k: null,
      cachedInputCostPerToken: 0,
      cachedInputCostPerTokenAbove200k: null,
      outputCostPerToken: 0.2,
      outputCostPerTokenAbove200k: null,
    });

    await expect(getModelPricing("claude-3-opus")).resolves.toEqual({
      inputCostPerToken: 0.3,
      inputCostPerTokenAbove200k: null,
      cacheCreationCostPerToken: 0.5,
      cacheCreationCostPerTokenAbove200k: null,
      cachedInputCostPerToken: 0.6,
      cachedInputCostPerTokenAbove200k: null,
      outputCostPerToken: 0.4,
      outputCostPerTokenAbove200k: null,
    });

    await expect(getModelPricing("claude-future-lite")).resolves.toMatchObject({
      inputCostPerToken: 1e-6,
      longContextPricing: {
        promptTokenThreshold: 100_000,
        inputCostPerToken: 5e-6,
        outputCostPerToken: 2.5e-5,
      },
    });
  });

  test("returns null for unknown models instead of doing substring guesses", async () => {
    registerCleanup(
      installFetchMock((url) => {
        if (url === MODELS_DEV_URL) {
          return jsonResponse({
            openai: {
              name: "OpenAI",
              models: {
                "gpt-4o-mini": { name: "GPT-4o Mini", cost: { input: 1, output: 2 } },
              },
            },
          });
        }
        expect(url).toBe(PRICING_URL);

        return jsonResponse({
          "gpt-4o-mini": {
            input_cost_per_token: 1,
          },
        });
      })
    );

    await expect(getModelPricing("gpt-4o")).resolves.toBeNull();
  });

  test("returns null when both online pricing datasets fail", async () => {
    const originalWarn = console.warn;
    console.warn = () => {};
    registerCleanup(() => {
      console.warn = originalWarn;
    });

    registerCleanup(
      installFetchMock((url) => {
        expect([MODELS_DEV_URL, PRICING_URL]).toContain(url);
        return new Response("boom", { status: 503 });
      })
    );

    await expect(getModelPricing("gpt-4o")).resolves.toBeNull();
  });

  test.each([
    ["claude-fable-5-2", [8, 10, 0.2, 40]],
    ["claude-mythos-5-2", [8, 10, 0.2, 40]],
    ["claude-fable-5-1", [10, 12.5, 0.25, 50]],
    ["claude-opus-5-5", [4, 5, 0.2, 20]],
    ["claude-opus-5-5[1m]", [4, 5, 0.2, 20]],
    ["bedrock/claude-opus-5-5", [4, 5, 0.2, 20]],
    ["anthropic/claude-opus-4.8", [5, 6.25, 0.5, 25]],
    ["claude-opus-5", [5, 6.25, 0.5, 25]],
    ["claude-opus-4-5", [5, 6.25, 0.5, 25]],
    ["claude-sonnet-5-5", [2, 2.5, 0.1, 10]],
    ["claude-sonnet-5", [2, 2.5, 0.2, 10]],
    ["claude-haiku-5-5", [0.1, 0.125, 0.01, 0.5]],
    ["claude-haiku-4-5-20251001", [1, 1.25, 0.1, 5]],
  ])("prices %s from the local table without fetching", async (model, rates) => {
    registerCleanup(
      installFetchMock(() => {
        throw new Error("local pricing should not fetch");
      })
    );

    const pricing = await getModelPricing(model);
    const [input, cacheWrite, cacheRead, output] = rates.map((rate) => rate / 1_000_000);

    expect(pricing?.inputCostPerToken).toBeCloseTo(input, 15);
    expect(pricing?.cacheCreationCostPerToken).toBeCloseTo(cacheWrite, 15);
    expect(pricing?.cachedInputCostPerToken).toBeCloseTo(cacheRead, 15);
    expect(pricing?.outputCostPerToken).toBeCloseTo(output, 15);
  });
});

describe("calculateCostUSD", () => {
  test("bills 1-hour cache writes at twice the input rate", async () => {
    const pricing = await getModelPricing("claude-opus-5-5");
    if (!pricing) throw new Error("missing Opus 5.5 pricing");

    const cost = calculateCostUSD(
      {
        inputTokens: 1_000,
        cacheCreationTokens: 400_000,
        cacheCreation1hTokens: 300_000,
        cachedInputTokens: 2_000_000,
        outputTokens: 10_000,
      },
      pricing
    );

    // 100K 5-minute writes at $5/MTok and 300K 1-hour writes at $8/MTok.
    expect(cost).toBeCloseTo((1_000 * 4 + 100_000 * 5 + 300_000 * 8 + 2_000_000 * 0.2 + 10_000 * 20) / 1e6, 12);
  });

  test("bills a whole Haiku 5.5 request at the higher rates once its prompt exceeds 100K", async () => {
    const pricing = await getModelPricing("claude-haiku-5-5");
    if (!pricing) throw new Error("missing Haiku 5.5 pricing");

    const atThreshold = calculateCostUSD(
      { inputTokens: 10_000, cacheCreationTokens: 10_000, cachedInputTokens: 80_000, outputTokens: 1_000 },
      pricing
    );
    const overThreshold = calculateCostUSD(
      { inputTokens: 10_001, cacheCreationTokens: 10_000, cachedInputTokens: 80_000, outputTokens: 1_000 },
      pricing
    );

    expect(atThreshold).toBeCloseTo((10_000 * 0.1 + 10_000 * 0.125 + 80_000 * 0.01 + 1_000 * 0.5) / 1e6, 12);
    expect(overThreshold).toBeCloseTo((10_001 * 0.5 + 10_000 * 0.625 + 80_000 * 0.05 + 1_000 * 2.5) / 1e6, 12);
  });

  test("applies 200k tier thresholds independently per token bucket", () => {
    const pricing: ModelPricing = {
      inputCostPerToken: 1,
      inputCostPerTokenAbove200k: 0.5,
      cacheCreationCostPerToken: 2,
      cacheCreationCostPerTokenAbove200k: 1,
      cachedInputCostPerToken: 3,
      cachedInputCostPerTokenAbove200k: 1.5,
      outputCostPerToken: 4,
      outputCostPerTokenAbove200k: 2,
    };

    const cost = calculateCostUSD(
      {
        inputTokens: 250_000,
        outputTokens: 300_000,
        cacheCreationTokens: 210_000,
        cachedInputTokens: 50_000,
      },
      pricing
    );

    expect(cost).toBe(
      200_000 * 1 +
        50_000 * 0.5 +
        200_000 * 4 +
        100_000 * 2 +
        200_000 * 2 +
        10_000 * 1 +
        50_000 * 3
    );
  });

  test("clamps negative token counts to zero", () => {
    const pricing: ModelPricing = {
      inputCostPerToken: 1,
      inputCostPerTokenAbove200k: null,
      cacheCreationCostPerToken: 1,
      cacheCreationCostPerTokenAbove200k: null,
      cachedInputCostPerToken: 1,
      cachedInputCostPerTokenAbove200k: null,
      outputCostPerToken: 1,
      outputCostPerTokenAbove200k: null,
    };

    const cost = calculateCostUSD(
      {
        inputTokens: -10,
        outputTokens: 5,
        cacheCreationTokens: -20,
        cachedInputTokens: -1,
      },
      pricing
    );

    expect(cost).toBe(5);
  });
});
