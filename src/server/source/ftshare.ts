import { z } from "zod";
import type { AppConfig } from "../config.js";
import {
  asSectorName,
  asStockCode,
  asSwCode,
  type Candle,
  type Fact,
  type Insight,
  type News,
  type Sector,
  type Stock,
  type SwIndustry,
} from "../../shared/model.js";

const envelopeSchema = z.object({
  code: z.number(),
  message: z.string().optional(),
  msg: z.string().optional(),
  data: z.unknown(),
});

// 上游网关的瞬时错误状态，重试后多数可以成功。
const RETRY_STATUS = new Set([429, 502, 503, 504]);
const RETRY_MAX_ATTEMPT = 3;
const RETRY_BASE_DELAY_MS = 1000;
const BEIJING_DATE_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const INDEX_MARKET_ALIAS: Record<string, string> = {
  SH: "SH",
  XSHG: "SH",
  SZ: "SZ",
  XSHE: "SZ",
  BJ: "BJ",
  BJSE: "BJ",
  CSI: "CSI",
};

/**
 * 把时刻转换为北京时间日期
 *
 * :param now: 待转换的时刻。
 * :return: 按 Asia/Shanghai 计算的 YYYY-MM-DD 日期。
 *
 * Sample 输入：``now=new Date('2026-12-07T16:00:00Z')``
 * Sample 输出：``'2026-12-08'``
 */
export function beijing_date_of(now: Date): string {
  const parts = BEIJING_DATE_FORMAT.formatToParts(now);
  const value_of = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  return `${value_of("year")}-${value_of("month")}-${value_of("day")}`;
}

const sectorRowSchema = z.object({
  sector_name: z.string().optional(),
  name: z.string().optional(),
  description: z.string().optional(),
  sector_type: z.string().optional(),
  market: z.string().optional(),
  alias: z.array(z.string()).optional(),
}).passthrough();

const factRowSchema = z.object({
  fact_id: z.union([z.string(), z.number()]).optional(),
  id: z.union([z.string(), z.number()]).optional(),
  title: z.string(),
  content: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  published_at: z.string().nullable().optional(),
  publish_time: z.string().nullable().optional(),
  source_time: z.string().nullable().optional(),
  published_date: z.string().nullable().optional(),
  influence_score: z.number().nullable().optional(),
}).passthrough();

const insightEntitySchema = z.object({
  name: z.string(),
}).passthrough();

const insightRowSchema = z.object({
  insight_id: z.union([z.string(), z.number()]).optional(),
  id: z.union([z.string(), z.number()]).optional(),
  title: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  content: z.string().nullable().optional(),
  entity: z.array(insightEntitySchema).optional(),
  entities: z.array(insightEntitySchema).optional(),
  published_at: z.string().nullable().optional(),
  publish_time: z.string().nullable().optional(),
  created_at: z.string().nullable().optional(),
  created_date: z.string().optional(),
  influence_score: z.number().nullable().optional(),
}).passthrough();

const newsRowSchema = z.object({
  id: z.union([z.string(), z.number()]).optional(),
  news_id: z.union([z.string(), z.number()]).optional(),
  title: z.string().nullable(),
  source: z.string().nullable().optional(),
  site: z.string().nullable().optional(),
  url: z.string().nullable().optional(),
  article_url: z.string().nullable().optional(),
  source_site: z.string().nullable().optional(),
  media_name: z.string().nullable().optional(),
  summary: z.string().nullable().optional(),
  content: z.string().nullable().optional(),
  publish_time: z.string().nullable().optional(),
  published_at: z.string().nullable().optional(),
}).passthrough();

const swRowSchema = z.object({
  industryCode: z.string().optional(),
  industry_code: z.string().optional(),
  industryName: z.string().optional(),
  industry_name: z.string().optional(),
  level: z.union([z.number(), z.string()]).optional(),
}).passthrough();

const constituentRowSchema = z.object({
  stockCode: z.string().optional(),
  stock_code: z.string().optional(),
  stockName: z.string().optional(),
  stock_name: z.string().optional(),
  swLevel1Code: z.string().nullable().optional(),
  swLevel2Code: z.string().nullable().optional(),
  swLevel3Code: z.string().nullable().optional(),
  sw_level1_code: z.string().nullable().optional(),
  sw_level2_code: z.string().nullable().optional(),
  sw_level3_code: z.string().nullable().optional(),
}).passthrough();

const stockRowSchema = z.object({
  symbol: z.string().optional(),
  stock_code: z.string().optional(),
  code: z.string().optional(),
  name: z.string().optional(),
  stock_name: z.string().optional(),
}).passthrough();

const candleRowSchema = z.object({
  ts_millis: z.number().optional(),
  timestamp: z.number().optional(),
  time: z.union([z.string(), z.number()]).optional(),
  open: z.coerce.number(),
  high: z.coerce.number(),
  low: z.coerce.number(),
  close: z.coerce.number(),
  change_pct: z.union([z.number(), z.string()]).nullable().optional(),
  pct_chg: z.union([z.number(), z.string()]).nullable().optional(),
  amount: z.union([z.number(), z.string()]).nullable().optional(),
  turnover: z.union([z.number(), z.string()]).nullable().optional(),
  turnover_rate: z.union([z.number(), z.string()]).nullable().optional(),
}).passthrough();

const tradingCalendarSchema = z.object({
  trade_dates: z.array(z.union([z.string(), z.number()])),
}).passthrough();

export class FtshareError extends Error {
  readonly status: number;
  readonly httpStatus: number | null;

  constructor(path: string, status: number, detail: string, httpStatus: number | null = null) {
    super(`FTShare ${path} 失败，状态码 ${status}，${detail}`);
    this.name = "FtshareError";
    this.status = status;
    this.httpStatus = httpStatus;
  }
}

/**
 * 读取失败响应里的真实原因
 *
 * 上游把「行情数据源或计算暂不可用」等说明放在响应体的 message 字段，HTTP 状态都是 400。
 * 只读 statusText 会丢掉这个原因，调用方无法区分数据缺失与参数错误。
 *
 * :param response: 非成功状态的 HTTP 响应。
 * :return: 响应体里的 message 或 msg；无法解析时返回状态文本。
 */
