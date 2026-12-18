import { LOCAL_MODEL_PRICING, type LocalModelRates } from "./pricing-data";
import {
  __testing as modelsTesting,
  lookupModelsDevCost,
  normalizeModelId,
  type ModelsDevCost,
} from "./models";

export interface ModelPricing {
  inputCostPerToken: number;
  inputCostPerTokenAbove200k: number | null;
  cacheCreationCostPerToken: number;
  cacheCreationCostPerTokenAbove200k: number | null;
  cachedInputCostPerToken: number;
  cachedInputCostPerTokenAbove200k: number | null;
  outputCostPerToken: number;
  outputCostPerTokenAbove200k: number | null;
  longContextPricing?: RequestTierPricing;
}

export interface RequestTierPricing {
  promptTokenThreshold: number;
  inputCostPerToken: number;
  cacheCreationCostPerToken: number;
  cachedInputCostPerToken: number;
  outputCostPerToken: number;
}

export interface TokenUsageTotals {
  inputTokens: number;
  // All cache writes, including the 1-hour ones counted in cacheCreation1hTokens.
  cacheCreationTokens: number;
  cacheCreation1hTokens?: number;
  cachedInputTokens: number;
  outputTokens: number;
}

const PRICING_URL =
  "https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json";
const DEFAULT_TIERED_THRESHOLD = 200_000;
const MILLION = 1_000_000;

const STRIP_PROVIDER_PREFIXES = [
  "openrouter/anthropic/",
  "openrouter/openai/",
  "openrouter/google/",
  "openrouter/",
  "anthropic/",
  "bedrock/",
  "vertex_ai/",
  "openai/",
  "google/",
  "gemini/",
];
const PROVIDER_PREFIXES = [
  "anthropic/",
  "bedrock/",
  "vertex_ai/",
  "claude-3-5-",
  "claude-3-",
  "claude-",
  "openai/",
  "openrouter/openai/",
  "gemini/",
  "google/",
];
const MODEL_ALIASES = new Map<string, string>([
  ["claude-3-opus", "claude-3-opus-20240229"],
  ["claude-3-sonnet", "claude-3-sonnet-20240229"],
  ["claude-3-haiku", "claude-3-haiku-20240307"],
  ["claude-3.5-sonnet", "claude-3-5-sonnet-20241022"],
  ["claude-3.5-haiku", "claude-3-5-haiku-20241022"],
  ["claude-opus-4", "claude-opus-4-20250514"],
  ["claude-sonnet-4", "claude-sonnet-4-20250514"],
]);

let cachedPricing: Map<string, any> | null = null;
let pricingFetchAttempted = false;
let pricingInFlight: Promise<Map<string, any>> | null = null;

export async function getModelPricing(model: string): Promise<ModelPricing | null> {
  const normalizedModel = normalizeModelId(model);
  const local = findLocalPricing(normalizedModel);
  if (local) return local;

  const candidates = createCandidates(normalizedModel);

  const fromModelsDev = await lookupModelsDevCost(candidates);
  if (fromModelsDev) {
    return normalizeModelsDevPricing(fromModelsDev);
  }

  const pricing = await loadPricingDataset();
  if (!pricing || pricing.size === 0) return null;

  for (const candidate of candidates) {
    const record = pricing.get(candidate);
    if (record) {
      return normalizePricing(record);
    }
  }

  return null;
}

