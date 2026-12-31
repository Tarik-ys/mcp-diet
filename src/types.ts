export interface JsonSchema {
  type?: string | string[];
  description?: string;
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema | JsonSchema[];
  required?: string[];
  enum?: unknown[];
  const?: unknown;
  default?: unknown;
  examples?: unknown[];
  additionalProperties?: boolean | JsonSchema;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  $defs?: Record<string, JsonSchema>;
  definitions?: Record<string, JsonSchema>;
  title?: string;
  [key: string]: unknown;
}

export interface McpTool {
  name: string;
  description?: string;
  inputSchema?: JsonSchema;
  annotations?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface McpServerTools {
  server: string;
  tools: McpTool[];
  source?: string;
}

export interface McpManifest {
  servers: McpServerTools[];
}

export interface McpServerConfig {
  name: string;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  type?: string;
  sourcePath: string;
  ide: string;
}

export interface DiscoveredConfig {
  ide: string;
  path: string;
  servers: McpServerConfig[];
}

export type Severity = 'error' | 'warning' | 'info';

export type RuleId =
  | 'OVERSIZED_DESCRIPTION'
  | 'VERBOSE_PARAM_DOCS'
  | 'DEEP_NESTED_SCHEMA'
  | 'HUGE_ENUM_LIST'
  | 'UNCONSTRAINED_SCHEMA'
  | 'SERVER_BUDGET_EXCEEDED'
  | 'DUPLICATE_TOOL_NAMES'
  | 'CLI_CANDIDATE';

export interface Finding {
  rule: RuleId;
  severity: Severity;
  server: string;
  tool?: string;
  message: string;
  tokens: number;
  suggestion: string;
}

export interface ToolAudit {
  server: string;
  name: string;
  tokens: number;
  nameTokens: number;
  descriptionTokens: number;
  schemaTokens: number;
  maxDepth: number;
  paramCount: number;
  enumValuesCount: number;
  cliCandidate: boolean;
  findings: Finding[];
}

export interface ServerAudit {
  server: string;
  toolCount: number;
  totalTokens: number;
  descriptionTokens: number;
  schemaTokens: number;
  grade: DietGrade;
  findings: Finding[];
  tools: ToolAudit[];
}

export type DietGrade = 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';

export interface ModelPricing {
  id: string;
  label: string;
  provider: 'Anthropic' | 'OpenAI' | 'Google';
  contextWindow: number;
  inputPer1M: number;
  cachedInputPer1M: number;
}

export interface CostBreakdown {
  model: ModelPricing;
  perTurnTokens: number;
  contextPercent: number;
  sessionTurns: number;
  uncachedSessionTokens: number;
  uncachedSessionUsd: number;
  cachedSessionUsd: number;
  monthlySessions: number;
  monthlyUncachedUsd: number;
  monthlyCachedUsd: number;
}

export interface AuditReport {
  generatedAt: string;
  model: string;
  maxTokens?: number;
  totalServers: number;
  totalTools: number;
  totalTokens: number;
  descriptionTokens: number;
  schemaTokens: number;
  grade: DietGrade;
  contextPercent: number;
  cliSavingsEstimate: {
    factorMin: number;
    factorMax: number;
    estimatedTokensMin: number;
    estimatedTokensMax: number;
    percentSavedMin: number;
    percentSavedMax: number;
  };
  cost: CostBreakdown;
  findings: Finding[];
  servers: ServerAudit[];
  overlap?: OverlapReport;
}

export interface OverlapPair {
  similarity: number;
  sharedTokens: string[];
  reclaimableTokens: number;
  a: { server: string; tool: string; tokens: number };
  b: { server: string; tool: string; tokens: number };
}

export interface OverlapReport {
  threshold: number;
  totalServers: number;
  totalToolsCompared: number;
  overlapCount: number;
  estimatedReclaimableTokens: number;
  overlappingServerPairs: string[];
  pairs: OverlapPair[];
}

export interface ToolDiffEntry {
  server: string;
  tool: string;
  status: 'added' | 'removed' | 'changed';
  beforeTokens: number;
  afterTokens: number;
  deltaTokens: number;
}

export interface DiffReport {
  model: string;
  modelLabel: string;
  before: {
    servers: number;
    tools: number;
    tokens: number;
    grade: DietGrade;
    monthlyUncachedUsd: number;
    monthlyCachedUsd: number;
  };
  after: {
    servers: number;
    tools: number;
    tokens: number;
    grade: DietGrade;
    monthlyUncachedUsd: number;
    monthlyCachedUsd: number;
  };
  deltaTokens: number;
  deltaPercent: number;
  monthlyUncachedDelta: number;
  monthlyCachedDelta: number;
  added: ToolDiffEntry[];
  removed: ToolDiffEntry[];
  changed: ToolDiffEntry[];
  unchangedCount: number;
  newFindings: Finding[];
  resolvedFindings: Finding[];
  failOnRegression?: number;
  regressionFailed: boolean;
}

export interface BenchLatencyStats {
  avg: number;
  min: number;
  max: number;
}

export interface BenchReport {
  generatedAt: string;
  source: string;
  iterations: number;
  model: string;
  modelLabel: string;
  totalServers: number;
  totalTools: number;
  beforeTokens: number;
  afterSlimTokens: number;
  slimSavedTokens: number;
  slimPercentSaved: number;
  cliWrapperTokens: number;
  cliSavedTokens: number;
  cliPercentSaved: number;
  cliReductionFactor: number;
  monthlyCost: {
    beforeUncachedUsd: number;
    beforeCachedUsd: number;
    afterSlimUncachedUsd: number;
    afterSlimCachedUsd: number;
    afterCliUncachedUsd: number;
    afterCliCachedUsd: number;
    slimMonthlySavingsCachedUsd: number;
    cliMonthlySavingsCachedUsd: number;
  };
  latencyMs: {
    audit: BenchLatencyStats;
    slim: BenchLatencyStats;
    toCli: BenchLatencyStats;
  };
}

export interface SlimChange {
  server: string;
  tool: string;
  field: string;
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
}

export interface SlimResult {
  manifest: McpManifest;
  beforeTokens: number;
  afterTokens: number;
  savedTokens: number;
  percentSaved: number;
  changes: SlimChange[];
}

export interface GeneratedCliOutput {
  server: string;
  scriptFilename: string;
  skillFilename: string;
  scriptContent: string;
  skillContent: string;
  originalTokens: number;
  skillTokens: number;
  reductionFactor: number;
}