async function errorDetail(response: Response): Promise<string> {
  const text = await response.text();
  try {
    const payload = JSON.parse(text) as { message?: unknown; msg?: unknown };
    const detail = payload.message ?? payload.msg;
    if (typeof detail === "string" && detail !== "") {
      return detail;
    }
  } catch {
    // 响应体不是 JSON 时按状态文本返回。
  }
  return response.statusText;
}

/**
 * 判断因子接口的失败是否属于当日数据尚未生成
 *
 * 上游用 HTTP 400 同时表达参数错误与数据缺失，只能按消息文本区分。
 *
 * :param cause: 捕获到的异常。
 * :return: 消息表明数据缺失时为 true。
 */
function isFactorUnavailable(cause: unknown): boolean {
  return cause instanceof FtshareError
    && cause.httpStatus === 400
    && (cause.message.includes("行情数据源或计算暂不可用") || cause.message.includes("目标日期无有效行情"));
}

// AbortSignal.timeout 抛出的超时异常，Node 与其他运行时分别使用 TimeoutError 和 AbortError。
function isTimeout(cause: unknown): boolean {
  return cause instanceof Error && (cause.name === "TimeoutError" || cause.name === "AbortError");
}

function idOf(row: Record<string, unknown>, fallback: string): string {
  const preferred = ["fact_id", "insight_id", "sector_fact_id", "sector_insight_id", "knowledge_id", "id"];
  for (const key of preferred) {
    const text = textOf(row[key]);
    if (text !== "") {
      return text;
    }
  }
  for (const [key, value] of Object.entries(row)) {
    if (/id$/i.test(key)) {
      const text = textOf(value);
      if (text !== "") {
        return text;
      }
    }
  }
  return fallback;
}

function textOf(value: unknown): string {
  if (typeof value === "string") {
    return value;
  }
  if (typeof value === "number") {
    return String(value);
  }
  return "";
}

/**
 * 给六位股票代码补市场后缀，K 线接口要求代码带明确市场。
 *
 * 沪市 6/5/9 开头，深市 0/1/2/3 开头，北交所 4/8 开头以及 920 开头。
 *
 * :param code: 六位股票代码，或已经带后缀的代码。
 * :return: 带市场后缀的股票代码。
 * :raises Error: 代码为空或首字符无法对应市场时抛出。
 */
function withMarketSuffix(code: string): string {
  if (code === "") {
    throw new Error("K 线请求缺少股票代码");
  }
  if (code.includes(".")) {
    return code;
  }
  if (code.startsWith("92")) {
    return `${code}.BJ`;
  }
  const head = code.charAt(0);
  if (head === "6" || head === "5" || head === "9") {
    return `${code}.SH`;
  }
  if (head === "4" || head === "8") {
    return `${code}.BJ`;
  }
  if (head === "0" || head === "1" || head === "2" || head === "3") {
    return `${code}.SZ`;
  }
  throw new Error(`无法从股票代码推断市场: ${code}`);
}

/**
 * 把指数代码的不同市场后缀转换成同一匹配键
 *
 * :param symbol: 带市场后缀的指数代码。
 * :return: 由六位代码和统一市场后缀组成的匹配键。
 */
function indexSymbolKey(symbol: string): string {
  const [code = "", suffix = ""] = symbol.split(".");
  return `${code}.${INDEX_MARKET_ALIAS[suffix] ?? suffix}`;
}

/**
 * 把接口返回的数字或数字字符串转成数字。
 *
 * :param value: 数字、数字字符串、null 或 undefined。
 * :return: 数字；空值和无法解析的内容返回 null。
 */
function numberOf(value: unknown): number | null {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    return Number(value);
  }
  return null;
}

function rowsOf(data: unknown): unknown[] {
  if (Array.isArray(data)) {
    return data;
  }
  if (data && typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["records", "items", "list", "sectors", "results"]) {
      const value = record[key];
      if (Array.isArray(value)) {
        return value;
      }
    }
  }
  throw new Error("FTShare data 中没有记录数组");
}

function pageDone(data: unknown, page: number, pageSize: number, count: number): boolean {
  if (!data || typeof data !== "object") {
    return count < pageSize;
  }
  const record = data as Record<string, unknown>;
  const pages = record.pages ?? record.total_pages;
  if (typeof pages === "number") {
    return page >= pages;
  }
  const total = record.total;
  if (typeof total === "number") {
    return page * pageSize >= total;
  }
  return count < pageSize;
}

