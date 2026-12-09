// 前后端共用的领域类型。品牌类型防止申万代码、股票代码和板块名混用。

export type SectorName = string & { readonly brand: "SectorName" };
export type StockCode = string & { readonly brand: "StockCode" };
export type SwCode = string & { readonly brand: "SwCode" };

export function asSectorName(value: string): SectorName {
  return value as SectorName;
}

export function asStockCode(value: string): StockCode {
  return value as StockCode;
}

export function asSwCode(value: string): SwCode {
  return value as SwCode;
}

export interface Sector {
  name: SectorName;
  description: string;
  sectorType: string;
  market: string;
  alias: string[];
}

export interface SwIndustry {
  code: SwCode;
  name: string;
  level: 1 | 2 | 3;
}

export interface Stock {
  code: StockCode;
  name: string;
  swLevel1Code: SwCode | null;
  swLevel2Code: SwCode | null;
  swLevel3Code: SwCode | null;
}

export interface Fact {
  id: string;
  sector: SectorName;
  title: string;
  summary: string;
  publishedAt: string;
  influence: number | null;
}

export interface InsightEntity {
  name: string;
}

export interface Insight {
  id: string;
  sector: SectorName;
  title: string;
  summary: string;
  entity: InsightEntity[];
  publishedAt: string;
  influence: number | null;
}

export interface News {
  id: string;
  title: string;
  source: string;
  url: string;
  summary: string;
  publishedAt: string;
  authority: string;
  origin: "ftshare" | "doubao";
}

export interface SearchIntent {
  query: string;
  where: string;
}

export interface ScoredNews extends News {
  score: number;
  reason: string;
}

export const NEWS_EVIDENCE_MAX_CHAR = 1000;
export const NEWS_QUERY_LIMIT = 6;

export interface NewsQuery {
  query: string;
  reason: string;
}

export interface NewsEvidence {
  newsId: string;
  summary: string;
}

export interface SectorBrief {
  sector: Sector;
  searchIntent: SearchIntent[];
  fact: Fact[];
  insight: Insight[];
  topNews: ScoredNews[];
  // 每条新闻对应一段带来源编号的摘要，原始语料只留在服务端。
  evidence: NewsEvidence[];
  analysis: string;
}

export interface Candle {
  symbol: StockCode;
  time: string;
  open: number;
  high: number;
  low: number;
  close: number;
  changePct: number | null;
  amount: number | null;
  turnoverRate: number | null;
}

export interface Holding {
  input: string;
  stock: Stock | null;
  recognized: boolean;
}

export type NodeId = string & { readonly brand: "NodeId" };

export function asNodeId(value: string): NodeId {
  return value as NodeId;
}

export type NodeKind =
  | "stock" | "sw" | "sector" | "news" | "analysis"
  | "market" | "unlock" | "index" | "event" | "valuation" | "rank";

export type ContentId =
  | NodeKind
  | "market.unlock"
  | "stock.pattern"
  | "stock.momentum";

export const DEFAULT_CONTENT: NodeKind[] = [
  "market", "index", "sw", "sector", "stock", "event", "valuation",
  "news", "analysis", "rank",
];

export interface MarketSnapshot {
  asOf: string;
  up: number;
  down: number;
  flat: number;
  turnover: string;
  limitUp: number;
  limitDown: number;
  limitBreak: number;
}

export interface MarketFlow {
  asOf: string;
  mainNet: number | null;
  xlargeNet: number | null;
  largeNet: number | null;
  midNet: number | null;
  smallNet: number | null;
  northAmount: string | null;
}

export interface HotItem {
  rank: number;
  code: string;
  name: string;
  hot: number | null;
  changePct: number | null;
}

export interface MarketAnalysisData {
  state: string;
  rotation: string;
  emotion: string;
  industryStrength: string;
  industryQuadrant: string;
  limitTheme: string;
  unlock: string;
  calendar: string;
  review: string;
  asOf: string;
  today: string;
  todayIsTradingDay: boolean;
  currentTradeDate: string;
  previousTradeDate: string;
  nextTradeDate: string | null;
  monthTradeDays: TradeDate[];
}

export interface IndexPoint {
  code: string;
  name: string;
  close: number | null;
  changePct: number | null;
  closed: boolean;
  asOf: string;
}

