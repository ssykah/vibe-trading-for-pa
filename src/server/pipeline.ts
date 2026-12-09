import { readFileSync } from "node:fs";
import pLimit from "p-limit";
import type { AppConfig } from "./config.js";
import { buildAnalysisData, calendarOf, hotListOf, marketFlowOf, marketSnapshotOf, systemContextOf, tradeDateAnchor } from "./analysis.js";
import { DoubaoClient } from "./source/doubao.js";
import { FtshareClient } from "./source/ftshare.js";
import { LlmClient, type ScoreItem } from "./llm.js";
import {
  asSectorName,
  asStockCode,
  asSwCode,
  type Fact,
  type Insight,
  type SearchIntent,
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

export function newsKey(news: News): string {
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

export function newsWindowStart(now: Date): Date {
  const windowHour = shanghaiHour(now) < 9 ? 8 : 3;
  return new Date(now.getTime() - windowHour * 60 * 60 * 1000);
}

/**
 * 按北京时间动态窗口筛选有效新闻并补全空白标题
 *
 * 09:00 前保留过去 8 小时，09:00 起保留过去 3 小时，窗口包含起点和当前时刻。
 * 无法解析时间、窗口外、未来时间和空白链接的新闻会被剔除，结果按发布时间倒序并按链接去重。
 *
 * :param news: 待筛选的新闻列表。
 * :param now: 当前时刻，窗口分界按 Asia/Shanghai 判断。
 * :return: 筛选、标题补全、排序和去重后的新闻列表。
 *
 * Sample 输入：``news=[{ title: ' ', summary: '正文', url: 'https://example.test', publishedAt: '2026-12-07T08:00:00+08:00' }], now=new Date('2026-12-07T01:00:00Z')``
 * Sample 输出：``[{ title: '正文', url: 'https://example.test' }]``
 */
export function filter_recent_news(news: News[], now: Date): News[] {
  const startMs = newsWindowStart(now).getTime();
  const endMs = now.getTime();
  const filtered = news.flatMap((item) => {
    const publishedAt = publishedAtMs(item);
    const url = item.url.trim();
    if (publishedAt === null || publishedAt < startMs || publishedAt > endMs || url === "") {
      return [];
    }
    const title = item.title.trim() || Array.from(item.summary.trim()).slice(0, 50).join("");
    return [{ ...item, title, url }];
  });
  filtered.sort(comparePublishedAtDesc);
  const seen = new Set<string>();
  return filtered.filter((item) => {
    if (seen.has(item.url)) {
      return false;
    }
    seen.add(item.url);
    return true;
  });
}

export interface SearchIntentNews {
  searchIntent: SearchIntent;
  news: News[];
}

export interface SectorCandidate {
  news: News;
  searchIntent: SearchIntent[];
}

/**
 * 合并各搜索意图的新闻并保留每条新闻的全部搜索意图关联
 *
 * 每条意图独立执行动态筛选并保留限定数量，合并时按链接去重。
 * 已达到板块数量上限后，仍会为已有候选补充后续意图关联。
 *
 * :param resultList: 每条搜索意图及其原始检索结果。
 * :param now: 当前时刻，用于动态新闻窗口。
 * :param candidatePerSearchIntent: 每条搜索意图最多保留的候选数量。
 * :param candidateLimit: 板块最多保留的去重候选数量。
 * :return: 带搜索意图关联的板块候选列表。
 *
 * Sample 输入：``resultList=[{ searchIntent: { query: '产能变化', where: '公司公告' }, news: [] }], candidatePerSearchIntent=5, candidateLimit=40``
 * Sample 输出：``[]``
 */
export function merge_sector_candidate(
  resultList: SearchIntentNews[],
  now: Date,
  candidatePerSearchIntent: number,
  candidateLimit: number,
): SectorCandidate[] {
  const candidateByUrl = new Map<string, SectorCandidate>();
  for (const result of resultList) {
    const candidateList = filter_recent_news(result.news, now).slice(0, candidatePerSearchIntent);
    for (const news of candidateList) {
      const existing = candidateByUrl.get(news.url);
      if (existing) {
        const associated = existing.searchIntent.some((item) => (
          item.query === result.searchIntent.query && item.where === result.searchIntent.where
        ));
        if (!associated) {
          existing.searchIntent.push(result.searchIntent);
        }
      } else if (candidateByUrl.size < candidateLimit) {
        candidateByUrl.set(news.url, { news, searchIntent: [result.searchIntent] });
      }
    }
  }
  return [...candidateByUrl.values()];
}

/**
 * 将评分候选按固定批次大小分组
 *
 * :param items: 待分组的候选列表。
 * :param size: 每批最大数量，调用方使用配置中的 scoreBatchSize。
 * :return: 保持原顺序的二维列表，空候选返回空列表。
 *
 * Sample 输入：``items=[1, 2, 3], size=2``
 * Sample 输出：``[[1, 2], [3]]``
 */
export function chunk<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < items.length; index += size) {
    result.push(items.slice(index, index + size));
  }
  return result;
}