export function calculateCostUSD(usage: TokenUsageTotals, pricing: ModelPricing): number {
  const inputTokens = Math.max(usage.inputTokens, 0);
  const outputTokens = Math.max(usage.outputTokens, 0);
  const cacheCreationTokens = Math.max(usage.cacheCreationTokens, 0);
  const cacheReadTokens = Math.max(usage.cachedInputTokens, 0);
  // Anthropic bills 1-hour cache writes at 2x base input; the cache-write rate covers 5-minute writes.
  const cacheCreation1hTokens = Math.min(Math.max(usage.cacheCreation1hTokens ?? 0, 0), cacheCreationTokens);
  const cacheCreation5mTokens = cacheCreationTokens - cacheCreation1hTokens;

  const longContext = pricing.longContextPricing;
  if (longContext) {
    const promptTokens = inputTokens + cacheCreationTokens + cacheReadTokens;
    const rates = promptTokens > longContext.promptTokenThreshold ? longContext : pricing;
    return (
      inputTokens * rates.inputCostPerToken +
      outputTokens * rates.outputCostPerToken +
      cacheCreation5mTokens * rates.cacheCreationCostPerToken +
      cacheCreation1hTokens * rates.inputCostPerToken * 2 +
      cacheReadTokens * rates.cachedInputCostPerToken
    );
  }

  const inputCost = calculateTieredCost(
    inputTokens,
    pricing.inputCostPerToken,
    pricing.inputCostPerTokenAbove200k
  );
  const outputCost = calculateTieredCost(
    outputTokens,
    pricing.outputCostPerToken,
    pricing.outputCostPerTokenAbove200k
  );
  const cacheCreationCost =
    calculateTieredCost(
      cacheCreation5mTokens,
      pricing.cacheCreationCostPerToken,
      pricing.cacheCreationCostPerTokenAbove200k
    ) +
    calculateTieredCost(
      cacheCreation1hTokens,
      pricing.inputCostPerToken * 2,
      pricing.inputCostPerTokenAbove200k == null ? null : pricing.inputCostPerTokenAbove200k * 2
    );
  const cacheReadCost = calculateTieredCost(
    cacheReadTokens,
    pricing.cachedInputCostPerToken,
    pricing.cachedInputCostPerTokenAbove200k
  );

  return inputCost + outputCost + cacheCreationCost + cacheReadCost;
}

async function loadPricingDataset(): Promise<Map<string, any>> {
  if (pricingFetchAttempted && cachedPricing) return cachedPricing;
  if (pricingInFlight) return pricingInFlight;

  pricingInFlight = (async () => {
    try {
      const response = await fetch(PRICING_URL, {
        signal: AbortSignal.timeout(8000),
      });
      if (!response.ok) {
        cachedPricing = new Map();
        return cachedPricing;
      }
      const data = (await response.json()) as Record<string, any>;
      cachedPricing = new Map(Object.entries(data));
      return cachedPricing;
    } catch {
      cachedPricing = new Map();
      return cachedPricing;
    } finally {
      pricingFetchAttempted = true;
      pricingInFlight = null;
    }
  })();

  return pricingInFlight;
}

function stripProviderPrefix(model: string): string {
  for (const prefix of STRIP_PROVIDER_PREFIXES) {
    if (model.startsWith(prefix)) {
      return model.slice(prefix.length);
    }
  }
  return model;
}

function stripSnapshotSuffix(model: string): string {
  return model.replace(/-\d{4}-\d{2}-\d{2}$/, "").replace(/-\d{8}$/, "");
}

function normalizeClaudeDashes(model: string): string {
  return model.startsWith("claude-") ? model.replace(/\./g, "-") : model;
}

function findLocalPricing(model: string): ModelPricing | null {
  const stripped = stripSnapshotSuffix(stripProviderPrefix(model));
  const baseModel = normalizeClaudeDashes(stripped);
  const record = LOCAL_MODEL_PRICING[baseModel];
  if (!record) return null;

  const pricing: ModelPricing = {
    ...toPerTokenRates(record),
    inputCostPerTokenAbove200k: null,
    cacheCreationCostPerTokenAbove200k: null,
    cachedInputCostPerTokenAbove200k: null,
    outputCostPerTokenAbove200k: null,
  };
  if (record.longContextPricing) {
    pricing.longContextPricing = {
      promptTokenThreshold: record.longContextPricing.promptTokenThreshold,
      ...toPerTokenRates(record.longContextPricing),
    };
  }
  return pricing;
}

function toPerTokenRates(rates: LocalModelRates) {
  return {
    inputCostPerToken: rates.inputCostPerMToken / MILLION,
    cacheCreationCostPerToken: rates.cacheWriteCostPerMToken / MILLION,
    cachedInputCostPerToken: rates.cacheReadCostPerMToken / MILLION,
    outputCostPerToken: rates.outputCostPerMToken / MILLION,
  };
}

function createCandidates(model: string): string[] {
  const candidates = new Set<string>();
  const stripped = stripProviderPrefix(model);
  const snapshotBase = stripSnapshotSuffix(stripped);
  const dashedClaude = normalizeClaudeDashes(snapshotBase);
  const variants = new Set([model, stripped, snapshotBase, dashedClaude]);

  for (const variant of variants) {
    if (!variant) continue;
    candidates.add(variant);
    const alias = MODEL_ALIASES.get(variant);
    if (alias) {
      candidates.add(alias);
    }
    for (const prefix of PROVIDER_PREFIXES) {
      candidates.add(`${prefix}${variant}`);
      if (alias) {
        candidates.add(`${prefix}${alias}`);
      }
    }
  }
  return Array.from(candidates);
}

