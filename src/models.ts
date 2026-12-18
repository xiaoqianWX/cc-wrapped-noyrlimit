export interface ModelsDevCostTier {
  promptTokenThreshold: number;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface ModelsDevCost {
  provider: string;
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  longContext?: ModelsDevCostTier;
}

interface ModelInfo {
  id: string;
  name: string;
  provider: string;
}

interface ProviderInfo {
  id: string;
  name: string;
}

interface ModelsDevData {
  models: Record<string, ModelInfo>;
  providers: Record<string, ProviderInfo>;
}

interface RawModelsDevTier {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  tier?: {
    type?: string;
    size?: number;
  };
}

interface RawModelsDevCost {
  input?: number;
  output?: number;
  cache_read?: number;
  cache_write?: number;
  tiers?: RawModelsDevTier[];
  context_over_200k?: {
    input?: number;
    output?: number;
    cache_read?: number;
    cache_write?: number;
  };
}

interface RawModelsDevModel {
  name?: string;
  cost?: RawModelsDevCost;
}

const MODELS_API_URL = "https://models.dev/api.json";

const PROVIDER_PRIORITY: Record<string, number> = {
  openai: 0,
  anthropic: 0,
  google: 0,
  "google-vertex": 1,
  azure: 1,
  "amazon-bedrock": 1,
  xai: 1,
  deepseek: 1,
  mistral: 1,
  xiaomi: 1,
  moonshotai: 1,
  minimax: 1,
  zai: 1,
  alibaba: 1,
  openrouter: 2,
};

// Cache for the fetched data
let cachedData: ModelsDevData | null = null;
let fetchInFlight: Promise<ModelsDevData> | null = null;
let providerCosts = new Map<string, { priority: number; cost: ModelsDevCost }>();
let canonicalCosts = new Map<string, { priority: number; cost: ModelsDevCost }>();

function providerPriority(providerId: string): number {
  return PROVIDER_PRIORITY[providerId] ?? 3;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function parseModelsDevCost(providerId: string, raw?: RawModelsDevCost): ModelsDevCost | null {
  if (!raw || typeof raw !== "object") return null;
  if (!isFiniteNumber(raw.input) || !isFiniteNumber(raw.output)) return null;

  const cost: ModelsDevCost = {
    provider: providerId,
    input: raw.input,
    output: raw.output,
    ...(isFiniteNumber(raw.cache_read) ? { cacheRead: raw.cache_read } : {}),
    ...(isFiniteNumber(raw.cache_write) ? { cacheWrite: raw.cache_write } : {}),
  };

  if (Array.isArray(raw.tiers)) {
    let bestTier: ModelsDevCostTier | null = null;
    for (const entry of raw.tiers) {
      const size = entry?.tier?.size;
      if (
        entry?.tier?.type === "context" &&
        isFiniteNumber(size) &&
        size > 0 &&
        isFiniteNumber(entry.input) &&
        isFiniteNumber(entry.output)
      ) {
        if (!bestTier || size < bestTier.promptTokenThreshold) {
          bestTier = {
            promptTokenThreshold: size,
            input: entry.input,
            output: entry.output,
            ...(isFiniteNumber(entry.cache_read) ? { cacheRead: entry.cache_read } : {}),
            ...(isFiniteNumber(entry.cache_write) ? { cacheWrite: entry.cache_write } : {}),
          };
        }
      }
    }
    if (bestTier) {
      cost.longContext = bestTier;
    }
  }

  if (!cost.longContext && raw.context_over_200k && typeof raw.context_over_200k === "object") {
    const over = raw.context_over_200k;
    if (isFiniteNumber(over.input) && isFiniteNumber(over.output)) {
      cost.longContext = {
        promptTokenThreshold: 200_000,
        input: over.input,
        output: over.output,
        ...(isFiniteNumber(over.cache_read) ? { cacheRead: over.cache_read } : {}),
        ...(isFiniteNumber(over.cache_write) ? { cacheWrite: over.cache_write } : {}),
      };
    }
  }

  return cost;
}

function setBestCost(
  map: Map<string, { priority: number; cost: ModelsDevCost }>,
  key: string,
  priority: number,
  cost: ModelsDevCost
): void {
  const existing = map.get(key);
  if (!existing || priority < existing.priority) {
    map.set(key, { priority, cost });
  }
}

export async function fetchModelsData(): Promise<ModelsDevData> {
  if (cachedData) {
    return cachedData;
  }
  if (fetchInFlight) {
    return fetchInFlight;
  }

  fetchInFlight = (async () => {
    try {
      const response = await fetch(MODELS_API_URL, {
        signal: AbortSignal.timeout(5000),
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      const data = await response.json();

      const models: Record<string, ModelInfo> = {};
      const modelPriorities = new Map<string, number>();
      const providers: Record<string, ProviderInfo> = {};
      const nextProviderCosts = new Map<string, { priority: number; cost: ModelsDevCost }>();
      const nextCanonicalCosts = new Map<string, { priority: number; cost: ModelsDevCost }>();

      if (data && typeof data === "object") {
        for (const [providerId, providerData] of Object.entries(data)) {
          if (!providerData || typeof providerData !== "object") continue;

          const pd = providerData as { name?: string; models?: Record<string, RawModelsDevModel> };
          const priority = providerPriority(providerId);

          if (pd.name) {
            providers[providerId] = {
              id: providerId,
              name: pd.name,
            };
          }

          if (pd.models && typeof pd.models === "object") {
            for (const [modelId, modelData] of Object.entries(pd.models)) {
              if (!modelData || typeof modelData !== "object") continue;

              if (modelData.name) {
                const prevPriority = modelPriorities.get(modelId);
                if (prevPriority === undefined || priority < prevPriority) {
                  modelPriorities.set(modelId, priority);
                  models[modelId] = {
                    id: modelId,
                    name: modelData.name,
                    provider: providerId,
                  };
                }
              }

              const parsedCost = parseModelsDevCost(providerId, modelData.cost);
              if (parsedCost) {
                const lowerModel = modelId.toLowerCase();
                const lowerProvider = providerId.toLowerCase();
                setBestCost(nextProviderCosts, `${lowerProvider}/${lowerModel}`, priority, parsedCost);
                if (lowerModel.includes("/")) {
                  setBestCost(nextProviderCosts, lowerModel, priority, parsedCost);
                  const bare = lowerModel.slice(lowerModel.lastIndexOf("/") + 1);
                  if (bare) {
                    setBestCost(nextCanonicalCosts, bare, priority + 0.5, parsedCost);
                  }
                } else {
                  setBestCost(nextCanonicalCosts, lowerModel, priority, parsedCost);
                }
              }
            }
          }
        }
      }

      providerCosts = nextProviderCosts;
      canonicalCosts = nextCanonicalCosts;
      cachedData = { models, providers };
      return cachedData;
    } catch {
      console.warn("Failed to fetch models.dev data, using fallbacks");
      providerCosts = new Map();
      canonicalCosts = new Map();
      cachedData = { models: {}, providers: {} };
      return cachedData;
    } finally {
      fetchInFlight = null;
    }
  })();

  return fetchInFlight;
}

export async function lookupModelsDevCost(candidates: string[]): Promise<ModelsDevCost | null> {
  await fetchModelsData();
  if (providerCosts.size === 0 && canonicalCosts.size === 0) {
    return null;
  }

  for (const candidate of candidates) {
    const entry = providerCosts.get(candidate.toLowerCase());
    if (entry) return entry.cost;
  }
  for (const candidate of candidates) {
    const entry = canonicalCosts.get(candidate.toLowerCase());
    if (entry) return entry.cost;
  }

  return null;
}

// Claude Code tags context-window variants as e.g. `claude-opus-5-5[1m]`; they bill and
// display as the base model.
export function normalizeModelId(modelId: string): string {
  return modelId.trim().replace(/\[[^\]]*\]$/, "");
}

export function getModelDisplayName(modelId: string): string {
  if (!cachedData) {
    console.warn("Models data not prefetched, using fallback formatting");
    return formatModelIdAsName(modelId);
  }

  if (cachedData.models[modelId]?.name) {
    return cachedData.models[modelId].name;
  }

  return formatModelIdAsName(modelId);
}

export function getModelProvider(modelId: string): string {
  if (!cachedData) {
    console.warn("Models data not prefetched");
    return "unknown";
  }

  if (cachedData.models[modelId]?.provider) {
    return cachedData.models[modelId].provider;
  }

  return "unknown";
}

export function getProviderDisplayName(providerId: string): string {
  if (cachedData?.providers[providerId]?.name) {
    return cachedData.providers[providerId].name;
  }

  return providerId.charAt(0).toUpperCase() + providerId.slice(1);
}

export function getProviderLogoUrl(providerId: string): string {
  return `https://models.dev/logos/${providerId}.svg`;
}

function formatModelIdAsName(modelId: string): string {
  const words: string[] = [];
  for (const part of modelId.replace(/-\d{8}$/, "").split(/[-_]/)) {
    const previous = words[words.length - 1];
    // Join version segments: claude-opus-5-5 -> "Claude Opus 5.5"
    if (/^\d{1,2}$/.test(part) && previous && /^\d+(\.\d+)*$/.test(previous)) {
      words[words.length - 1] = `${previous}.${part}`;
      continue;
    }
    words.push(/^\d/.test(part) ? part : part.charAt(0).toUpperCase() + part.slice(1));
  }
  return words.join(" ");
}

export const __testing = {
  resetModelsCache(): void {
    cachedData = null;
    fetchInFlight = null;
    providerCosts = new Map();
    canonicalCosts = new Map();
  },
};