/**
 * 并行完成全部标题评分批次并合并新闻键对应的分数
 *
 * 空候选形成空批次列表，因此不会调用模型。单批失败仍由 scoreNewsBatch 的现有空结果规则处理。
 *
 * :param llm: 执行结构化标题评分的模型客户端。
 * :param items: 只含标题和评分上下文的候选列表。
 * :param batchSize: 每批最大新闻数量。
 * :return: 新闻键到分数和理由的映射。
 *
 * Sample 输入：``items=[], batchSize=10``
 * Sample 输出：``new Map()``
 */
export async function score_news_in_batch(
  llm: LlmClient,
  items: ScoreItem[],
  batchSize: number,
): Promise<Map<string, { score: number; reason: string }>> {
  const batchList = chunk(items, batchSize);
  const scoreMapList = await Promise.all(batchList.map((batch) => llm.scoreNewsBatch(batch)));
  const scoreByKey = new Map<string, { score: number; reason: string }>();
  for (const scoreMap of scoreMapList) {
    for (const [key, value] of scoreMap) {
      scoreByKey.set(key, value);
    }
  }
  return scoreByKey;
}

interface RankedNews {
  key: string;
  news: News;
  score: number;
}

/**
 * 按分数降序、发布时间降序、新闻键升序比较两条已评分新闻
 *
 * :param left: 左侧已评分新闻。
 * :param right: 右侧已评分新闻。
 * :return: 排序比较值，负数表示 left 排在前面。
 *
 * Sample 输入：``left={ key: 'url:a', score: 90 }, right={ key: 'url:b', score: 80 }``
 * Sample 输出：``-10``
 */
function compareRankedNews(left: RankedNews, right: RankedNews): number {
  return right.score - left.score
    || comparePublishedAtDesc(left.news, right.news)
    || (left.key === right.key ? 0 : left.key < right.key ? -1 : 1);
}

/**
 * 构造单条板块候选的标题评分输入
 *
 * :param sectorName: 候选所属板块名称。
 * :param candidate: 新闻及其实际关联的搜索意图。
 * :return: 仅含新闻键、标题和精确评分上下文的 ScoreItem。
 *
 * Sample 输入：``sectorName='A股半导体', candidate={ news: { title: '产能变化', url: 'https://example.test/a' }, searchIntent: [] }``
 * Sample 输出：``{ id: 'url:https://example.test/a', title: '产能变化', sectors: [{ name: 'A股半导体', searchIntent: [] }] }``
 */
export function sector_score_item(sectorName: SectorName, candidate: SectorCandidate): ScoreItem {
  return {
    id: newsKey(candidate.news),
    title: candidate.news.title,
    sectors: [{ name: sectorName, searchIntent: candidate.searchIntent }],
  };
}

/**
 * 按板块评分结果保留指定数量的新闻
 *
 * 排序依次使用分数降序、发布时间降序和新闻键升序，缺少评分的候选不进入结果。
 *
 * :param candidate: 板块候选及其搜索意图关联。
 * :param scoreByKey: 各新闻键对应的评分。
 * :param limit: 最多保留的新闻数量。
 * :return: 排序后的新闻列表，不包含评分字段。
 *
 * Sample 输入：``candidate=[], scoreByKey=new Map(), limit=3``
 * Sample 输出：``[]``
 */
export function rank_sector_news(
  candidate: SectorCandidate[],
  scoreByKey: Map<string, { score: number; reason: string }>,
  limit: number,
): News[] {
  const ranked = candidate.flatMap((item) => {
    const key = newsKey(item.news);
    const score = scoreByKey.get(key);
    if (!score) {
      return [];
    }
    return [{ key, news: item.news, score: score.score }];
  });
  ranked.sort(compareRankedNews);
  return ranked.slice(0, limit).map((item) => item.news);
}

// 同一新闻被多个板块选中时合并所属板块，保证全局只打一次分。
interface GlobalNews {
  news: News;
  sectors: Map<SectorName, SearchIntent[]>;
}

/**
 * 合并全部板块的入选新闻并按新闻键去重
 *
 * 每条新闻按板块记录实际检索到它的搜索意图，同一链接保留发布时间较新的版本。
 *
 * :param draftList: 各板块的候选与入选结果。
 * :return: 新闻键到新闻本体及板块搜索意图映射的全局映射。
 * :raises Error: 入选新闻在板块候选中缺少搜索意图关联时抛出。
 *
 * Sample 输入：``draftList=[]``
 * Sample 输出：``new Map()``
 */
export function mergeGlobalNews(draftList: SectorDraft[]): Map<string, GlobalNews> {
  const globalMap = new Map<string, GlobalNews>();
  for (const draft of draftList) {
    const candidateByKey = new Map(draft.candidate.map((item) => [newsKey(item.news), item]));
    for (const news of draft.selected) {
      const key = newsKey(news);
      const candidate = candidateByKey.get(key);
      if (!candidate) {
        throw new Error(`${draft.sector.name} 选中新闻缺少搜索意图关联: ${key}`);
      }
      let entry = globalMap.get(key);
      if (!entry) {
        entry = { news, sectors: new Map() };
        globalMap.set(key, entry);
      } else if (comparePublishedAtDesc(news, entry.news) < 0) {
        entry.news = news;
      }
      entry.sectors.set(draft.sector.name, candidate.searchIntent);
    }
  }
  return globalMap;
}

