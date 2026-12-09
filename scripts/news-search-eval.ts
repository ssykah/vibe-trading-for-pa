import { mkdirSync, writeFileSync } from "node:fs";
import { loadConfig, type AppConfig } from "../src/server/config.js";
import { calendarOf, systemContextOf } from "../src/server/analysis.js";
import { DoubaoClient } from "../src/server/source/doubao.js";
import { beijing_date_of, FtshareClient } from "../src/server/source/ftshare.js";
import { LlmClient, type ScoreItem } from "../src/server/llm.js";
import {
  filter_recent_news,
  merge_sector_candidate,
  mergeGlobalNews,
  newsKey,
  newsWindowStart,
  rank_sector_news,
  rankGlobalNews,
  score_news_in_batch,
  sector_score_item,
  type SearchIntentNews,
  type SectorDraft,
} from "../src/server/pipeline.js";
import type { Sector, TradeDate } from "../src/shared/model.js";

const SECTOR_NAME_LIST = ["A股半导体", "A股电力设备", "A股医药生物"];
const REPORT_DIR = "temp/news-search-eval";
const SEARCH_NEWS_FAILURE_PREFIX = "FTShare /api/v3/market/data/semantic-search-news 失败，按空数据处理";
const SCORE_FAILURE_PREFIX = "大模型 新闻打分 最终失败，按默认空结果处理";

// searchNews 与 scoreNewsBatch 内部把最终失败降级为空结果并打印固定格式的告警。
// 这里在告警出口计数，用于区分请求失败与真实空结果，告警仍原样输出。
const FAILURE_COUNT = { searchNews: 0, score: 0 };
const ORIGINAL_WARN = console.warn;
console.warn = (...args: unknown[]) => {
  const first = args[0];
  if (typeof first === "string") {
    if (first.startsWith(SEARCH_NEWS_FAILURE_PREFIX)) {
      FAILURE_COUNT.searchNews += 1;
    }
    if (first.startsWith(SCORE_FAILURE_PREFIX)) {
      FAILURE_COUNT.score += 1;
    }
  }
  ORIGINAL_WARN(...args);
};

interface IntentStat {
  query: string;
  where: string;
  rawCount: number;
  filteredCount: number;
  keptCount: number;
  failureCount: number;
  targetMet: boolean;
}

interface TopNewsStat {
  title: string;
  score: number;
  url: string;
  publishedAt: string;
}

interface SectorReport {
  name: string;
  factCount: number;
  insightCount: number;
  recentWebCount: number;
  intent: IntentStat[];
  candidateCount: number;
  scoreFailureCount: number;
  top: TopNewsStat[];
}

interface SectorEval {
  draft: SectorDraft;
  report: SectorReport;
}

/**
 * 把时刻格式化为北京时间钟点文本
 *
 * :param now: 待格式化的时刻。
 * :return: Asia/Shanghai 时区的 ``YYYY-MM-DD HH:mm:ss`` 文本。
 *
 * Sample 输入：``now=new Date('2026-12-09T01:02:03Z')``
 * Sample 输出：``'2026-12-09 09:02:03'``
 */
function beijing_clock_of(now: Date): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value_of = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  return `${value_of("year")}-${value_of("month")}-${value_of("day")} ${value_of("hour")}:${value_of("minute")}:${value_of("second")}`;
}

/**
 * 计算相对当前北京时间月份偏移后的月份键
 *
 * :param now: 当前时刻，月份按 Asia/Shanghai 判断。
 * :param offset: 月份偏移量，可以为负数。
 * :return: 六位月份键，例如 202612。
 *
 * Sample 输入：``now=new Date('2026-12-09T01:00:00Z'), offset=-1``
 * Sample 输出：``'202611'``
 */