export class FtshareClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly minIntervalMs: number;
  private nextSlotAt = 0;
  private gate: Promise<void> = Promise.resolve();

  constructor(config: AppConfig) {
    this.baseUrl = config.ftshare.baseUrl.replace(/\/$/, "");
    this.timeoutMs = config.ftshare.timeoutMs;
    this.minIntervalMs = config.ftshare.minIntervalMs;
  }

  // 并发请求排队，保证相邻两次请求的发起时间至少间隔 minIntervalMs。
  private throttle(): Promise<void> {
    const slot = this.gate.then(async () => {
      const delay = this.nextSlotAt - Date.now();
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      this.nextSlotAt = Date.now() + this.minIntervalMs;
    });
    this.gate = slot;
    return slot;
  }

  private apiKey(): string {
    const value = process.env.FTSHARE_API_KEY;
    if (value === undefined || value === "") {
      throw new Error("缺少环境变量: FTSHARE_API_KEY");
    }
    return value;
  }

  /**
   * 请求一个 FTShare 接口
   *
   * :param path: 接口路径。
   * :param query: 查询参数。
   * :param options: 请求失败时的处理方式。emptyOnFailure 为 true 时最终失败返回空数组，板块内的语料请求使用这个模式，避免单个板块拖垮整次刷新；notFoundAsEmpty 为 true 时 HTTP 404 直接返回空数组，不抛出异常；badRequestAsEmpty 为 true 时 HTTP 400 直接返回空数组，用于非当前交易日或北交所代码等合法空状态。
   * :return: 接口的 data 字段；启用 emptyOnFailure 且 data 为 null 或请求最终失败时返回空数组；启用 notFoundAsEmpty 且 HTTP 状态为 404 时返回空数组；启用 badRequestAsEmpty 且 HTTP 状态为 400 时返回空数组。
   * :raises FtshareError: 未启用 emptyOnFailure 时，上游返回错误码或非重试状态码。
   * :raises Error: 缺少 FTSHARE_API_KEY；或未启用 emptyOnFailure 时，发生网络错误、超时或响应结构错误。
   */
  private async get(
    path: string,
    query: Record<string, string | number>,
    options: { emptyOnFailure?: boolean; notFoundAsEmpty?: boolean; badRequestAsEmpty?: boolean } = {},
  ): Promise<unknown> {
    const apiKey = this.apiKey();
    const url = new URL(this.baseUrl + path);
    for (const [key, value] of Object.entries(query)) {
      url.searchParams.set(key, String(value));
    }
    try {
      // 网关偶发 429 与 5xx，按 1 秒、2 秒退避重试；最终失败由外层按调用场景处理。
      for (let attempt = 1; ; attempt += 1) {
        await this.throttle();
        try {
          const response = await fetch(url, {
            headers: { FTSHARE_API_KEY: apiKey },
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          if (response.ok) {
            const payload = envelopeSchema.parse(await response.json());
            if (payload.code !== 200) {
              const detail = payload.message ?? payload.msg ?? "code 不为 200";
              throw new FtshareError(path, payload.code, detail);
            }
            return options.emptyOnFailure === true && payload.data === null ? [] : payload.data;
          }
          if (options.notFoundAsEmpty === true && response.status === 404) {
            return [];
          }
          if (options.badRequestAsEmpty === true && response.status === 400) {
            return [];
          }
          if (!RETRY_STATUS.has(response.status) || attempt >= RETRY_MAX_ATTEMPT) {
            throw new FtshareError(path, response.status, await errorDetail(response), response.status);
          }
        } catch (cause) {
          if (cause instanceof FtshareError) {
            throw cause;
          }
          // 只重试网络错误与超时，响应解析错误直接抛出。
          if (!(cause instanceof TypeError || isTimeout(cause))) {
            throw cause;
          }
          if (attempt >= RETRY_MAX_ATTEMPT) {
            throw cause;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, attempt * RETRY_BASE_DELAY_MS));
      }
    } catch (cause) {
      if (options.emptyOnFailure === true) {
        console.warn(`FTShare ${path} 失败，按空数据处理`, cause);
        return [];
      }
      throw cause;
    }
  }

  private async getAll(path: string, query: Record<string, string | number>, pageSize: number): Promise<unknown[]> {
    const collected: unknown[] = [];
    let page = 1;
    for (;;) {
      const data = await this.get(path, { ...query, page, page_size: pageSize });
      const rows = rowsOf(data);
      collected.push(...rows);
      if (pageDone(data, page, pageSize, rows.length) || rows.length === 0) {
        return collected;
      }
      page += 1;
    }
  }

  async listSector(market: string): Promise<Sector[]> {
    const data = await this.get("/api/v3/market/data/sector-knowledge/sectors", { market });
    return rowsOf(data).map((row) => {
      const parsed = sectorRowSchema.parse(row);
      const name = parsed.sector_name ?? parsed.name ?? "";
      if (name === "") {
        throw new Error("板块记录缺少名称");
      }
      return {
        name: asSectorName(name),
        description: parsed.description ?? "",
        sectorType: parsed.sector_type ?? "",
        market: parsed.market ?? market,
        alias: parsed.alias ?? [],
      };
    });
  }

  async searchFact(
    sectorName: string,
    limit: number,
    filter: { date?: string; minInfluence?: number; keyword?: string } = {},
  ): Promise<Fact[]> {
    const query: Record<string, string | number> = {
      sector_name: sectorName,
      sort: filter.minInfluence === undefined ? "latest" : "influence",
      page: 1,
      page_size: limit,
    };
    if (filter.date !== undefined) {
      query.start_date = filter.date;
      query.end_date = filter.date;
    }
    if (filter.minInfluence !== undefined) {
      query.min_influence_score = filter.minInfluence;
    }
    if (filter.keyword !== undefined) {
      query.keyword = filter.keyword;
    }
    const data = await this.get("/api/v3/market/data/sector-knowledge/facts", query, { emptyOnFailure: true });
    return rowsOf(data).slice(0, limit).map((row, index) => {
      const parsed = factRowSchema.parse(row);
      return {
        id: idOf(parsed, `${sectorName}-fact-${index}`),
        sector: asSectorName(sectorName),
        title: parsed.title,
        summary: parsed.summary ?? parsed.content ?? "",
        publishedAt: parsed.published_at ?? parsed.publish_time ?? parsed.source_time ?? parsed.published_date ?? "",
        influence: parsed.influence_score ?? null,
      };
    });
  }

  async searchInsight(
    sectorName: string,
    limit: number,
    filter: { date?: string; minInfluence?: number; keyword?: string } = {},
  ): Promise<Insight[]> {
    const query: Record<string, string | number> = {
      sector_name: sectorName,
      sort: filter.minInfluence === undefined ? "latest" : "influence",
      page: 1,
      page_size: limit,
    };
    if (filter.date !== undefined) {
      query.start_date = filter.date;
      query.end_date = filter.date;
    }
    if (filter.minInfluence !== undefined) {
      query.min_influence_score = filter.minInfluence;
    }
    if (filter.keyword !== undefined) {
      query.keyword = filter.keyword;
    }
    const data = await this.get("/api/v3/market/data/sector-knowledge/insights", query, { emptyOnFailure: true });
    return rowsOf(data).slice(0, limit).map((row, index) => {
      const parsed = insightRowSchema.parse(row);
      return {
        id: idOf(parsed, `${sectorName}-insight-${index}`),
        sector: asSectorName(sectorName),
        title: parsed.title ?? "",
        summary: parsed.summary ?? parsed.content ?? "",
        entity: parsed.entity ?? parsed.entities ?? [],
        publishedAt: parsed.published_at ?? parsed.publish_time ?? parsed.created_at ?? parsed.created_date ?? "",
        influence: parsed.influence_score ?? null,
      };
    });
  }

  async searchNews(query: string, limit: number, startTime: string, endTime: string): Promise<News[]> {
    const data = await this.get("/api/v3/market/data/semantic-search-news", {
      query,
      limit,
      start_time: startTime,
      end_time: endTime,
    }, { emptyOnFailure: true });
    return rowsOf(data).slice(0, limit).map((row, index) => {
      const parsed = newsRowSchema.parse(row);
      const title = parsed.title ?? "";
      return {
        id: textOf(parsed.news_id ?? parsed.id) || `news-${index}-${title}`,
        title,
        source: parsed.source_site ?? parsed.media_name ?? parsed.source ?? parsed.site ?? "",
        url: parsed.article_url ?? parsed.url ?? "",
        summary: parsed.summary ?? parsed.content ?? "",
        publishedAt: parsed.publish_time ?? parsed.published_at ?? "",
        authority: parsed.source ?? parsed.site ?? "",
        origin: "ftshare",
      };
    });
  }

  async listSwIndustry(date: string, level: 1 | 2 | 3): Promise<SwIndustry[]> {
    const rows = await this.getAll(
      "/api/v1/market/data/sw-industry/overview",
      { date, level },
      200,
    );
    return rows.map((row) => {
      const parsed = swRowSchema.parse(row);
      const code = parsed.industryCode ?? parsed.industry_code ?? "";
      const name = parsed.industryName ?? parsed.industry_name ?? "";
      if (code === "" || name === "") {
        throw new Error("申万行业记录缺少代码或名称");
      }
      const rawLevel = Number(parsed.level ?? level);
      if (rawLevel !== 1 && rawLevel !== 2 && rawLevel !== 3) {
        throw new Error(`申万行业层级非法: ${code}`);
      }
      return { code: asSwCode(code), name, level: rawLevel };
    });
  }

  // 申万行业概览按交易日发布，当天收盘前通常为空。从起始日期往前找最近一个有数据的工作日。
  async latestSwLevel1(startDate: string, maxBackDay: number): Promise<{ date: string; rows: SwIndustry[] }> {
    let date = startDate;
    for (let index = 0; index < maxBackDay; index += 1) {
      const rows = await this.listSwIndustry(date, 1);
      if (rows.length > 0) {
        return { date, rows };
      }
      const current = new Date(Date.UTC(
        Number(date.slice(0, 4)),
        Number(date.slice(4, 6)) - 1,
        Number(date.slice(6, 8)),
      ));
      current.setUTCDate(current.getUTCDate() - 1);
      date = current.toISOString().slice(0, 10).replaceAll("-", "");
    }
    throw new Error(`申万行业概览在 ${maxBackDay} 天内没有数据，起始日期 ${startDate}`);
  }

  async listSwConstituent(industryCode: string): Promise<Stock[]> {
    const data = await this.get("/api/v1/market/data/sw-industry/constituent-history", {
      industry_code: industryCode,
    });
    // 同一股票在原始记录中会重复出现，部分记录缺少二三级代码，按代码合并时优先保留非空归属。
    const byCode = new Map<string, Stock>();
    for (const row of rowsOf(data)) {
      const parsed = constituentRowSchema.parse(row);
      const rawCode = parsed.stockCode ?? parsed.stock_code ?? "";
      const name = parsed.stockName ?? parsed.stock_name ?? "";
      if (rawCode === "" || name === "") {
        throw new Error(`申万成份股缺少代码或名称: ${industryCode}`);
      }
      // 成份接口返回六位代码，股票列表与快照使用带市场后缀代码，这里统一为带后缀格式。
      const code = withMarketSuffix(rawCode);
      const level1 = parsed.swLevel1Code ?? parsed.sw_level1_code ?? industryCode;
      const level2 = parsed.swLevel2Code ?? parsed.sw_level2_code ?? null;
      const level3 = parsed.swLevel3Code ?? parsed.sw_level3_code ?? null;
      const existed = byCode.get(code);
      byCode.set(code, {
        code: asStockCode(code),
        name: existed?.name || name,
        swLevel1Code: existed?.swLevel1Code ?? (level1 === "" ? null : asSwCode(level1)),
        swLevel2Code: existed?.swLevel2Code ?? (level2 === null ? null : asSwCode(level2)),
        swLevel3Code: existed?.swLevel3Code ?? (level3 === null ? null : asSwCode(level3)),
      });
    }
    return [...byCode.values()];
  }

  async listStock(): Promise<{ code: string; name: string }[]> {
    const rows = await this.getAll("/api/v1/market/data/stock-list", {}, 200);
    return rows.map((row) => {
      const parsed = stockRowSchema.parse(row);
      const code = parsed.symbol ?? parsed.stock_code ?? parsed.code ?? "";
      const name = parsed.name ?? parsed.stock_name ?? "";
      if (code === "" || name === "") {
        throw new Error("股票列表记录缺少代码或名称");
      }
      return { code, name };
    });
  }

  async listCandle(symbolList: string[], day: number): Promise<Candle[]> {
    if (symbolList.length === 0) {
      return [];
    }
    // 请求用带市场后缀的代码，返回时还原成调用方传入的原始代码。
    const originalByRequested = new Map(symbolList.map((code) => [withMarketSuffix(code), code]));
    const data = await this.get("/api/v2/market/data/stock-candlesticks/batch", {
      symbols: [...originalByRequested.keys()].join(","),
      interval_unit: "Day",
      limit: day,
      until_ts_millis: Date.now(),
    });
    const grouped = groupCandleRows(data);
    const candle: Candle[] = [];
    for (const [requested, original] of originalByRequested) {
      candle.push(...candleRowsOf(original, grouped.get(requested) ?? []));
    }
    return candle;
  }

  /**
   * 读取市场涨跌家数与成交额
   *
   * :return: 快照字段。无数据时返回 null。
   */
  async marketSnapshot(): Promise<Record<string, unknown> | null> {
    const data = await this.get("/api/v1/market/data/daec/market/snapshot", {});
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  }

  /**
   * 读取大盘资金流最近若干条
   *
   * 上游按交易日期升序分页，第一页是最早的记录。按最近九十天取数，边界日期使用 Asia/Shanghai，一次读取全部记录后取末尾若干条。
   *
   * :param count: 需要的最近记录条数。
   * :return: 按交易日期升序排列的最近记录。
   */
  private async latestDapanFlow(count: number): Promise<Record<string, unknown>[]> {
    const end = new Date();
    const start = new Date(end.getTime() - 90 * 86400000);
    const data = await this.get("/api/v1/market/data/eastmoney-dapan-flow", {
      page: 1,
      page_size: 500,
      start_date: beijing_date_of(start).replaceAll("-", ""),
      end_date: beijing_date_of(end).replaceAll("-", ""),
    });
    return recordListOf(data).slice(-count);
  }

  /**
   * 读取大盘资金流最近一条
   *
   * :return: 资金流记录。无记录时返回 null。
   */
  async marketFlow(): Promise<Record<string, unknown> | null> {
    const rows = await this.latestDapanFlow(1);
    return rows.at(-1) ?? null;
  }

  /**
   * 读取涨停、跌停或炸板池
   *
   * :param limitType: up、down 或 up_break。
   * :param tradeDate: YYYYMMDD。
   * :return: 池内记录。
   */
  async limitList(limitType: string, tradeDate: string): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v1/market/data/limit-list", { limit_type: limitType, trade_date: tradeDate });
    return Array.isArray(data) ? data as Record<string, unknown>[] : rowsOf(data) as Record<string, unknown>[];
  }

  /**
   * 读取北向成交额
   *
   * :param date: YYYYMMDD。
   * :return: 北向记录。
   */
  async northbound(date: string): Promise<Record<string, unknown> | null> {
    const data = await this.get("/api/v1/market/data/northbound", { date });
    return data && typeof data === "object" && !Array.isArray(data) ? data as Record<string, unknown> : null;
  }

  /**
   * 读取同花顺股票日榜
   *
   * :return: 前 20 条。
   */
  async hotList(): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v1/market/data/ths-hot-list", { list_type: "stock_day", page: 1, page_size: 20 });
    return rowsOf(data) as Record<string, unknown>[];
  }

  /**
   * 读取一只股票在某个交易日的技术面因子
   *
   * :param symbol: 带市场后缀的代码。
   * :param tradeDate: 交易日，格式 YYYYMMDD；缺省时由上游取最新交易日。
   * :return: 因子字段。
   */
  async stockFactor(symbol: string, tradeDate?: string): Promise<Record<string, unknown>> {
    const query: Record<string, string> = tradeDate === undefined ? { symbol } : { symbol, trade_date: tradeDate };
    const data = await this.get("/api/v2/market/data/stock-factor", query);
    const record = data && typeof data === "object" ? data as Record<string, unknown> : {};
    const values = record.values;
    return values && typeof values === "object" ? values as Record<string, unknown> : record;
  }

  /**
   * 读取最近一个有因子数据的交易日的技术面因子
   *
   * 上游在当日因子尚未计算完成时返回 HTTP 400，消息为「行情数据源或计算暂不可用」或「目标日期无有效行情」。
   * 这两种情况按候选交易日逐日向前重试，其余错误原样抛出。
   *
   * :param symbol: 带市场后缀的代码。
   * :param tradeDates: 候选交易日，格式 YYYYMMDD，按从新到旧排列。
   * :return: 因子字段与实际交易日；全部候选都没有数据时 values 为空对象，tradeDate 为空字符串。
   * :raises FtshareError: 参数错误、鉴权失败或其他非数据缺失类错误。
   */
  async stockFactorLatest(symbol: string, tradeDates: string[]): Promise<{ values: Record<string, unknown>; tradeDate: string }> {
    for (const date of tradeDates) {
      try {
        const values = await this.stockFactor(symbol, date);
        return { values, tradeDate: date };
      } catch (cause) {
        if (!isFactorUnavailable(cause)) {
          throw cause;
        }
      }
    }
    return { values: {}, tradeDate: "" };
  }

  /**
   * 读取一只股票当前交易日的分钟资金流
   *
   * 上游只接受当前交易日的时间范围，非当前交易日或北交所代码返回 HTTP 400，按空数组处理。
   *
   * :param code: 带市场后缀的股票代码。
   * :param since: 当前交易日开始时间戳，Unix 毫秒。
   * :param until: 当前交易日结束时间戳，Unix 毫秒。
   * :param limit: 返回最新 N 条记录，1 至 1000。
   * :return: 按分钟升序排列的分钟资金流记录；无数据时返回空数组。
   */
  async stockMinuteFlow(code: string, since: number, until: number, limit = 1): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v4/market/data/stock-realtime-minute-capital-flow", {
      stock_code: code,
      mode: "cumulative",
      since_ts_millis: since,
      until_ts_millis: until,
      limit,
    }, { badRequestAsEmpty: true });
    return recordListOf(data);
  }

  /**
   * 读取一只股票最近若干交易日的日度资金流
   *
   * 上游按交易日期降序返回，取前若干条后翻转为升序。
   *
   * :param code: 六位股票代码。
   * :param startDate: 开始日期，YYYYMMDD。
   * :param endDate: 结束日期，YYYYMMDD。
   * :param limit: 需要的最近记录条数。
   * :return: 按交易日期升序排列的最近记录；无数据时返回空数组。
   */
  async stockDailyFlow(code: string, startDate: string, endDate: string, limit = 10): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v1/market/data/ths-stock-daily-flow", {
      start_date: startDate,
      end_date: endDate,
      code,
      page: 1,
      page_size: 1000,
    });
    return recordListOf(data).slice(0, limit).reverse();
  }

  /**
   * 读取一个申万行业的日度估值
   *
   * :param industryCode: 申万代码。
   * :param startDate: 开始日期，YYYYMMDD。
   * :param endDate: 结束日期，YYYYMMDD。
   * :return: 指标记录。没有记录时返回 null。
   */
  async swDailyMetric(industryCode: string, startDate: string, endDate: string): Promise<Record<string, unknown> | null> {
    const data = await this.get("/api/v1/market/data/sw-industry/daily-metrics", {
      industry_code: industryCode,
      start_date: startDate,
      end_date: endDate,
      page: 1,
      page_size: 1,
    });
    return rowsOf(data)[0] as Record<string, unknown> | undefined ?? null;
  }

  /**
   * 读取千股千评评分
   *
   * :param symbol: 六位代码。
   * :return: 评分记录列表。
   */
  async stockCommentScore(symbol: string): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v1/market/data/stock-comment/score", { symbol });
    const record = data && typeof data === "object" ? data as Record<string, unknown> : {};
    return Array.isArray(record.items) ? record.items as Record<string, unknown>[] : [];
  }

  /**
   * 读取一只股票的解禁批次
   *
   * :param stockCode: 六位代码。
   * :return: 解禁记录。
   */
  async stockUnlock(stockCode: string): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v1/market/data/unlock/stock_unlock", { stock_code: stockCode, page: 1, page_size: 5 });
    return rowsOf(data) as Record<string, unknown>[];
  }

  /**
   * 读取指数最近日 K
   *
   * :param symbol: 指数代码。
   * :param since: 起始毫秒时间戳。
   * :param until: 结束毫秒时间戳。
   * :return: K 线记录。
   */
  async indexCandle(symbol: string, since: number, until: number, limit = 5): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v1/market/data/index-candlesticks", {
      symbol,
      interval_unit: "Day",
      limit,
      since_ts_millis: since,
      until_ts_millis: until,
    });
    return Array.isArray(data) ? data as Record<string, unknown>[] : [];
  }

  /**
   * 读取市场涨跌家数与成交额
   *
   * :return: 市场快照原始字段，无数据时返回 null。
   */
  async getMarketSnapshot(): Promise<Record<string, unknown> | null> {
    return this.marketSnapshot();
  }

  /**
   * 读取最近二十条大盘资金流记录
   *
   * :return: 按上游顺序排列的资金流原始记录。
   */
  async getDapanFlow(): Promise<Record<string, unknown>[]> {
    return this.latestDapanFlow(20);
  }

  /**
   * 读取指定交易日的涨停、跌停或炸板池
   *
   * :param limitType: up、down 或 up_break。
   * :param tradeDate: 交易日，格式 YYYYMMDD。
   * :return: 池内股票原始记录。
   */
  async getLimitList(limitType: string, tradeDate: string): Promise<Record<string, unknown>[]> {
    return this.limitList(limitType, tradeDate);
  }

  /**
   * 读取指定交易日的北向成交记录
   *
   * :param date: 交易日，格式 YYYYMMDD。
   * :return: 北向原始记录，无数据时返回 null。
   */
  async getNorthbound(date: string): Promise<Record<string, unknown> | null> {
    return this.northbound(date);
  }

  /**
   * 读取同花顺股票日榜前二十条
   *
   * :return: 热榜原始记录。
   */
  async getThsHotList(): Promise<Record<string, unknown>[]> {
    return this.hotList();
  }

  /**
   * 读取多个指数的日 K 并按指数代码分组
   *
   * :param symbolList: 指数代码列表。
   * :param since: 起始毫秒时间戳。
   * :param until: 结束毫秒时间戳。
   * :param limit: 每个指数最多读取的日 K 根数，默认 20。
   * :return: 键为指数代码，值为按交易日升序排列的日 K。
   */
  async getIndexCandles(symbolList: string[], since: number, until: number, limit = 20): Promise<Map<string, Candle[]>> {
    const entries = await Promise.all(symbolList.map(async (symbol) => {
      const rows = await this.indexCandle(symbol, since, until, limit);
      return [symbol, candleRowsOf(symbol, rows)] as const;
    }));
    return new Map(entries);
  }

  /**
   * 读取多个指数当前交易日的实时日 K
   *
   * 上游按输入顺序返回带 items 的分组，市场短后缀可能转换为长后缀。
   * 返回时统一恢复成调用方传入的代码，空 items 对应空数组。
   *
   * :param symbolList: 带市场后缀的指数代码列表。
   * :return: 键为调用方指数代码，值为当前交易日的实时日 K。
   * :raises FtshareError: 上游返回错误状态或业务错误码时抛出。
   * :raises Error: 网络请求、响应结构或日 K 字段解析失败时抛出。
   */
  async getIndexRealtimeCandles(symbolList: string[]): Promise<Map<string, Candle[]>> {
    if (symbolList.length === 0) {
      return new Map();
    }
    const data = await this.get("/api/v4/market/data/index-realtime-day-kline", {
      symbols: symbolList.join(","),
    });
    const grouped = groupCandleRows(data);
    const rowsByKey = new Map<string, unknown[]>();
    for (const [symbol, rows] of grouped) {
      rowsByKey.set(indexSymbolKey(symbol), rows);
    }
    return new Map(symbolList.map((symbol) => [
      symbol,
      candleRowsOf(symbol, rowsByKey.get(indexSymbolKey(symbol)) ?? []),
    ]));
  }

  /**
   * 并发读取多个申万行业在日期范围内的估值指标
   *
   * 上游接口每次只接受一个 industry_code。行业代码去重后并发请求，每个行业按分页读取全部记录。
   *
   * :param industryCodeList: 申万行业代码列表。
   * :param startDate: 开始日期，格式 YYYYMMDD。
   * :param endDate: 结束日期，格式 YYYYMMDD。
   * :return: 按行业代码顺序拼接的申万估值原始记录。
   */
  async getSwMetrics(industryCodeList: string[], startDate: string, endDate: string): Promise<Record<string, unknown>[]> {
    const codeList = [...new Set(industryCodeList)];
    const rows = await Promise.all(codeList.map(async (industryCode) => {
      const data = await this.getAll("/api/v1/market/data/sw-industry/daily-metrics", {
        industry_code: industryCode,
        start_date: startDate,
        end_date: endDate,
      }, 200);
      return recordListOf(data);
    }));
    return rows.flat();
  }

  /**
   * 读取日期范围内全部申万指数日行情
   *
   * :param startDate: 开始日期，格式 YYYYMMDD。
   * :param endDate: 结束日期，格式 YYYYMMDD。
   * :return: 申万行情原始记录。
   */
  async getSwQuotes(startDate: string, endDate: string): Promise<Record<string, unknown>[]> {
    const rows = await this.getAll("/api/v1/market/data/sw-index/daily-quotes", {
      start_date: startDate,
      end_date: endDate,
    }, 200);
    return rows.map((row) => row as Record<string, unknown>);
  }

  /**
   * 读取日期范围内全部东方财富板块日线
   *
   * :param startDate: 开始日期，格式 YYYYMMDD。
   * :param endDate: 结束日期，格式 YYYYMMDD。
   * :return: 板块日线原始记录。
   */
  async getBoardOhlc(startDate: string, endDate: string): Promise<Record<string, unknown>[]> {
    // 上游要求结束日期与开始日期相差不超过三个自然日；截取末尾四天，保证周一刷新时仍能取到上周五的板块行情。
    const end = Date.UTC(Number(endDate.slice(0, 4)), Number(endDate.slice(4, 6)) - 1, Number(endDate.slice(6, 8)));
    const start = Date.UTC(Number(startDate.slice(0, 4)), Number(startDate.slice(4, 6)) - 1, Number(startDate.slice(6, 8)));
    const clamped = new Date(Math.max(start, end - 3 * 86400000)).toISOString().slice(0, 10).replaceAll("-", "");
    const rows = await this.getAll("/api/v1/market/data/eastmoney-all-board-daily-ohlc", {
      start_date: clamped,
      end_date: endDate,
    }, 200);
    return recordListOf(rows);
  }

  /**
   * 按每批十只股票逐只读取技术面因子，组间等待两秒
   *
   * 上游接口只接受单个 symbol。每组内逐只并发请求，返回记录统一补充请求使用的 symbol。
   *
   * :param symbolList: 带市场后缀的股票代码列表。
   * :return: 按输入顺序排列并补充 symbol 的因子原始记录。
   */
  async getStockFactor(symbolList: string[]): Promise<Record<string, unknown>[]> {
    const result: Record<string, unknown>[] = [];
    for (let offset = 0; offset < symbolList.length; offset += 10) {
      const batch = symbolList.slice(offset, offset + 10);
      const factorList = await Promise.all(batch.map(async (symbol) => {
        const factor = await this.stockFactor(symbol);
        return { ...factor, symbol };
      }));
      result.push(...factorList);
      if (offset + 10 < symbolList.length) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
    }
    return result;
  }

  /**
   * 读取一只股票在指定日期的 K 线形态标注
   *
   * :param symbol: 带市场后缀的股票代码。
   * :param date: 标注日期，按上游要求原样传递。
   * :param pattern: 形态名称过滤条件。
   * :return: 形态标注原始记录，无标注时返回空数组。
   */
  async getKlinePattern(symbol: string, date: string, pattern: string): Promise<Record<string, unknown>[]> {
    // 上游只接受六位数字代码，带市场后缀的代码需要先截掉后缀。
    const data = await this.get("/api/v3/market/data/kline-pattern-annotations", {
      date,
      symbol: symbol.split(".")[0] ?? symbol,
      pattern,
      page: 1,
      page_size: 20,
    });
    return recordListOf(data);
  }

  /**
   * 读取一只股票的解禁批次
   *
   * :param stockCode: 六位股票代码。
   * :return: 解禁原始记录。
   */
  async getStockUnlock(stockCode: string): Promise<Record<string, unknown>[]> {
    return this.stockUnlock(stockCode);
  }

  /**
   * 读取一只股票的一种千股千评指标
   *
   * :param symbol: 六位股票代码。
   * :param type: score、focus、desire 或 org-participate。
   * :return: 千股千评原始记录。
   */
  async getStockComment(symbol: string, type: "score" | "focus" | "desire" | "org-participate"): Promise<Record<string, unknown>[]> {
    const data = await this.get(`/api/v1/market/data/stock-comment/${type}`, { symbol });
    return recordListOf(data);
  }

  /**
   * 读取一只股票的估值指标
   *
   * :param symbol: 六位股票代码。
   * :return: 估值原始记录，无记录时返回 null。
   */
  async getStockValuation(symbol: string): Promise<Record<string, unknown> | null> {
    const data = await this.get("/api/v1/market/data/eastmoney-stock-valuation", { symbol, page: 1, page_size: 1 });
    return recordListOf(data)[0] ?? null;
  }

  /**
   * 读取指定交易日的涨停简报
   *
   * :param tradeDate: 交易日，格式 YYYYMMDD。
   * :return: 涨停简报原始记录，元素含 security_code、trade_date 与 brief_text；无简报时返回空数组。
   */
  async getLimitBriefs(tradeDate: string): Promise<Record<string, unknown>[]> {
    const data = await this.get("/api/v3/market/data/limit-up-reports/briefs", {
      date: tradeDate,
      page: 1,
      page_size: 200,
    }, { notFoundAsEmpty: true });
    return recordListOf(data);
  }

  /**
   * 读取一只股票在指定交易日的涨停对外归因报告
   *
   * 上游对非涨停股票返回 HTTP 404，该状态表示没有报告，按空字符串返回，不抛出异常；其余失败照常抛出。
   *
   * :param stockCode: 股票代码，按上游 security_code 参数传递。
   * :param tradeDate: 交易日，格式 YYYYMMDD。
   * :return: 报告 Markdown 原文，无报告时返回空字符串。
   */
  async getLimitAttribution(stockCode: string, tradeDate: string): Promise<string> {
    const data = await this.get("/api/v3/market/data/limit-up-reports/public-report", {
      date: tradeDate,
      security_code: stockCode,
    }, { notFoundAsEmpty: true });
    if (data === null || data === undefined || Array.isArray(data)) {
      return "";
    }
    if (typeof data === "string") {
      return data;
    }
    if (typeof data === "object") {
      const text = (data as Record<string, unknown>).text;
      return typeof text === "string" ? text : "";
    }
    return "";
  }

  /**
   * 读取一个自然月的中国交易日历
   *
   * 上游返回对象中的 trade_dates 字符串数组，本方法把每个日期转换为日期记录。
   *
   * :param month: 月份，格式 YYYYMM。
   * :return: 日期字段为 YYYY-MM-DD 的交易日记录。
   * :raises Error: month 不是六位有效月份，或上游响应缺少 trade_dates 时抛出。
   */
  async getTradeCalendar(month: string): Promise<Record<string, unknown>[]> {
    if (!/^\d{6}$/.test(month)) {
      throw new Error(`交易日历月份格式非法: ${month}`);
    }
    const year = Number(month.slice(0, 4));
    const monthIndex = Number(month.slice(4, 6)) - 1;
    if (monthIndex < 0 || monthIndex > 11) {
      throw new Error(`交易日历月份格式非法: ${month}`);
    }
    const start = new Date(Date.UTC(year, monthIndex, 1)).toISOString().slice(0, 10).replaceAll("-", "");
    const end = new Date(Date.UTC(year, monthIndex + 1, 0)).toISOString().slice(0, 10).replaceAll("-", "");
    const data = await this.get("/api/v1/market/data/time/trading-calendar", {
      market: "cn",
      start_date: start,
      end_date: end,
    });
    const parsed = tradingCalendarSchema.parse(data);
    // 上游返回 20261201 形式的数字或字符串，统一转成 YYYY-MM-DD。
    return parsed.trade_dates.map((value) => {
      const digits = String(value).replaceAll("-", "");
      return { date: `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}` };
    });
  }

  /**
   * 按过滤条件分页读取股票实时快照
   *
   * :param filter: daec 股票接口的过滤表达式，空字符串表示读取全市场。
   * :param pageSize: 每页返回上限，默认 200。
   * :return: 全部页拼接后的股票快照原始记录。
   */
  async listStockFilter(filter: string, pageSize = 200): Promise<Record<string, unknown>[]> {
    const query: Record<string, string | number> = {};
    if (filter !== "") {
      query.filter = filter;
    }
    const rows = await this.getAll("/api/v1/market/data/daec/stocks/all", query, pageSize);
    return recordListOf(rows);
  }

  /**
   * 读取股票实时快照，按代码过滤时使用不带市场后缀的 symbol_id
   *
   * :param codeList: 股票代码列表，可带市场后缀；空数组表示不添加代码过滤条件。
   * :param pageSize: 每页返回上限，默认 200；指定代码数量更大时覆盖代码数量。
   * :return: 全部页拼接后的股票快照原始记录。
   */
  async getStockSnapshots(codeList: string[] = [], pageSize = 200): Promise<Record<string, unknown>[]> {
    const filter = codeList.length === 0
      ? ""
      : `symbol_id IN (${codeList.map((code) => `'${code.split(".")[0] ?? code}'`).join(",")})`;
    return this.listStockFilter(filter, Math.max(pageSize, codeList.length, 1));
  }
}