function normalizeModelsDevPricing(cost: ModelsDevCost): ModelPricing {
  const pricing: ModelPricing = {
    inputCostPerToken: toPerToken(cost.input) / MILLION,
    inputCostPerTokenAbove200k: null,
    cacheCreationCostPerToken: toPerToken(cost.cacheWrite) / MILLION,
    cacheCreationCostPerTokenAbove200k: null,
    cachedInputCostPerToken: toPerToken(cost.cacheRead) / MILLION,
    cachedInputCostPerTokenAbove200k: null,
    outputCostPerToken: toPerToken(cost.output) / MILLION,
    outputCostPerTokenAbove200k: null,
  };
  if (cost.longContext) {
    pricing.longContextPricing = {
      promptTokenThreshold: cost.longContext.promptTokenThreshold,
      inputCostPerToken: toPerToken(cost.longContext.input) / MILLION,
      cacheCreationCostPerToken: toPerToken(cost.longContext.cacheWrite, cost.cacheWrite) / MILLION,
      cachedInputCostPerToken: toPerToken(cost.longContext.cacheRead, cost.cacheRead) / MILLION,
      outputCostPerToken: toPerToken(cost.longContext.output) / MILLION,
    };
  }
  return pricing;
}

function toPerToken(value?: number, fallback?: number): number {
  const candidate = value ?? fallback ?? 0;
  return Number.isFinite(candidate) ? candidate : 0;
}

function toOptionalPerToken(value?: number): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizePricing(record: any): ModelPricing {
  const pricing: ModelPricing = {
    inputCostPerToken: toPerToken(record?.input_cost_per_token),
    inputCostPerTokenAbove200k: toOptionalPerToken(record?.input_cost_per_token_above_200k_tokens),
    cacheCreationCostPerToken: toPerToken(record?.cache_creation_input_token_cost),
    cacheCreationCostPerTokenAbove200k: toOptionalPerToken(
      record?.cache_creation_input_token_cost_above_200k_tokens
    ),
    cachedInputCostPerToken: toPerToken(record?.cache_read_input_token_cost),
    cachedInputCostPerTokenAbove200k: toOptionalPerToken(
      record?.cache_read_input_token_cost_above_200k_tokens
    ),
    outputCostPerToken: toPerToken(record?.output_cost_per_token),
    outputCostPerTokenAbove200k: toOptionalPerToken(record?.output_cost_per_token_above_200k_tokens),
  };

  const tierCandidates: Array<[number, string]> = [
    [100_000, "100k"],
    [272_000, "272k"],
  ];
  for (const [threshold, suffix] of tierCandidates) {
    const tierInput = toOptionalPerToken(record?.[`input_cost_per_token_above_${suffix}_tokens`]);
    const tierOutput = toOptionalPerToken(record?.[`output_cost_per_token_above_${suffix}_tokens`]);
    if (tierInput != null && tierOutput != null) {
      pricing.longContextPricing = {
        promptTokenThreshold: threshold,
        inputCostPerToken: tierInput,
        cacheCreationCostPerToken: toPerToken(
          record?.[`cache_creation_input_token_cost_above_${suffix}_tokens`],
          pricing.cacheCreationCostPerToken
        ),
        cachedInputCostPerToken: toPerToken(
          record?.[`cache_read_input_token_cost_above_${suffix}_tokens`],
          pricing.cachedInputCostPerToken
        ),
        outputCostPerToken: tierOutput,
      };
      break;
    }
  }

  return pricing;
}

function calculateTieredCost(
  totalTokens: number,
  basePrice: number,
  tieredPrice: number | null,
  threshold: number = DEFAULT_TIERED_THRESHOLD
): number {
  if (!Number.isFinite(totalTokens) || totalTokens <= 0) {
    return 0;
  }

  if (totalTokens > threshold && tieredPrice != null) {
    const tokensBelowThreshold = Math.min(totalTokens, threshold);
    const tokensAboveThreshold = Math.max(0, totalTokens - threshold);

    let tieredCost = tokensAboveThreshold * tieredPrice;
    if (basePrice > 0) {
      tieredCost += tokensBelowThreshold * basePrice;
    }
    return tieredCost;
  }

  if (basePrice > 0) {
    return totalTokens * basePrice;
  }

  return 0;
}

export const __testing = {
  resetPricingCache(): void {
    cachedPricing = null;
    pricingFetchAttempted = false;
    pricingInFlight = null;
    modelsTesting.resetModelsCache();
  },
};
