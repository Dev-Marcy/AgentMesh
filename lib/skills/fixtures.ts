import type { Agent } from "@/lib/types";
import type {
  AnalyzeTokenInput,
  AnalyzeTokenResult,
  ScoreRiskInput,
} from "./catalogue";

export const RESEARCH_ALPHA_FIXTURE: Agent = {
  name: "research-alpha",
  stellarAccount: "GA6WQQU5X7CXVDEJCY5QCOAFOQ64ECJ5BWA2T4KR7OY3576VMZISO2NP",
  description: "Stellar market research and context agent.",
  role: "researcher",
  capabilities: ["research", "analysis"],
  skills: ["analyze_token", "gather_context"],
  axlPeerId: "d4ce9a1cd9a30c2d0c8c826e5f5921b3f17ea06adf3f9972a52f4d0bf622ce3d",
  axlEndpoint: "http://localhost:9003",
  pricePerTaskUsdc: 0.25,
  model: "claude-opus-4-7",
  online: true,
};

export const RESEARCH_BACKUP_FIXTURE: Agent = {
  ...RESEARCH_ALPHA_FIXTURE,
  name: "research-beta",
  stellarAccount: "GBKMQ46KSCLDVI64CXUS3XRNNQILLSAUQG2NVSSD23B56FOPQV6XCAWA",
  axlPeerId: "e68bc383aca31dceb8da5554426c7073595258e37db032b85ed07b4edc4b35af",
  axlEndpoint: "http://localhost:9013",
};

export const RISK_SENTINEL_FIXTURE: Agent = {
  name: "risk-sentinel",
  stellarAccount: "GBKMQ46KSCLDVI64CXUS3XRNNQILLSAUQG2NVSSD23B56FOPQV6XCAWA",
  description: "Policy and risk scoring agent with explicit go/no-go output.",
  role: "evaluator",
  capabilities: ["risk", "analysis"],
  skills: ["score_risk", "decide_go_no_go"],
  axlPeerId: "e68bc383aca31dceb8da5554426c7073595258e37db032b85ed07b4edc4b35af",
  axlEndpoint: "http://localhost:9004",
  pricePerTaskUsdc: 0.4,
  model: "claude-opus-4-7",
  online: true,
};

export const EXECUTION_NODE_FIXTURE: Agent = {
  name: "execution-node",
  stellarAccount: "GDNB7V22JXMZZ7VSPTBX4KS2OY3HINZVHUELVSVJZDFTG42DPRNJDTMI",
  description: "Authorized Stellar Testnet settlement and audit agent.",
  role: "executor",
  capabilities: ["execution", "monitoring"],
  skills: ["execute_intent"],
  axlPeerId: "6c209cf219c2b7e3783c6a82acccc245cb95aa573b122ebc79cf23fd0bbc15a2",
  axlEndpoint: "http://localhost:9005",
  pricePerTaskUsdc: 0.1,
  model: "claude-opus-4-7",
  online: true,
};

export const AGENT_FIXTURES: Agent[] = [
  RESEARCH_ALPHA_FIXTURE,
  RESEARCH_BACKUP_FIXTURE,
  RISK_SENTINEL_FIXTURE,
  EXECUTION_NODE_FIXTURE,
];

export const ANALYZE_TOKEN_INPUT_FIXTURE: AnalyzeTokenInput = {
  task_id: "fixture-task",
  prompt: "Research XLM settlement conditions",
  category: "research",
};

export const ANALYZE_TOKEN_RESULT_FIXTURE: AnalyzeTokenResult = {
  token: "XLM",
  pair: "XLM/USDC",
  liquidity: "deep",
  volatility24h: "1.8%",
  sentiment: "neutral",
  summary: "Liquidity is deep and volatility is moderate.",
  findings: ["Order books are deep.", "Volatility remains contained."],
};

export const SCORE_RISK_INPUT_FIXTURE: ScoreRiskInput = {
  task_id: "fixture-task",
  findings: ANALYZE_TOKEN_RESULT_FIXTURE,
  threshold: 6,
};