/**
 * 把接口 data 规整为原始记录数组
 *
 * :param data: 接口返回的 data 字段，可为记录数组、含记录数组的对象、单条记录或 null。
 * :return: 原始记录数组；空对象和 null 返回空数组。
 * :raises Error: 记录不是对象或 data 结构无法识别时抛出。
 */
function recordListOf(data: unknown): Record<string, unknown>[] {
  if (data === null || data === undefined) {
    return [];
  }
  if (Array.isArray(data)) {
    return data.map((row) => {
      if (!row || typeof row !== "object" || Array.isArray(row)) {
        throw new Error("FTShare 记录不是对象");
      }
      return row as Record<string, unknown>;
    });
  }
  if (typeof data === "object") {
    const record = data as Record<string, unknown>;
    for (const key of ["records", "items", "list", "sectors", "results"]) {
      if (Array.isArray(record[key])) {
        return recordListOf(record[key]);
      }
    }
    return Object.keys(record).length === 0 ? [] : [record];
  }
  throw new Error("FTShare data 结构无法识别");
}

/**
 * 把单个证券的原始日 K 记录解析为领域日 K
 *
 * 数字时间戳按 Asia/Shanghai 转换为交易日。
 *
 * :param symbol: 返回日 K 使用的证券代码。
 * :param rows: 上游日 K 原始记录。
 * :return: 按交易日升序排列的日 K，缺失涨跌幅由相邻收盘价计算。
 */