function month_key_of(now: Date, offset: number): string {
  const date = beijing_date_of(now);
  const value = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1 + offset, 1));
  return `${value.getUTCFullYear()}${String(value.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * 读取前后共三个月的真实交易日历
 *
 * :param ftshare: FTShare 客户端。
 * :param end: 本次验证的基准时刻。
 * :return: 已排序的交易日列表，供 systemContextOf 生成时间文本。
 */
async function collect_calendar(ftshare: FtshareClient, end: Date): Promise<TradeDate[]> {
  const rows = await Promise.all([
    ftshare.getTradeCalendar(month_key_of(end, -1)),
    ftshare.getTradeCalendar(month_key_of(end, 0)),
    ftshare.getTradeCalendar(month_key_of(end, 1)),
  ]);
  return calendarOf(rows.flat());
}

/**
 * 对一个板块执行真实语料收集、搜索意图生成、逐意图检索与板块内标题打分
 *
 * 逐条意图串行调用 searchNews，配合告警计数区分每条意图的请求失败与真实空结果。
 * 筛选、合并与打分全部复用 pipeline 的现有方法，窗口基准固定为 end。
 *
 * :param config: 应用配置。
 * :param ftshare: FTShare 客户端。
 * :param doubao: 豆包搜索客户端。
 * :param llm: 方舟模型客户端。
 * :param sector: 真实板块列表中的板块对象。
 * :param end: 本次验证的基准时刻。
 * :param system_context: 真实交易日历生成的时间上下文文本。
 * :return: 板块草稿（供全局合并）与逐意图数量报告。
 * :raises Error: 搜索意图数量不为 8、语料请求失败或模型最终失败时抛出。
 */
async function evaluate_sector(
  config: AppConfig,
  ftshare: FtshareClient,
  doubao: DoubaoClient,
  llm: LlmClient,
  sector: Sector,
  end: Date,
  system_context: string,
): Promise<SectorEval> {
  const date = beijing_date_of(end).replaceAll("-", "");
  const influenceFilter = { minInfluence: config.pipeline.minInfluenceExclusive + 1 };
  // 最近 fact、insight 与高影响力 fact、insight 及豆包语料并行收集。
  const [recentFact, topFact, recentInsight, topInsight, web] = await Promise.all([
    ftshare.searchFact(sector.name, config.pipeline.factLimit, { date }),
    ftshare.searchFact(sector.name, config.pipeline.influenceLimit, influenceFilter),
    ftshare.searchInsight(sector.name, config.pipeline.insightLimit, { date }),
    ftshare.searchInsight(sector.name, config.pipeline.influenceLimit, influenceFilter),
    doubao.searchWeb(`${sector.name} 最新`, config.doubao.count, config.doubao.timeRange),
  ]);
  const fact = [...recentFact, ...topFact];
  const insight = [...recentInsight, ...topInsight];
  const recentWeb = filter_recent_news(web, end);
  console.log(`[${sector.name}] 语料 fact=${fact.length} insight=${insight.length} 豆包筛选后=${recentWeb.length}`);
  const searchIntent = await llm.generateSearchIntent(
    sector,
    fact,
    insight,
    recentWeb,
    config.pipeline.searchIntentPerSector,
    system_context,
  );

  // 逐条意图请求 50 条新闻，记录原始数量、筛选后数量、保留数量与请求失败数量。
  const start = newsWindowStart(end);
  const searched: SearchIntentNews[] = [];
  const intentStatList: IntentStat[] = [];
  for (const [index, item] of searchIntent.entries()) {
    const failureBefore = FAILURE_COUNT.searchNews;
    const news = await ftshare.searchNews(
      item.query,
      config.pipeline.newsPerSearchIntent,
      start.toISOString(),
      end.toISOString(),
    );
    const failureCount = FAILURE_COUNT.searchNews - failureBefore;
    const filteredCount = filter_recent_news(news, end).length;
    const keptCount = Math.min(filteredCount, config.pipeline.candidatePerSearchIntent);
    const targetMet = keptCount >= config.pipeline.candidatePerSearchIntent;
    intentStatList.push({
      query: item.query,
      where: item.where,
      rawCount: news.length,
      filteredCount,
      keptCount,
      failureCount,
      targetMet,
    });
    searched.push({ searchIntent: item, news });
    const emptyLabel = news.length === 0 ? (failureCount > 0 ? "（请求失败）" : "（真实空结果）") : "";
    const targetLabel = targetMet ? "" : " 未达测试目标";
    console.log(
      `[${sector.name}] 意图${index + 1} 原始=${news.length}${emptyLabel} 筛选后=${filteredCount} 保留=${keptCount} 失败=${failureCount}${targetLabel} query=${item.query}`,
    );
  }

  // 合并候选并执行板块内标题打分，每批数量与并行行为由 score_news_in_batch 保证。
  const candidate = merge_sector_candidate(
    searched,
    end,
    config.pipeline.candidatePerSearchIntent,
    config.pipeline.searchIntentPerSector * config.pipeline.candidatePerSearchIntent,
  );
  const scoreItemList = candidate.map((item) => sector_score_item(sector.name, item));
  const scoreFailureBefore = FAILURE_COUNT.score;
  const scoreByKey = await score_news_in_batch(llm, scoreItemList, config.pipeline.scoreBatchSize);
  const scoreFailureCount = FAILURE_COUNT.score - scoreFailureBefore;
  const selected = rank_sector_news(candidate, scoreByKey, config.pipeline.sectorNewsLimit);
  const top: TopNewsStat[] = selected.map((news) => ({
    title: news.title,
    score: scoreByKey.get(newsKey(news))!.score,
    url: news.url,
    publishedAt: news.publishedAt,
  }));
  console.log(`[${sector.name}] 候选=${candidate.length} 打分批次失败=${scoreFailureCount} 入选=${selected.length}`);
  for (const [index, item] of top.entries()) {
    console.log(`[${sector.name}] 前${index + 1} 分数=${item.score} 标题=${item.title}`);
  }
  return {
    draft: { sector, searchIntent, fact, insight, candidate, selected },
    report: {
      name: sector.name,
      factCount: fact.length,
      insightCount: insight.length,
      recentWebCount: recentWeb.length,
      intent: intentStatList,
      candidateCount: candidate.length,
      scoreFailureCount,
      top,
    },
  };
}

/**
 * 执行三个板块的真实搜索验证并写出数量报告
 *
 * 板块串行执行，保证告警计数能归属到具体意图与打分阶段。
 * 全局阶段复用 mergeGlobalNews、score_news_in_batch 与 rankGlobalNews。
 * 报告写入 temp/news-search-eval/，该目录被 Git 忽略。
 *
 * :return: None。
 * :raises Error: 板块不在真实板块列表、上游请求失败或模型输出数量不符时抛出。
 */
async function main(): Promise<void> {
  const config = loadConfig();
  const ftshare = new FtshareClient(config);
  const doubao = new DoubaoClient(config);
  const llm = new LlmClient(config);
  const end = new Date();
  const start = newsWindowStart(end);
  const windowHour = (end.getTime() - start.getTime()) / 3600000;
  console.log(`当前北京时间 ${beijing_clock_of(end)}，时间窗口 ${windowHour} 小时（${start.toISOString()} 至 ${end.toISOString()}）`);

  const [calendar, sectorList] = await Promise.all([
    collect_calendar(ftshare, end),
    ftshare.listSector(config.pipeline.market),
  ]);
  const system_context = systemContextOf(calendar, end);
  console.log(`时间上下文：${system_context}`);
  const sectorByName = new Map(sectorList.map((item) => [item.name as string, item]));
  const sectorReportList: SectorReport[] = [];
  const draftList: SectorDraft[] = [];
  for (const name of SECTOR_NAME_LIST) {
    const sector = sectorByName.get(name);
    if (!sector) {
      throw new Error(`板块不在真实板块列表中: ${name}`);
    }
    const result = await evaluate_sector(config, ftshare, doubao, llm, sector, end, system_context);
    sectorReportList.push(result.report);
    draftList.push(result.draft);
  }

  // 全局合并、标题打分与排序。
  const globalMap = mergeGlobalNews(draftList);
  const scoreItemList: ScoreItem[] = [...globalMap.entries()].map(([key, entry]) => ({
    id: key,
    title: entry.news.title,
    sectors: [...entry.sectors.entries()].map(([name, searchIntent]) => ({ name, searchIntent })),
  }));
  const globalScoreFailureBefore = FAILURE_COUNT.score;
  const globalScoreByKey = await score_news_in_batch(llm, scoreItemList, config.pipeline.scoreBatchSize);
  const globalScoreFailureCount = FAILURE_COUNT.score - globalScoreFailureBefore;
  const topNewsByKey = rankGlobalNews(globalMap, globalScoreByKey, config.pipeline.topNewsTotal);
  console.log(`全局候选=${globalMap.size} 打分批次失败=${globalScoreFailureCount} 全局结果=${topNewsByKey.size}`);
  const globalItems = [...topNewsByKey.values()].map((item) => ({
    title: item.title,
    score: item.score,
    url: item.url,
    publishedAt: item.publishedAt,
  }));
  for (const [index, item] of globalItems.entries()) {
    console.log(`全局第${index + 1} 分数=${item.score} 标题=${item.title}`);
  }

  const intentStatList = sectorReportList.flatMap((item) => item.intent);
  const targetMetCount = intentStatList.filter((item) => item.targetMet).length;
  const summary = {
    intentTotal: intentStatList.length,
    targetMetCount,
    targetUnmetCount: intentStatList.length - targetMetCount,
    searchNewsFailureTotal: FAILURE_COUNT.searchNews,
    scoreFailureTotal: FAILURE_COUNT.score,
  };
  console.log(`意图总数=${summary.intentTotal} 达到5条目标=${summary.targetMetCount} 未达测试目标=${summary.targetUnmetCount} 检索请求失败=${summary.searchNewsFailureTotal} 打分批次失败=${summary.scoreFailureTotal}`);

  const report = {
    beijingTime: beijing_clock_of(end),
    evaluatedAt: end.toISOString(),
    windowHour,
    windowStart: start.toISOString(),
    windowEnd: end.toISOString(),
    systemContext: system_context,
    sector: sectorReportList,
    global: {
      candidateCount: globalMap.size,
      scoreFailureCount: globalScoreFailureCount,
      count: topNewsByKey.size,
      items: globalItems,
    },
    summary,
  };
  mkdirSync(REPORT_DIR, { recursive: true });
  const stamp = beijing_clock_of(end).replaceAll(/[-: ]/g, "");
  const reportPath = `${REPORT_DIR}/${stamp}.json`;
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`报告已写入 ${reportPath}`);
}

if (process.argv[1]?.endsWith("news-search-eval.ts")) {
  void main();
}