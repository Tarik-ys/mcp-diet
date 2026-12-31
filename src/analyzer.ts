import { detectOverlap } from './overlap.js';
import { calculateCost, DEFAULT_MODEL_ID } from './pricing.js';
import { estimateTextTokens, estimateToolTokens } from './tokenizer.js';
import type {
  AuditReport,
  DietGrade,
  Finding,
  JsonSchema,
  McpManifest,
  ServerAudit,
  ToolAudit,
} from './types.js';

export const ANALYZER_THRESHOLDS = {
  oversizedDescriptionTokens: 100,
  verboseParamDocTokens: 35,
  deepNestedDepth: 4,
  hugeEnumCount: 15,
  serverBudgetTokens: 2500,
  cliCandidateMinTools: 8,
  cliCandidateToolTokens: 300,
} as const;

export interface AnalyzeOptions {
  model?: string;
  maxTokens?: number;
  sessionTurns?: number;
  monthlySessions?: number;
}

function measureSchemaMetrics(
  schema: JsonSchema | undefined,
  depth = 1,
): {
  maxDepth: number;
  paramCount: number;
  enumValuesCount: number;
  verboseParams: Array<{ name: string; tokens: number }>;
  hugeEnums: Array<{ name: string; count: number }>;
  unconstrained: boolean;
} {
  if (!schema || typeof schema !== 'object') {
    return {
      maxDepth: 0,
      paramCount: 0,
      enumValuesCount: 0,
      verboseParams: [],
      hugeEnums: [],
      unconstrained: true,
    };
  }

  let maxDepth = depth;
  let paramCount = 0;
  let enumValuesCount = Array.isArray(schema.enum) ? schema.enum.length : 0;
  const verboseParams: Array<{ name: string; tokens: number }> = [];
  const hugeEnums: Array<{ name: string; count: number }> = [];

  if (Array.isArray(schema.enum) && schema.enum.length >= ANALYZER_THRESHOLDS.hugeEnumCount) {
    hugeEnums.push({ name: 'root', count: schema.enum.length });
  }

  if (schema.properties && typeof schema.properties === 'object') {
    for (const [propName, propSchema] of Object.entries(schema.properties)) {
      paramCount += 1;
      if (!propSchema || typeof propSchema !== 'object') continue;

      if (typeof propSchema.description === 'string') {
        const docTokens = estimateTextTokens(propSchema.description);
        if (docTokens >= ANALYZER_THRESHOLDS.verboseParamDocTokens) {
          verboseParams.push({ name: propName, tokens: docTokens });
        }
      }

      if (Array.isArray(propSchema.enum) && propSchema.enum.length >= ANALYZER_THRESHOLDS.hugeEnumCount) {
        hugeEnums.push({ name: propName, count: propSchema.enum.length });
      }

      const sub = measureSchemaMetrics(propSchema, depth + 1);
      if (sub.maxDepth > maxDepth) maxDepth = sub.maxDepth;
      enumValuesCount += sub.enumValuesCount;
      verboseParams.push(
        ...sub.verboseParams.map((p) => ({ name: `${propName}.${p.name}`, tokens: p.tokens })),
      );
      hugeEnums.push(
        ...sub.hugeEnums
          .filter((e) => e.name !== 'root')
          .map((e) => ({ name: `${propName}.${e.name}`, count: e.count })),
      );
    }
  }

  if (schema.items && typeof schema.items === 'object') {
    const itemSchemas = Array.isArray(schema.items) ? schema.items : [schema.items];
    for (const item of itemSchemas) {
      const sub = measureSchemaMetrics(item, depth + 1);
      if (sub.maxDepth > maxDepth) maxDepth = sub.maxDepth;
      enumValuesCount += sub.enumValuesCount;
      verboseParams.push(...sub.verboseParams);
      hugeEnums.push(...sub.hugeEnums);
    }
  }

  for (const composite of [schema.oneOf, schema.anyOf, schema.allOf]) {
    if (!Array.isArray(composite)) continue;
    for (const branch of composite) {
      const sub = measureSchemaMetrics(branch, depth + 1);
      if (sub.maxDepth > maxDepth) maxDepth = sub.maxDepth;
      enumValuesCount += sub.enumValuesCount;
      verboseParams.push(...sub.verboseParams);
      hugeEnums.push(...sub.hugeEnums);
    }
  }

  const hasProperties =
    schema.properties && typeof schema.properties === 'object' && Object.keys(schema.properties).length > 0;
  const hasCombinators =
    (Array.isArray(schema.oneOf) && schema.oneOf.length > 0) ||
    (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) ||
    (Array.isArray(schema.allOf) && schema.allOf.length > 0);
  const unconstrained =
    schema.type === 'object' &&
    !hasProperties &&
    !hasCombinators &&
    (schema.additionalProperties === true || schema.additionalProperties === undefined);

  return {
    maxDepth,
    paramCount,
    enumValuesCount,
    verboseParams,
    hugeEnums,
    unconstrained,
  };
}