function candleRowsOf(symbol: string, rows: unknown[]): Candle[] {
  const parsedList = rows.map((row) => {
    const parsed = candleRowSchema.parse(row);
    const rawTime = parsed.time ?? parsed.ts_millis ?? parsed.timestamp;
    const time = typeof rawTime === "number"
      ? beijing_date_of(new Date(rawTime > 1e12 ? rawTime : rawTime * 1000))
      : String(rawTime ?? "");
    return { parsed, time };
  }).sort((left, right) => left.time.localeCompare(right.time));
  const result: Candle[] = [];
  let previousClose: number | null = null;
  for (const item of parsedList) {
    const explicit = numberOf(item.parsed.change_pct) ?? numberOf(item.parsed.pct_chg);
    const changePct = explicit ?? (previousClose === null || previousClose === 0
      ? null
      : Math.round((item.parsed.close - previousClose) / previousClose * 10000) / 100);
    previousClose = item.parsed.close;
    result.push({
      symbol: asStockCode(symbol),
      time: item.time,
      open: item.parsed.open,
      high: item.parsed.high,
      low: item.parsed.low,
      close: item.parsed.close,
      changePct,
      amount: numberOf(item.parsed.amount) ?? numberOf(item.parsed.turnover),
      turnoverRate: numberOf(item.parsed.turnover_rate),
    });
  }
  return result;
}

