export { ANALYZER_THRESHOLDS, analyzeManifest, computeDietGrade } from './analyzer.js';
export type { AnalyzeOptions } from './analyzer.js';

export { generateCliWrapper } from './cli-generator.js';

export {
  REDACTED_VALUE,
  discoverMcpConfigs,
  getCandidateConfigPaths,
  parseConfigContent,
  redactEnv,
} from './discovery.js';

export {
  encodeJsonRpc,
  inspectDiscoveredServers,
  inspectLiveStdioServer,
  loadManifestFromFile,
  parseManifest,
} from './inspector.js';
export type { LiveInspectOptions, StdioFraming } from './inspector.js';

export {
  DEFAULT_MODEL_ID,
  DEFAULT_MONTHLY_SESSIONS,
  DEFAULT_SESSION_TURNS,
  MODELS,
  calculateCost,
  listModels,
  resolveModel,
} from './pricing.js';

export {
  renderDiscoveryReport,
  renderHtmlReport,
  renderJsonReport,
  renderSlimSummary,
  renderTerminalReport,
} from './reporter.js';

export { slimDescription, slimManifest } from './slimmer.js';

export {
  estimateJsonTokens,
  estimateTextTokens,
  estimateToolTokens,
} from './tokenizer.js';

export type {
  AuditReport,
  CostBreakdown,
  DietGrade,
  DiscoveredConfig,
  Finding,
  GeneratedCliOutput,
  JsonSchema,
  McpManifest,
  McpServerConfig,
  McpServerTools,
  McpTool,
  ModelPricing,
  RuleId,
  ServerAudit,
  Severity,
  SlimChange,
  SlimResult,
  ToolAudit,
} from './types.js';
