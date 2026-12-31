import { describe, expect, it } from 'vitest';
import { calculateCost, DEFAULT_MODEL_ID, listModels, resolveModel } from '../src/pricing.js';

describe('pricing', () => {
  it('lists 6 supported models across Anthropic, OpenAI, and Google', () => {
    const models = listModels();
    expect(models.length).toBe(6);
    const providers = new Set(models.map((m) => m.provider));
    expect(providers).toEqual(new Set(['Anthropic', 'OpenAI', 'Google']));
  });

  it('defaults to claude-sonnet-4 when model is omitted', () => {
    expect(resolveModel().id).toBe(DEFAULT_MODEL_ID);
  });

  it('resolves friendly model aliases', () => {
    expect(resolveModel('opus').id).toBe('claude-opus-4');
    expect(resolveModel('sonnet').id).toBe('claude-sonnet-4');
    expect(resolveModel('4o').id).toBe('gpt-4o');
    expect(resolveModel('o3').id).toBe('o3');
    expect(resolveModel('flash').id).toBe('gemini-2.5-flash');
    expect(resolveModel('gemini').id).toBe('gemini-2.5-pro');
  });

  it('throws on unknown model id', () => {
    expect(() => resolveModel('nonexistent-llm')).toThrow(/Unknown model/);
  });

  it('calculates context percentage accurately', () => {
    const cost = calculateCost(20_000, 'claude-sonnet-4');
    expect(cost.contextPercent).toBe(10);
  });

  it('calculates uncached session and monthly cost accurately', () => {
    const cost = calculateCost(10_000, 'claude-sonnet-4', {
      sessionTurns: 50,
      monthlySessions: 100,
    });
    // 500k tokens * $3/1M = $1.50 per session
    expect(cost.uncachedSessionTokens).toBe(500_000);
    expect(cost.uncachedSessionUsd).toBeCloseTo(1.5, 4);
    expect(cost.monthlyUncachedUsd).toBeCloseTo(150, 2);
  });

  it('shows cached sessions cost significantly less than uncached', () => {
    const cost = calculateCost(15_000, 'claude-opus-4');
    expect(cost.cachedSessionUsd).toBeLessThan(cost.uncachedSessionUsd);
    expect(cost.monthlyCachedUsd).toBeLessThan(cost.monthlyUncachedUsd);
  });

  it('handles zero tokens cleanly', () => {
    const cost = calculateCost(0, 'gpt-4o');
    expect(cost.contextPercent).toBe(0);
    expect(cost.uncachedSessionUsd).toBe(0);
    expect(cost.cachedSessionUsd).toBe(0);
  });
});
