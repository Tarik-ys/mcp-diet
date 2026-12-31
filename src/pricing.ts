import type { CostBreakdown, ModelPricing } from './types.js';

export const DEFAULT_MODEL_ID = 'claude-sonnet-4';
export const DEFAULT_SESSION_TURNS = 50;
export const DEFAULT_MONTHLY_SESSIONS = 100;

export const MODELS: Record<string, ModelPricing> = {
  'claude-sonnet-4': {
    id: 'claude-sonnet-4',
    label: 'Claude Sonnet 4',
    provider: 'Anthropic',
    contextWindow: 200_000,
    inputPer1M: 3.0,
    cachedInputPer1M: 0.3,
  },
  'claude-opus-4': {
    id: 'claude-opus-4',
    label: 'Claude Opus 4',
    provider: 'Anthropic',
    contextWindow: 200_000,
    inputPer1M: 15.0,
    cachedInputPer1M: 1.5,
  },
  'gpt-4o': {
    id: 'gpt-4o',
    label: 'GPT-4o',
    provider: 'OpenAI',
    contextWindow: 128_000,
    inputPer1M: 2.5,
    cachedInputPer1M: 1.25,
  },
  'o3': {
    id: 'o3',
    label: 'OpenAI o3',
    provider: 'OpenAI',
    contextWindow: 200_000,
    inputPer1M: 2.0,
    cachedInputPer1M: 0.5,
  },
  'gemini-2.5-pro': {
    id: 'gemini-2.5-pro',
    label: 'Gemini 2.5 Pro',
    provider: 'Google',
    contextWindow: 1_000_000,
    inputPer1M: 1.25,
    cachedInputPer1M: 0.31,
  },
  'gemini-2.5-flash': {
    id: 'gemini-2.5-flash',
    label: 'Gemini 2.5 Flash',
    provider: 'Google',
    contextWindow: 1_000_000,
    inputPer1M: 0.3,
    cachedInputPer1M: 0.075,
  },
};

export function resolveModel(modelId?: string): ModelPricing {
  if (!modelId) return MODELS[DEFAULT_MODEL_ID]!;
  const normalized = modelId.trim().toLowerCase();
  const exact = MODELS[normalized];
  if (exact) return exact;

  // Allow friendly aliases
  if (normalized.includes('opus')) return MODELS['claude-opus-4']!;
  if (normalized.includes('sonnet')) return MODELS['claude-sonnet-4']!;
  if (normalized.includes('4o')) return MODELS['gpt-4o']!;
  if (normalized === 'o3') return MODELS['o3']!;
  if (normalized.includes('flash')) return MODELS['gemini-2.5-flash']!;
  if (normalized.includes('gemini')) return MODELS['gemini-2.5-pro']!;

  throw new Error(
    `Unknown model "${modelId}". Available models: ${Object.keys(MODELS).join(', ')}`,
  );
}

export function listModels(): ModelPricing[] {
  return Object.values(MODELS);
}

export function calculateCost(
  perTurnTokens: number,
  modelId: string = DEFAULT_MODEL_ID,
  options?: {
    sessionTurns?: number;
    monthlySessions?: number;
  },
): CostBreakdown {
  const model = resolveModel(modelId);
  const sessionTurns = Math.max(1, options?.sessionTurns ?? DEFAULT_SESSION_TURNS);
  const monthlySessions = Math.max(1, options?.monthlySessions ?? DEFAULT_MONTHLY_SESSIONS);

  const contextPercent = Number(((perTurnTokens / model.contextWindow) * 100).toFixed(2));
  const uncachedSessionTokens = perTurnTokens * sessionTurns;
  const uncachedSessionUsd = (uncachedSessionTokens / 1_000_000) * model.inputPer1M;

  // First turn pays full input price; subsequent turns hit prompt cache.
  const cachedSessionUsd =
    (perTurnTokens / 1_000_000) * model.inputPer1M +
    ((perTurnTokens * (sessionTurns - 1)) / 1_000_000) * model.cachedInputPer1M;

  return {
    model,
    perTurnTokens,
    contextPercent,
    sessionTurns,
    uncachedSessionTokens,
    uncachedSessionUsd: Number(uncachedSessionUsd.toFixed(4)),
    cachedSessionUsd: Number(cachedSessionUsd.toFixed(4)),
    monthlySessions,
    monthlyUncachedUsd: Number((uncachedSessionUsd * monthlySessions).toFixed(2)),
    monthlyCachedUsd: Number((cachedSessionUsd * monthlySessions).toFixed(2)),
  };
}
