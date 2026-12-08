import { readFileSync } from "node:fs";
import pLimit from "p-limit";
import type { AppConfig } from "./config.js";
import { buildAnalysisData, calendarOf, hotListOf, marketFlowOf, marketSnapshotOf, tradeDateAnchor } from "./analysis.js";
import { DoubaoClient } from "./source/doubao.js";
import { FtshareClient } from "./source/ftshare.js";
import { LlmClient, type ScoreItem } from "./llm.js";
import {
  asSectorName,
  asStockCode,
  asSwCode,
  type Fact,
  type Insight,
  type Keyword,
  type News,
  type NewsQuery,
  type ScoredNews,
  type Sector,
  type SectorBrief,
  type SectorName,
  type Snapshot,
  type Stock,
  type StockCode,
  type SwCode,
  type SwIndustry,
} from "../shared/model.js";

export class PipelineError extends Error {
  constructor(sector: string, step: string, cause: unknown) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    super(`板块 ${sector} 在${step}失败: ${detail}`);
    this.name = "PipelineError";
  }
}

function loadSectorMap(path: string): Map<SwCode, SectorName[]> {
  const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, string[]>;
  const map = new Map<SwCode, SectorName[]>();
  for (const [code, nameList] of Object.entries(raw)) {
    map.set(asSwCode(code), nameList.map((name) => asSectorName(name)));
  }
  return map;
}

function newsKey(news: News): string {
  return news.url !== "" ? `url:${news.url}` : `title:${news.title}`;
}

const COMPACT_DATE_PATTERN = /^(\d{4})(\d{2})(\d{2})$/;
const ISO_DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/;

function validDateParts(year: number, month: number, day: number): boolean {
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// 统一解析上游日期，无效或缺失时间保持未知。
function publishedAtMs(item: { publishedAt: string }): number | null {
  const value = item.publishedAt.trim();
  const compact = COMPACT_DATE_PATTERN.exec(value);
  const iso = ISO_DATE_TIME_PATTERN.exec(value);
  const parts = compact ?? iso;
  if (!parts) {
    return null;
  }
  const year = Number(parts[1]);
  const month = Number(parts[2]);
  const day = Number(parts[3]);
  if (!validDateParts(year, month, day)) {
    return null;
  }
  let normalized = value;
  if (compact) {
    normalized = `${parts[1]}-${parts[2]}-${parts[3]}T00:00:00+08:00`;
  } else if (iso) {
    if (value.length === 10) {
      normalized = `${value}T00:00:00+08:00`;
    } else if (iso[4] === undefined) {
      normalized = `${value}+08:00`;
    }
  }
  const timestamp = Date.parse(normalized);
  return Number.isNaN(timestamp) ? null : timestamp;
}

function comparePublishedAtDesc(left: { publishedAt: string }, right: { publishedAt: string }): number {
  const leftMs = publishedAtMs(left);
  const rightMs = publishedAtMs(right);
  if (leftMs === null) {
    return rightMs === null ? 0 : 1;
  }
  if (rightMs === null) {
    return -1;
  }
  return rightMs - leftMs;
}

function dedupeNews(news: News[]): News[] {
  const seen = new Set<string>();
  const result: News[] = [];
  for (const item of news) {
    const key = newsKey(item);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(item);
  }
  return result;
}

// 进入模型前统一保留窗口内新闻，最新重复项优先。
export function filterNewsWindow(news: News[], start: Date, end: Date): News[] {
  const startMs = start.getTime();
  const endMs = end.getTime();
  const filtered = news.filter((item) => {
    const publishedAt = publishedAtMs(item);
    return publishedAt !== null && publishedAt >= startMs && publishedAt <= endMs;
  });
  return dedupeNews(filtered.sort(comparePublishedAtDesc));
}

function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

// 同一新闻被多个板块选中时合并所属板块，保证全局只打一次分。
interface GlobalNews {
  news: News;
  sectors: Map<SectorName, Keyword[]>;
}

export function mergeGlobalNews(draftList: SectorDraft[]): Map<string, GlobalNews> {
  const globalMap = new Map<string, GlobalNews>();
  for (const draft of draftList) {
    for (const news of draft.selected) {
      const key = newsKey(news);
      let entry = globalMap.get(key);
      if (!entry) {
        entry = { news, sectors: new Map() };
        globalMap.set(key, entry);
      } else if (comparePublishedAtDesc(news, entry.news) < 0) {
        entry.news = news;
      }
      entry.sectors.set(draft.sector.name, draft.keyword);
    }
  }
  return globalMap;
}

export function rankGlobalNews(
  globalMap: Map<string, GlobalNews>,
  scoreByKey: Map<string, { score: number; reason: string }>,
  limit: number,
): Map<string, ScoredNews> {
  const ranked = [...globalMap.entries()].flatMap(([key, entry]) => {
    const score = scoreByKey.get(key);
    if (!score) {
      return [];
    }
    return [{ key, news: entry.news, score: score.score, reason: score.reason }];
  }).sort((left, right) => {
    return right.score - left.score
      || comparePublishedAtDesc(left.news, right.news)
      || (left.key === right.key ? 0 : left.key < right.key ? -1 : 1);
  });
  const topNewsByKey = new Map<string, ScoredNews>();
  for (const item of ranked.slice(0, limit)) {
    topNewsByKey.set(item.key, { ...item.news, score: item.score, reason: item.reason });
  }
  return topNewsByKey;
}

export interface SectorDraft {
  sector: Sector;
  keyword: Keyword[];
  fact: Fact[];
  insight: Insight[];
  selected: News[];
}

export function topNewsForDraft(draft: SectorDraft, topNewsByKey: Map<string, ScoredNews>): ScoredNews[] {
  const selectedKey = new Set(draft.selected.map((item) => newsKey(item)));
  return [...topNewsByKey.values()].filter((item) => selectedKey.has(newsKey(item)));
}

function shanghaiDate(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return parts.replaceAll("-", "");
}

function shanghaiHour(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    hour: "2-digit",
    hourCycle: "h23",
  }).format(now));
}