export function computeDietGrade(totalTokens: number, findingCounts: { errors: number; warnings: number }): DietGrade {
  const scorePenalty =
    Math.floor(totalTokens / 1200) * 10 + findingCounts.errors * 8 + findingCounts.warnings * 3;
  const score = Math.max(0, 100 - scorePenalty);

  if (score >= 92) return 'A+';
  if (score >= 82) return 'A';
  if (score >= 70) return 'B';
  if (score >= 55) return 'C';
  if (score >= 38) return 'D';
  return 'F';
}

export function analyzeManifest(manifest: McpManifest, options?: AnalyzeOptions): AuditReport {
  const modelId = options?.model ?? DEFAULT_MODEL_ID;
  const allFindings: Finding[] = [];
  const serverAudits: ServerAudit[] = [];

  // Track duplicates across all servers and within each server
  const globalToolNames = new Map<string, string[]>();

  let totalTools = 0;
  let totalTokens = 0;
  let totalDescriptionTokens = 0;
  let totalSchemaTokens = 0;

  for (const serverEntry of manifest.servers) {
    const serverFindings: Finding[] = [];
    const toolAudits: ToolAudit[] = [];
    let serverTokens = 0;
    let serverDescriptionTokens = 0;
    let serverSchemaTokens = 0;

    for (const tool of serverEntry.tools) {
      totalTools += 1;
      const seenServers = globalToolNames.get(tool.name) ?? [];
      seenServers.push(serverEntry.server);
      globalToolNames.set(tool.name, seenServers);

      const tok = estimateToolTokens(tool);
      const metrics = measureSchemaMetrics(tool.inputSchema);
      const toolFindings: Finding[] = [];

      // 1. OVERSIZED_DESCRIPTION
      if (tok.descriptionTokens >= ANALYZER_THRESHOLDS.oversizedDescriptionTokens) {
        toolFindings.push({
          rule: 'OVERSIZED_DESCRIPTION',
          severity: tok.descriptionTokens >= 200 ? 'error' : 'warning',
          server: serverEntry.server,
          tool: tool.name,
          message: `Tool description uses ${tok.descriptionTokens} tokens (threshold: ${ANALYZER_THRESHOLDS.oversizedDescriptionTokens}).`,
          tokens: tok.descriptionTokens,
          suggestion: 'Run `mcp-diet slim` to strip boilerplate, examples, and prose fluff.',
        });
      }

      // 2. VERBOSE_PARAM_DOCS
      if (metrics.verboseParams.length > 0) {
        const worst = metrics.verboseParams.reduce((a, b) => (b.tokens > a.tokens ? b : a));
        const sumTokens = metrics.verboseParams.reduce((acc, p) => acc + p.tokens, 0);
        toolFindings.push({
          rule: 'VERBOSE_PARAM_DOCS',
          severity: 'warning',
          server: serverEntry.server,
          tool: tool.name,
          message: `${metrics.verboseParams.length} parameter description(s) are verbose (largest: "${worst.name}" at ${worst.tokens} tok).`,
          tokens: sumTokens,
          suggestion: 'Shorten parameter descriptions to concise imperative hints (<35 tok).',
        });
      }

      // 3. DEEP_NESTED_SCHEMA
      if (metrics.maxDepth >= ANALYZER_THRESHOLDS.deepNestedDepth) {
        toolFindings.push({
          rule: 'DEEP_NESTED_SCHEMA',
          severity: metrics.maxDepth >= 6 ? 'error' : 'warning',
          server: serverEntry.server,
          tool: tool.name,
          message: `inputSchema nests ${metrics.maxDepth} levels deep (threshold: ${ANALYZER_THRESHOLDS.deepNestedDepth}).`,
          tokens: tok.schemaTokens,
          suggestion: 'Flatten nested objects or move complex payloads behind a CLI command.',
        });
      }

      // 4. HUGE_ENUM_LIST
      if (metrics.hugeEnums.length > 0) {
        const worst = metrics.hugeEnums.reduce((a, b) => (b.count > a.count ? b : a));
        toolFindings.push({
          rule: 'HUGE_ENUM_LIST',
          severity: worst.count >= 30 ? 'error' : 'warning',
          server: serverEntry.server,
          tool: tool.name,
          message: `Enum "${worst.name}" lists ${worst.count} values inline (threshold: ${ANALYZER_THRESHOLDS.hugeEnumCount}).`,
          tokens: tok.schemaTokens,
          suggestion: 'Replace huge enums with `type: "string"` + server-side validation or CLI `--help`.',
        });
      }

      // 5. UNCONSTRAINED_SCHEMA
      if (metrics.unconstrained && tool.inputSchema) {
        toolFindings.push({
          rule: 'UNCONSTRAINED_SCHEMA',
          severity: 'info',
          server: serverEntry.server,
          tool: tool.name,
          message: 'Schema is an unconstrained object with no `properties` defined.',
          tokens: tok.schemaTokens,
          suggestion: 'Define explicit properties or document expected keys concisely.',
        });
      }

      const cliCandidate =
        tok.total >= ANALYZER_THRESHOLDS.cliCandidateToolTokens ||
        serverEntry.tools.length >= ANALYZER_THRESHOLDS.cliCandidateMinTools;

      serverTokens += tok.total;
      serverDescriptionTokens += tok.descriptionTokens;
      serverSchemaTokens += tok.schemaTokens;

      toolAudits.push({
        server: serverEntry.server,
        name: tool.name,
        tokens: tok.total,
        nameTokens: tok.nameTokens,
        descriptionTokens: tok.descriptionTokens,
        schemaTokens: tok.schemaTokens,
        maxDepth: metrics.maxDepth,
        paramCount: metrics.paramCount,
        enumValuesCount: metrics.enumValuesCount,
        cliCandidate,
        findings: toolFindings,
      });

      serverFindings.push(...toolFindings);
    }

    // 6. SERVER_BUDGET_EXCEEDED
    if (serverTokens >= ANALYZER_THRESHOLDS.serverBudgetTokens) {
      serverFindings.push({
        rule: 'SERVER_BUDGET_EXCEEDED',
        severity: serverTokens >= ANALYZER_THRESHOLDS.serverBudgetTokens * 2 ? 'error' : 'warning',
        server: serverEntry.server,
        message: `Server "${serverEntry.server}" consumes ${serverTokens.toLocaleString()} tokens/turn (budget: ${ANALYZER_THRESHOLDS.serverBudgetTokens.toLocaleString()}).`,
        tokens: serverTokens,
        suggestion: 'Disable unused tools, slim schemas, or wrap this server with `mcp-diet to-cli`.',
      });
    }

    // 8. CLI_CANDIDATE
    if (
      serverEntry.tools.length >= ANALYZER_THRESHOLDS.cliCandidateMinTools ||
      serverTokens >= ANALYZER_THRESHOLDS.serverBudgetTokens
    ) {
      serverFindings.push({
        rule: 'CLI_CANDIDATE',
        severity: 'info',
        server: serverEntry.server,
        message: `Server exposes ${serverEntry.tools.length} tools (${serverTokens.toLocaleString()} tok/turn) — strong candidate for a compact CLI wrapper (~10-25x savings).`,
        tokens: serverTokens,
        suggestion: `Run \`mcp-diet to-cli --server ${serverEntry.server}\` to generate a <150-token skill stub.`,
      });
    }

    const counts = {
      errors: serverFindings.filter((f) => f.severity === 'error').length,
      warnings: serverFindings.filter((f) => f.severity === 'warning').length,
    };

    serverAudits.push({
      server: serverEntry.server,
      toolCount: serverEntry.tools.length,
      totalTokens: serverTokens,
      descriptionTokens: serverDescriptionTokens,
      schemaTokens: serverSchemaTokens,
      grade: computeDietGrade(serverTokens, counts),
      findings: serverFindings,
      tools: toolAudits.sort((a, b) => b.tokens - a.tokens),
    });

    totalTokens += serverTokens;
    totalDescriptionTokens += serverDescriptionTokens;
    totalSchemaTokens += serverSchemaTokens;
    allFindings.push(...serverFindings);
  }

  // 7. DUPLICATE_TOOL_NAMES
  for (const [toolName, servers] of globalToolNames.entries()) {
    if (servers.length > 1) {
      const unique = [...new Set(servers)];
      allFindings.push({
        rule: 'DUPLICATE_TOOL_NAMES',
        severity: 'error',
        server: unique.join(', '),
        tool: toolName,
        message: `Duplicate tool name "${toolName}" registered ${servers.length} times (${servers.join(', ')}).`,
        tokens: 0,
        suggestion: 'Namespace tool names per server or remove duplicate registrations.',
      });
    }
  }

  const cost = calculateCost(totalTokens, modelId, {
    sessionTurns: options?.sessionTurns,
    monthlySessions: options?.monthlySessions,
  });

  const overallCounts = {
    errors: allFindings.filter((f) => f.severity === 'error').length,
    warnings: allFindings.filter((f) => f.severity === 'warning').length,
  };

  // CLI wrapper replaces full schemas with a ~120-150 token skill stub per server
  const estimatedTokensMin = Math.min(totalTokens, Math.max(80, Math.round(totalTokens / 25)));
  const estimatedTokensMax = Math.min(totalTokens, Math.max(120, Math.round(totalTokens / 10)));
  const percentSavedMin =
    totalTokens > 0 ? Number((((totalTokens - estimatedTokensMax) / totalTokens) * 100).toFixed(1)) : 0;
  const percentSavedMax =
    totalTokens > 0 ? Number((((totalTokens - estimatedTokensMin) / totalTokens) * 100).toFixed(1)) : 0;

  return {
    generatedAt: new Date().toISOString(),
    model: cost.model.id,
    maxTokens: options?.maxTokens,
    totalServers: manifest.servers.length,
    totalTools,
    totalTokens,
    descriptionTokens: totalDescriptionTokens,
    schemaTokens: totalSchemaTokens,
    grade: computeDietGrade(totalTokens, overallCounts),
    contextPercent: cost.contextPercent,
    cliSavingsEstimate: {
      factorMin: 10,
      factorMax: 25,
      estimatedTokensMin,
      estimatedTokensMax,
      percentSavedMin,
      percentSavedMax,
    },
    cost,
    findings: allFindings,
    servers: serverAudits.sort((a, b) => b.totalTokens - a.totalTokens),
    overlap: manifest.servers.length >= 2 ? detectOverlap(manifest) : undefined,
  };
}
