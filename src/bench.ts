import { performance } from 'node:perf_hooks';
import { analyzeManifest } from './analyzer.js';
import { generateCliWrapper } from './cli-generator.js';
import { calculateCost, DEFAULT_MODEL_ID } from './pricing.js';
import { slimManifest } from './slimmer.js';
import type { BenchReport, McpManifest } from './types.js';

export interface BenchOptions {
  iterations?: number;
  model?: string;
  source?: string;
}

function mean(values: number[]): number {
  if (values.length === 0) return 0;
  return Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(3));
}

function minVal(values: number[]): number {
  if (values.length === 0) return 0;
  return Number(Math.min(...values).toFixed(3));
}

function maxVal(values: number[]): number {
  if (values.length === 0) return 0;
  return Number(Math.max(...values).toFixed(3));
}

/**
 * Benchmarks audit, slim, and CLI-wrapper generation latency and token/cost
 * reductions deterministically over N iterations.
 */
export function runBenchmark(manifest: McpManifest, options?: BenchOptions): BenchReport {
  const iterations = Math.max(1, Math.min(1000, Math.floor(options?.iterations ?? 5)));
  const modelId = options?.model ?? DEFAULT_MODEL_ID;

  const auditTimes: number[] = [];
  const slimTimes: number[] = [];
  const cliTimes: number[] = [];

  let auditResult = analyzeManifest(manifest, { model: modelId });
  let slimResult = slimManifest(manifest);
  let cliOutputs = manifest.servers.map(generateCliWrapper);

  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    auditResult = analyzeManifest(manifest, { model: modelId });
    auditTimes.push(performance.now() - t0);

    const t1 = performance.now();
    slimResult = slimManifest(manifest);
    slimTimes.push(performance.now() - t1);

    const t2 = performance.now();
    cliOutputs = manifest.servers.map(generateCliWrapper);
    cliTimes.push(performance.now() - t2);
  }

  const cliTotalTokens = cliOutputs.reduce((acc, g) => acc + g.skillTokens, 0);
  const cliSavedTokens = Math.max(0, auditResult.totalTokens - cliTotalTokens);
  const cliPercentSaved =
    auditResult.totalTokens > 0
      ? Number(((cliSavedTokens / auditResult.totalTokens) * 100).toFixed(1))
      : 0;
  const cliReductionFactor =
    cliTotalTokens > 0
      ? Number((auditResult.totalTokens / cliTotalTokens).toFixed(1))
      : 1;

  const slimmedCost = calculateCost(slimResult.afterTokens, modelId);
  const cliCost = calculateCost(cliTotalTokens, modelId);

  return {
    generatedAt: new Date().toISOString(),
    source: options?.source ?? 'manifest',
    iterations,
    model: auditResult.cost.model.id,
    modelLabel: auditResult.cost.model.label,
    totalServers: auditResult.totalServers,
    totalTools: auditResult.totalTools,
    beforeTokens: auditResult.totalTokens,
    afterSlimTokens: slimResult.afterTokens,
    slimSavedTokens: slimResult.savedTokens,
    slimPercentSaved: slimResult.percentSaved,
    cliWrapperTokens: cliTotalTokens,
    cliSavedTokens,
    cliPercentSaved,
    cliReductionFactor,
    monthlyCost: {
      beforeUncachedUsd: auditResult.cost.monthlyUncachedUsd,
      beforeCachedUsd: auditResult.cost.monthlyCachedUsd,
      afterSlimUncachedUsd: slimmedCost.monthlyUncachedUsd,
      afterSlimCachedUsd: slimmedCost.monthlyCachedUsd,
      afterCliUncachedUsd: cliCost.monthlyUncachedUsd,
      afterCliCachedUsd: cliCost.monthlyCachedUsd,
      slimMonthlySavingsCachedUsd: Number(
        (auditResult.cost.monthlyCachedUsd - slimmedCost.monthlyCachedUsd).toFixed(2),
      ),
      cliMonthlySavingsCachedUsd: Number(
        (auditResult.cost.monthlyCachedUsd - cliCost.monthlyCachedUsd).toFixed(2),
      ),
    },
    latencyMs: {
      audit: { avg: mean(auditTimes), min: minVal(auditTimes), max: maxVal(auditTimes) },
      slim: { avg: mean(slimTimes), min: minVal(slimTimes), max: maxVal(slimTimes) },
      toCli: { avg: mean(cliTimes), min: minVal(cliTimes), max: maxVal(cliTimes) },
    },
  };
}