/**
 * 按全局评分结果保留指定数量的已评分新闻
 *
 * 排序依次使用分数降序、发布时间降序和新闻键升序，缺少评分的新闻不进入结果。
 *
 * :param globalMap: 合并去重后的全局新闻映射。
 * :param scoreByKey: 各新闻键对应的评分。
 * :param limit: 最多保留的新闻数量，调用方使用配置中的 topNewsTotal。
 * :return: 按排序保留的新闻键到 ScoredNews 的映射。
 *
 * Sample 输入：``globalMap=new Map(), scoreByKey=new Map(), limit=30``
 * Sample 输出：``new Map()``
 */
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
  }).sort(compareRankedNews);
  const topNewsByKey = new Map<string, ScoredNews>();
  for (const item of ranked.slice(0, limit)) {
    topNewsByKey.set(item.key, { ...item.news, score: item.score, reason: item.reason });
  }
  return topNewsByKey;
}

export interface SectorDraft {
  sector: Sector;
  searchIntent: SearchIntent[];
  fact: Fact[];
  insight: Insight[];
  candidate: SectorCandidate[];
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
    web: filter_recent_news(result.flatMap((item) => item.web), end),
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
  const system_context = systemContextOf(calendar, end);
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
  const draftList = await Promise.all(sectorList.map((sector) => limit(async () => {
    return collectSector(config, ftshare, doubao, llm, sector, end, date, system_context);
  })));

  const globalMap = mergeGlobalNews(draftList);

  const scoreItemList: ScoreItem[] = [...globalMap.entries()].map(([key, entry]) => ({
    id: key,
    title: entry.news.title,
    sectors: [...entry.sectors.entries()].map(([name, searchIntent]) => ({
      name,
      searchIntent,
    })),
  }));
  const scoreByKey = await score_news_in_batch(llm, scoreItemList, config.pipeline.scoreBatchSize);

  const topNewsByKey = rankGlobalNews(globalMap, scoreByKey, config.pipeline.topNewsTotal);

  const briefEntries = await Promise.all(draftList.map((draft) => limit(async () => {
    const topNews = topNewsForDraft(draft, topNewsByKey);
    const queryList = await stepOf(draft.sector.name, "规划补充查询", llm.planNewsQueries(draft.sector, topNews, draft.fact, draft.insight));
    const supplement = await stepOf(draft.sector.name, "补充新闻语料", collectNewsSupplement(config, ftshare, doubao, draft.sector, queryList, end));
    const fact = mergeKnowledge(draft.fact, supplement.fact);
    const insight = mergeKnowledge(draft.insight, supplement.insight);
    const evidence = await stepOf(draft.sector.name, "生成语料摘要", llm.summarizeNewsEvidence(draft.sector, topNews, fact, insight, supplement.web));
    const sectorMarket = analysis.sectorMarket.get(draft.sector.name) ?? { changePct: null, industryStrengthRank: null };
    const sectorAnalysis = await stepOf(draft.sector.name, "影响分析", llm.analyzeSector(draft.sector, draft.searchIntent, topNews, insight, evidence, system_context, sectorMarket));
    const brief: SectorBrief = {
      sector: draft.sector,
      searchIntent: draft.searchIntent,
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
  end: Date,
  date: string,
  system_context: string,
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
  const recentWeb = filter_recent_news(web, end);
  const searchIntent = await stepOf(sector.name, "生成搜索意图", llm.generateSearchIntent(
    sector,
    fact,
    insight,
    recentWeb,
    config.pipeline.searchIntentPerSector,
    system_context,
  ));
  const start = newsWindowStart(end);
  const searched = await stepOf(sector.name, "检索新闻", Promise.all(searchIntent.map(async (item) => ({
    searchIntent: item,
    news: await ftshare.searchNews(
      item.query,
      config.pipeline.newsPerSearchIntent,
      start.toISOString(),
      end.toISOString(),
    ),
  }))));
  const candidate = merge_sector_candidate(
    searched,
    end,
    config.pipeline.candidatePerSearchIntent,
    config.pipeline.searchIntentPerSector * config.pipeline.candidatePerSearchIntent,
  );
  const scoreItemList = candidate.map((item) => sector_score_item(sector.name, item));
  const scoreByKey = await stepOf(
    sector.name,
    "板块新闻打分",
    score_news_in_batch(llm, scoreItemList, config.pipeline.scoreBatchSize),
  );
  const selected = rank_sector_news(candidate, scoreByKey, config.pipeline.sectorNewsLimit);
  return { sector, searchIntent, fact, insight, candidate, selected };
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