/**
 * 把批量 K 线的 data 整理成代码到 K 线记录数组的映射。
 *
 * 兼容三种结构：数组元素带 items 分组、数组元素是单条 K 线、对象按键分组。
 *
 * :param data: 接口返回的 data 字段。
 * :return: 键为带后缀股票代码，值为 K 线原始记录数组。
 * :raises Error: data 结构与上述三种都不匹配时抛出。
 */
function groupCandleRows(data: unknown): Map<string, unknown[]> {
  const grouped = new Map<string, unknown[]>();
  const push = (symbol: string, row: unknown) => {
    if (symbol === "") {
      return;
    }
    grouped.set(symbol, [...(grouped.get(symbol) ?? []), row]);
  };
  if (Array.isArray(data)) {
    for (const row of data) {
      if (!row || typeof row !== "object") {
        continue;
      }
      const record = row as Record<string, unknown>;
      const symbol = textOf(record.symbol ?? record.stock_code);
      const nested = record.items ?? record.candles ?? record.records;
      if (Array.isArray(nested)) {
        for (const item of nested) {
          push(symbol, item);
        }
      } else {
        push(symbol, row);
      }
    }
    return grouped;
  }
  if (data && typeof data === "object") {
    for (const [symbol, value] of Object.entries(data as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        for (const item of value) {
          push(symbol, item);
        }
      } else if (value && typeof value === "object") {
        const nested = (value as Record<string, unknown>).candles
          ?? (value as Record<string, unknown>).items
          ?? (value as Record<string, unknown>).records;
        if (Array.isArray(nested)) {
          for (const item of nested) {
            push(symbol, item);
          }
        }
      }
    }
    if (grouped.size > 0) {
      return grouped;
    }
  }
  throw new Error("FTShare K 线数据结构无法识别");
}