function shiftCompactDate(date: string, day: number): string {
  const value = new Date(Date.UTC(
    Number(date.slice(0, 4)),
    Number(date.slice(4, 6)) - 1,
    Number(date.slice(6, 8)),
  ));
  value.setUTCDate(value.getUTCDate() + day);
  return value.toISOString().slice(0, 10).replaceAll("-", "");
}

/**
 * 按自然月偏移 YYYYMM 月份键
 *
 * :param month: 六位月份键，例如 202612。
 * :param offset: 需要偏移的月份数，可以为负数。
 * :return: 偏移后的六位月份键。
 */
function shiftMonth(month: string, offset: number): string {
  const index = Number(month.slice(0, 4)) * 12 + Number(month.slice(4, 6)) - 1 + offset;
  const year = Math.floor(index / 12);
  const value = (index % 12 + 12) % 12 + 1;
  return `${year}${String(value).padStart(2, "0")}`;
}

const INDEX_LIST = [
  { code: "000001.SH", name: "上证指数" },
  { code: "399001.SZ", name: "深证成指" },
  { code: "399006.SZ", name: "创业板指" },
  { code: "000688.SH", name: "科创 50" },
  { code: "000300.SH", name: "沪深 300" },
  { code: "000852.SH", name: "中证 1000" },
  { code: "932000.CSI", name: "中证 2000" },
] as const;

export interface PipelineDeps {
  config: AppConfig;
  ftshare: FtshareClient;
  doubao: DoubaoClient;
  llm: LlmClient;
  sectorMapPath?: string;
  now?: () => Date;
}

interface NewsSupplement {
  fact: Fact[];
  insight: Insight[];
  web: News[];
}