export interface StockQuote {
  asOf: string;
  price: number | null;
  changePct: number | null;
  amplitude: number | null;
  turnoverRate: number | null;
  volumeRatio: number | null;
  marketCap: number | null;
  peTtm: number | null;
  change5: number | null;
  change20: number | null;
  st: boolean;
  missing: boolean;
}

export interface StockValuation {
  asOf: string;
  peTtm: number | null;
  peLyr: number | null;
  pbMrq: number | null;
  pcfTtm: number | null;
  psTtm: number | null;
  peg: number | null;
  totalMarketCap: number | null;
  floatMarketCap: number | null;
  totalShares: number | null;
  floatShares: number | null;
  close: number | null;
  changePct: number | null;
}

export interface StockFactor {
  ma20: number | null;
  ma60: number | null;
  bollUpper: number | null;
  bollMid: number | null;
  bollLower: number | null;
  atr: number | null;
  rsi: number | null;
  kdjK: number | null;
  kdjD: number | null;
  kdjJ: number | null;
  pattern: string | null;
  asOf: string;
}

export interface UnlockBatch {
  date: string;
  marketCap: number | null;
  ratio: number | null;
}

export interface StockComment {
  score: number | null;
  focus: number | null;
  desire: number | null;
  org: number | null;
  asOf: string;
}

export interface RankMember {
  code: StockCode;
  name: string;
  changePct: number | null;
  amount: number | null;
}

export interface StockFlowMinute {
  minute: string;
  mainNet: number | null;
  xlargeNet: number | null;
  largeNet: number | null;
  mediumNet: number | null;
  smallNet: number | null;
  totalNet: number | null;
  asOf: string;
  source: "intraday" | "dailyClose";
}

export interface StockFlowDay {
  date: string;
  close: number | null;
  changePct: number | null;
  turnoverRate: number | null;
  inflow: number | null;
  outflow: number | null;
  netAmount: number | null;
  turnoverAmount: number | null;
}

export interface StockFlow {
  minute: StockFlowMinute | null;
  daily: StockFlowDay[];
}

export type MarketEmotion = string;
export type MarketAnalysis = MarketAnalysisData;
export type UnlockSummary = string;
export type TradeCalendar = string;
export type TradeDate = string;
export type SwMetric = string;

export interface BoardOhlc {
  time: string;
  open: number | null;
  high: number | null;
  low: number | null;
  close: number | null;
  amount: number | null;
  changePct: number | null;
}

export interface MarketData {
  snapshot: MarketSnapshot | null;
  flow: MarketFlow | null;
  hot: HotItem[];
  analysis: MarketAnalysisData | null;
  emotion?: MarketEmotion | null;
  hotList?: HotItem[] | null;
  unlock?: UnlockSummary | null;
  calendar?: TradeCalendar | null;
}

export interface MarketBody {
  kind: "market";
  snapshot: MarketSnapshot | null;
  flow: MarketFlow | null;
  emotion: MarketEmotion | null;
  hotList: HotItem[] | null;
  analysis: MarketAnalysis | null;
  unlock: UnlockSummary | null;
  calendar: TradeCalendar | null;
}

export interface IndexBody {
  kind: "index";
  code: string;
  name: string;
  candles: Candle[];
}

export interface EventBody {
  kind: "event";
  stock: StockCode;
  unlock: UnlockBatch[] | null;
  comment: StockComment | null;
  limitBrief: string | null;
  limitAttribution: string | null;
  unavailable?: string[];
}

export interface RankBody {
  kind: "rank";
  swCode: SwCode;
  members: RankMember[];
}

interface MarketHotBody {
  kind: "market";
  snapshot: MarketSnapshot | null;
  flow: MarketFlow | null;
  hot: HotItem[];
  analysis: MarketAnalysisData | null;
}

interface IndexPointBody {
  kind: "index";
  code: string;
  name: string;
  point: IndexPoint | null;
}

interface RankGroupBody {
  kind: "rank";
  swCode: SwCode;
  name: string;
  gain: RankMember[];
  loss: RankMember[];
  amount: RankMember[];
}

export type NodeBody =
  | { kind: "stock"; code: StockCode; name: string; quote: StockQuote | null; factor: StockFactor | null; flow: StockFlow | null }
  | { kind: "sw"; code: SwCode; level: 1 | 2 | 3; metric: string }
  | { kind: "sector"; name: SectorName; description: string; alias: string[]; quote: string }
  | { kind: "news"; title: string; source: string; url: string; summary: string; publishedAt: string; score: number; reason: string; evidence: string }
  | { kind: "analysis"; sector: SectorName; markdown: string }
  | MarketBody
  | { kind: "unlock"; text: string }
  | MarketHotBody
  | IndexBody
  | IndexPointBody
  | EventBody
  | { kind: "valuation"; stock: StockCode; valuation: StockValuation | null }
  | RankBody
  | RankGroupBody;