export function renderBenchTerminal(report: BenchReport): string {
  const lines: string[] = [];
  lines.push('');
  lines.push(
    `mcp-diet bench  |  ${report.iterations} iterations  |  Model: ${report.modelLabel}`,
  );
  lines.push('='.repeat(72));
  lines.push(
    `Source: ${report.source}  |  Servers: ${report.totalServers}  |  Tools: ${report.totalTools}`,
  );
  lines.push('');
  lines.push('Token reduction:');
  lines.push(`  Raw manifest:   ${report.beforeTokens.toLocaleString()} tok/turn ($${report.monthlyCost.beforeCachedUsd.toFixed(2)}/mo cached)`);
  lines.push(
    `  After slim:     ${report.afterSlimTokens.toLocaleString()} tok/turn (-${report.slimPercentSaved}%, save $${report.monthlyCost.slimMonthlySavingsCachedUsd.toFixed(2)}/mo cached)`,
  );
  lines.push(
    `  CLI wrapper:    ${report.cliWrapperTokens.toLocaleString()} tok/turn (-${report.cliPercentSaved}%, ${report.cliReductionFactor}x smaller, save $${report.monthlyCost.cliMonthlySavingsCachedUsd.toFixed(2)}/mo cached)`,
  );
  lines.push('');
  lines.push('Latency (ms):');
  lines.push(
    `  audit:          avg ${report.latencyMs.audit.avg} ms  (min ${report.latencyMs.audit.min}, max ${report.latencyMs.audit.max})`,
  );
  lines.push(
    `  slim:           avg ${report.latencyMs.slim.avg} ms  (min ${report.latencyMs.slim.min}, max ${report.latencyMs.slim.max})`,
  );
  lines.push(
    `  to-cli:         avg ${report.latencyMs.toCli.avg} ms  (min ${report.latencyMs.toCli.min}, max ${report.latencyMs.toCli.max})`,
  );
  lines.push('');
  return lines.join('\n');
}

export function renderBenchMarkdown(report: BenchReport): string {
  return [
    '## mcp-diet Benchmark',
    '',
    `- **Source:** \`${report.source}\` (${report.totalServers} servers, ${report.totalTools} tools)`,
    `- **Iterations:** ${report.iterations} · **Model:** ${report.modelLabel}`,
    '',
    '| Mode | Tokens / Turn | Savings | Monthly (Uncached) | Monthly (Cached) |',
    '| --- | ---: | ---: | ---: | ---: |',
    `| Raw manifest | ${report.beforeTokens.toLocaleString()} | — | $${report.monthlyCost.beforeUncachedUsd.toFixed(2)} | $${report.monthlyCost.beforeCachedUsd.toFixed(2)} |`,
    `| Slimmed | ${report.afterSlimTokens.toLocaleString()} | -${report.slimPercentSaved}% | $${report.monthlyCost.afterSlimUncachedUsd.toFixed(2)} | $${report.monthlyCost.afterSlimCachedUsd.toFixed(2)} |`,
    `| CLI wrapper (${report.cliReductionFactor}x) | ${report.cliWrapperTokens.toLocaleString()} | -${report.cliPercentSaved}% | $${report.monthlyCost.afterCliUncachedUsd.toFixed(2)} | $${report.monthlyCost.afterCliCachedUsd.toFixed(2)} |`,
    '',
    '| Stage | Avg (ms) | Min (ms) | Max (ms) |',
    '| --- | ---: | ---: | ---: |',
    `| \`audit\` | ${report.latencyMs.audit.avg} | ${report.latencyMs.audit.min} | ${report.latencyMs.audit.max} |`,
    `| \`slim\` | ${report.latencyMs.slim.avg} | ${report.latencyMs.slim.min} | ${report.latencyMs.slim.max} |`,
    `| \`to-cli\` | ${report.latencyMs.toCli.avg} | ${report.latencyMs.toCli.min} | ${report.latencyMs.toCli.max} |`,
    '',
  ].join('\n');
}