export async function collectNewsSupplement(
  config: AppConfig,
  ftshare: FtshareClient,
  doubao: DoubaoClient,
  sector: Sector,
  queryList: NewsQuery[],
  start: Date,
  end: Date,
): Promise<NewsSupplement> {
  const result = await Promise.all(queryList.map(async (item) => {
    const [fact, insight, web] = await Promise.all([
      ftshare.searchFact(sector.name, config.pipeline.factLimit, { keyword: item.query }),
      ftshare.searchInsight(sector.name, config.pipeline.insightLimit, { keyword: item.query }),
      doubao.searchWeb(item.query, config.doubao.count, config.doubao.timeRange),
    ]);
    return { fact, insight, web };
  }));
  return {
    fact: mergeKnowledge(result.flatMap((item) => item.fact), []),
    insight: mergeKnowledge(result.flatMap((item) => item.insight), []),
    web: filterNewsWindow(result.flatMap((item) => item.web), start, end),
  };
}

export async function buildSnapshot(deps: PipelineDeps, generation: number): Promise<Snapshot> {
  const { config, ftshare, doubao, llm } = deps;
  const now = deps.now ?? (() => new Date());
  const sectorMapPath = deps.sectorMapPath ?? "data/sector-map.json";
  const swToSector = loadSectorMap(sectorMapPath);
  const end = now();
  const date = shanghaiDate(end);
  const historyStart = shiftCompactDate(date, -60);

  // 基础快照、市场截面与三个月交易日历并行读取。
  const [
    sectorList,
    stockList,
    swLatest,
    indexCandles,
    swQuoteRows,
    boardRows,
    previousCalendarRows,
    currentCalendarRows,
    nextCalendarRows,
    marketSnapshot,
    dapanFlow,
    stockSnapshots,
  ] = await Promise.all([
    ftshare.listSector(config.pipeline.market),
    ftshare.listStock(),
    ftshare.latestSwLevel1(date, 10),
    ftshare.getIndexCandles(INDEX_LIST.map((item) => item.code), end.getTime() - 60 * 86400000, end.getTime(), 21),
    ftshare.getSwQuotes(historyStart, date),
    ftshare.getBoardOhlc(historyStart, date),
    ftshare.getTradeCalendar(shiftMonth(date.slice(0, 6), -1)),
    ftshare.getTradeCalendar(date.slice(0, 6)),
    ftshare.getTradeCalendar(shiftMonth(date.slice(0, 6), 1)),
    ftshare.getMarketSnapshot(),
    ftshare.getDapanFlow(),
    ftshare.getStockSnapshots([]),
  ]);
  const calendar = calendarOf([...previousCalendarRows, ...currentCalendarRows, ...nextCalendarRows]);
  const anchor = tradeDateAnchor(end, calendar);
  const tradeDate = anchor.date.replaceAll("-", "");
  const previousTradeDate = anchor.previousDate.replaceAll("-", "");
  const [sw2, sw3, limitUp, limitDown, limitBreak, previousLimitUp, hotList, northbound] = await Promise.all([
    ftshare.listSwIndustry(swLatest.date, 2),
    ftshare.listSwIndustry(swLatest.date, 3),
    ftshare.getLimitList("up", tradeDate),
    ftshare.getLimitList("down", tradeDate),
    ftshare.getLimitList("up_break", tradeDate),
    ftshare.getLimitList("up", previousTradeDate),
    ftshare.getThsHotList(),
    ftshare.getNorthbound(tradeDate),
  ]);
  const sw1 = swLatest.rows;

  const sectorByName = new Map<SectorName, Sector>(sectorList.map((item) => [item.name, item]));
  const missing: string[] = [];
  for (const nameList of swToSector.values()) {
    for (const name of nameList) {
      if (!sectorByName.has(name)) {
        missing.push(name);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(`映射表板块名不在板块列表中: ${[...new Set(missing)].join(", ")}`);
  }

  const level1 = sw1;
  const swCodeList = [...new Set([...sw1, ...sw2, ...sw3].map((item) => item.code))];
  // 申万估值接口要求单个行业代码，取得全部行业代码后再并发读取各行业指标。
  const [constituentList, swMetricRows] = await Promise.all([
    Promise.all(level1.map((item) => ftshare.listSwConstituent(item.code))),
    ftshare.getSwMetrics(swCodeList, historyStart, date),
  ]);
  const stock = new Map<StockCode, Stock>();
  const nameByCode = new Map(stockList.map((item) => [item.code, item.name]));
  for (const rows of constituentList) {
    for (const row of rows) {
      const name = row.name || nameByCode.get(row.code) || "";
      stock.set(row.code, { ...row, name });
    }
  }
  for (const item of stockList) {
    if (!stock.has(asStockCode(item.code))) {
      stock.set(asStockCode(item.code), {
        code: asStockCode(item.code),
        name: item.name,
        swLevel1Code: null,
        swLevel2Code: null,
        swLevel3Code: null,
      });
    }
  }
  const stockByName = new Map<string, StockCode>();
  for (const item of stock.values()) {
    if (item.name !== "" && !stockByName.has(item.name)) {
      stockByName.set(item.name, item.code);
    }
  }

  const sw = new Map<SwCode, SwIndustry>();
  for (const item of [...sw1, ...sw2, ...sw3]) {
    sw.set(item.code, item);
  }

  const analysis = await buildAnalysisData({
    now: end,
    marketSnapshot,
    dapanFlow,
    limitUp,
    limitDown,
    limitBreak,
    previousLimitUp,
    stockSnapshots,
    unlock: [],
    stock,
    sw,
    swToSector,
    sectorList,
    swMetrics: swMetricRows,
    swQuotes: swQuoteRows,
    boardRows,
    indexCandles,
    calendar,
  }, (text, previousTradingDay) => llm.reviewMarket(text, previousTradingDay));

  const limit = pLimit(config.pipeline.sectorConcurrency);
  const start = new Date(end.getTime() - config.pipeline.newsWindowHour * 60 * 60 * 1000);
  const draftList = await Promise.all(sectorList.map((sector) => limit(async () => {
    return collectSector(config, ftshare, doubao, llm, sector, start, end, date);
  })));

  const globalMap = mergeGlobalNews(draftList);

  const scoreItemList: ScoreItem[] = [...globalMap.entries()].map(([key, entry]) => ({
    id: key,
    title: entry.news.title,
    summary: entry.news.summary,
    source: entry.news.source,
    publishedAt: entry.news.publishedAt,
    authority: entry.news.authority,
    sectors: [...entry.sectors.entries()].map(([name, keyword]) => ({
      name,
      keyword: keyword.map((item) => item.keyword),
    })),
  }));
  const batchList = chunk(scoreItemList, config.pipeline.scoreBatchSize);
  const scoreMapList = await Promise.all(batchList.map((batch) => llm.scoreNewsBatch(batch)));
  const scoreByKey = new Map<string, { score: number; reason: string }>();
  for (const scoreMap of scoreMapList) {
    for (const [key, value] of scoreMap) {
      scoreByKey.set(key, value);
    }
  }

  const topNewsByKey = rankGlobalNews(globalMap, scoreByKey, config.pipeline.topNewsTotal);

  const briefEntries = await Promise.all(draftList.map((draft) => limit(async () => {
    const topNews = topNewsForDraft(draft, topNewsByKey);
    const queryList = await stepOf(draft.sector.name, "规划补充查询", llm.planNewsQueries(draft.sector, topNews, draft.fact, draft.insight));
    const supplement = await stepOf(draft.sector.name, "补充新闻语料", collectNewsSupplement(config, ftshare, doubao, draft.sector, queryList, start, end));
    const fact = mergeKnowledge(draft.fact, supplement.fact);
    const insight = mergeKnowledge(draft.insight, supplement.insight);
    const evidence = await stepOf(draft.sector.name, "生成语料摘要", llm.summarizeNewsEvidence(draft.sector, topNews, fact, insight, supplement.web));
    const sectorMarket = analysis.sectorMarket.get(draft.sector.name) ?? { changePct: null, industryStrengthRank: null };
    const sectorAnalysis = await stepOf(draft.sector.name, "影响分析", llm.analyzeSector(draft.sector, draft.keyword, topNews, insight, evidence, sectorMarket));
    const brief: SectorBrief = {
      sector: draft.sector,
      keyword: draft.keyword,
      fact,
      insight,
      topNews,
      evidence,
      analysis: sectorAnalysis,
    };
    return [draft.sector.name, brief] as const;
  })));

  return {
    generation,
    generatedAt: end.toISOString(),
    brief: new Map(briefEntries),
    stock,
    stockByName,
    swToSector,
    sw,
    market: {
      snapshot: marketSnapshotOf(marketSnapshot, end.toISOString(), limitUp.length, limitDown.length, limitBreak.length),
      flow: marketFlowOf(dapanFlow, northbound),
      hot: hotListOf(hotList),
      analysis: analysis.data,
      emotion: analysis.data.emotion,
      unlock: analysis.data.unlock,
      calendar: analysis.data.calendar,
    },
    index: INDEX_LIST.map((item) => {
      const latest = indexCandles.get(item.code)?.at(-1);
      const latestDate = latest?.time.replaceAll("-", "") ?? "";
      const closed = latest !== undefined && latestDate !== ""
        && (latestDate < date || (latestDate === date && shanghaiHour(end) >= 15));
      return {
        code: item.code,
        name: item.name,
        close: latest?.close ?? null,
        changePct: latest?.changePct ?? null,
        closed,
        asOf: latest?.time ?? anchor.date,
      };
    }),
    indexCandles,
    swMetric: analysis.swMetric,
    boardQuote: analysis.boardQuote,
    board: analysis.board,
    calendar,
    analysisData: analysis.data,
    rank: analysis.rank,
  };
}

async function stepOf<T>(sector: string, step: string, work: Promise<T>): Promise<T> {
  return work.catch((cause: unknown) => {
    throw new PipelineError(sector, step, cause);
  });
}

async function collectSector(
  config: AppConfig,
  ftshare: FtshareClient,
  doubao: DoubaoClient,
  llm: LlmClient,
  sector: Sector,
  start: Date,
  end: Date,
  date: string,
): Promise<SectorDraft> {
  const influenceFilter = { minInfluence: config.pipeline.minInfluenceExclusive + 1 };
  const [recentFact, topFact, recentInsight, topInsight, web] = await stepOf(sector.name, "收集语料", Promise.all([
    ftshare.searchFact(sector.name, config.pipeline.factLimit, { date }),
    ftshare.searchFact(sector.name, config.pipeline.influenceLimit, influenceFilter),
    ftshare.searchInsight(sector.name, config.pipeline.insightLimit, { date }),
    ftshare.searchInsight(sector.name, config.pipeline.influenceLimit, influenceFilter),
    doubao.searchWeb(`${sector.name} 最新`, config.doubao.count, config.doubao.timeRange),
  ]));
  const fact = mergeKnowledge(recentFact, topFact);
  const insight = mergeKnowledge(recentInsight, topInsight);
  const recentWeb = filterNewsWindow(web, start, end);
  const keyword = await stepOf(sector.name, "生成关键词", llm.generateKeyword(sector, fact, insight, recentWeb, config.pipeline.keywordPerSector));
  const searched = await stepOf(sector.name, "检索新闻", Promise.all(keyword.map((item) => ftshare.searchNews(
    item.keyword,
    config.pipeline.newsPerKeyword,
    start.toISOString(),
    end.toISOString(),
  ))));
  const candidate = filterNewsWindow([...recentWeb, ...searched.flat()], start, end);
  const selected = await stepOf(sector.name, "选择新闻", llm.selectSectorNews(sector.name, keyword, candidate, config.pipeline.sectorNewsLimit));
  return { sector, keyword, fact, insight, selected };
}

// 知识先按发布时间倒序排列再合并，重复 id 保留较新版本，未知日期排在最后。
function mergeKnowledge<T extends { id: string; title: string; publishedAt: string }>(recent: T[], top: T[]): T[] {
  const seen = new Set<string>();
  const result: T[] = [];
  for (const item of [...recent, ...top].sort(comparePublishedAtDesc)) {
    const key = item.id !== "" ? `id:${item.id}` : `title:${item.title}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(item);
  }
  return result;
}