export interface GraphNode {
  id: NodeId;
  label: string;
  weight: number;
  body: NodeBody;
}

export type EdgeKind =
  | "constituent" | "parent" | "map"
  | "belong" | "analyze" | "cite" | "mention"
  | "attach";

export type EdgeNote =
  | { kind: "none" }
  | { kind: "score"; score: number; reason: string }
  | { kind: "snippet"; text: string; start: number; end: number };

export interface GraphEdge {
  id: string;
  source: NodeId;
  target: NodeId;
  kind: EdgeKind;
  note: EdgeNote;
}

export interface KnowledgeGraph {
  generation: number;
  generatedAt: string;
  systemContext: string;
  node: GraphNode[];
  edge: GraphEdge[];
  maxContextChar: number;
}

export interface CaptureEntry {
  id: NodeId;
  stock: StockCode[];
}

export interface Quote {
  code: StockCode;
  close: number;
  changePct: number | null;
  time: string;
}

export interface Capture {
  generation: number;
  holding: Holding[];
  node: GraphNode[];
  edge: GraphEdge[];
  captured: CaptureEntry[];
  quote: Quote[];
}

export interface ContextSelection {
  watch: string[];
  kind: NodeKind[];
  include: NodeId[];
  exclude: NodeId[];
  all: boolean;
  section?: string[];
}

export interface RenderLimit {
  exclude: NodeKind[];
  candleDay: number;
  newsPerSector: number;
  indexSummaryOnly: boolean;
  factorBrief: boolean;
  flowBrief: boolean;
}

export const LIMIT_FULL: RenderLimit = {
  exclude: [],
  candleDay: 10,
  newsPerSector: 3,
  indexSummaryOnly: false,
  factorBrief: false,
  flowBrief: false,
};

export const DEGRADE_STEP: RenderLimit[] = [
  { ...LIMIT_FULL, exclude: ["rank"], factorBrief: true, flowBrief: true },
  { ...LIMIT_FULL, exclude: ["rank", "event"], candleDay: 5, indexSummaryOnly: true, factorBrief: true, flowBrief: true },
  { ...LIMIT_FULL, exclude: ["rank", "event"], candleDay: 5, indexSummaryOnly: true, factorBrief: true, flowBrief: true, newsPerSector: 1 },
];

export type LitReason =
  | { kind: "capture"; stock: StockCode }
  | { kind: "kind" }
  | { kind: "include" }
  | { kind: "all" };

export interface StockDetail {
  stock: Stock;
  swPath: SwIndustry[];
  candle: Candle[];
}

export interface ContextSize {
  char: number;
  charByKind: Partial<Record<NodeKind, number>>;
}

export interface ContextDigest extends ContextSize {
  nodeId: NodeId[];
  count: Partial<Record<NodeKind, number>>;
  degraded: { batch: number; over: boolean };
}

// 当前 selection 对应的已渲染上下文，由服务端 renderContext 产出，客户端只展示与复制。
export interface RenderedContext {
  markdown: string;
  digest: ContextDigest;
}

export interface ChatTurn {
  role: "user" | "assistant";
  content: string;
}

export type RefreshState = "started" | "running" | "fresh";

export interface RefreshTicket {
  state: RefreshState;
  startedAt: string | null;
  generation: number | null;
}

export interface Snapshot {
  generation: number;
  generatedAt: string;
  brief: Map<SectorName, SectorBrief>;
  stock: Map<StockCode, Stock>;
  stockByName: Map<string, StockCode>;
  swToSector: Map<SwCode, SectorName[]>;
  sw: Map<SwCode, SwIndustry>;
  market: MarketData | null;
  index: IndexPoint[];
  indexCandles?: Map<string, Candle[]>;
  swMetric: Map<SwCode, SwMetric>;
  boardQuote: Map<SectorName, string>;
  board?: Map<string, BoardOhlc>;
  calendar: TradeDate[] | null;
  analysisData?: MarketAnalysisData;
  rank?: Map<SwCode, RankMember[]>;
}
