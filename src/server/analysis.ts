import {
  asStockCode,
  asSwCode,
  type BoardOhlc,
  type Candle,
  type HotItem,
  type MarketAnalysisData,
  type MarketFlow,
  type MarketSnapshot,
  type RankMember,
  type Sector,
  type SectorName,
  type Snapshot,
  type Stock,
  type StockCode,
  type SwCode,
  type SwIndustry,
  type TradeDate,
} from "../shared/model.js";

export interface MarketAnalysisText {
  state: string;
  rotation: string;
  emotion: string;
  industryStrength: string;
  industryQuadrant: string;
  limitTheme: string;
  unlock: string;
  calendar: string;
}

export interface SectorMarketInput {
  changePct: number | null;
  industryStrengthRank: number | null;
}

export type TradingSessionKind = "non_trading_day" | "pre_market" | "morning_session" | "lunch_break" | "afternoon_session" | "post_market";

export interface TradingSession {
  kind: TradingSessionKind;
  label: string;
  dataDate: string;
  dataPolicy: string;
}

export interface TradeDateAnchor {
  date: string;
  previousDate: string;
  previousTradingDay: boolean;
  today: string;
  todayIsTradingDay: boolean;
  currentTradeDate: string;
  previousTradeDate: string;
  nextTradeDate: string | null;
  monthTradeDays: TradeDate[];
  tradingSession: TradingSession;
}

export interface MarketAnalysisInput {
  now: Date;
  marketSnapshot: Record<string, unknown> | null;
  dapanFlow: Record<string, unknown>[];
  limitUp: Record<string, unknown>[];
  limitDown: Record<string, unknown>[];
  limitBreak: Record<string, unknown>[];
  previousLimitUp: Record<string, unknown>[];
  stockSnapshots: Record<string, unknown>[];
  unlock: Record<string, unknown>[];
  stock: Map<StockCode, Stock>;
  sw: Map<SwCode, SwIndustry>;
  swToSector: Map<SwCode, SectorName[]>;
  sectorList: Sector[];
  swMetrics: Record<string, unknown>[];
  swQuotes: Record<string, unknown>[];
  boardRows: Record<string, unknown>[];
  indexCandles: Map<string, Candle[]>;
  calendar: TradeDate[];
}

export interface MarketAnalysisResult {
  data: MarketAnalysisData;
  rank: Map<SwCode, RankMember[]>;
  swMetric: Snapshot["swMetric"];
  board: Map<string, BoardOhlc>;
  boardQuote: Snapshot["boardQuote"];
  sectorMarket: Map<SectorName, SectorMarketInput>;
}

function read(row: Record<string, unknown> | null, key: string[]): unknown {
  if (!row) {
    return undefined;
  }
  for (const name of key) {
    const value = row[name];
    if (value !== undefined && value !== null && value !== "") {
      return value;
    }
  }
  return undefined;
}

function textOf(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function numberOf(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function metricNumber(row: Record<string, unknown> | null, key: string[]): number | null {
  return numberOf(read(row, key));
}

function metricText(row: Record<string, unknown> | null, key: string[]): string {
  return textOf(read(row, key));
}

function formatNumber(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * 把以元为单位的金额文本转换为亿元文本
 *
 * :param value: 以元为单位的金额文本或数字。
 * :return: 保留两位小数的亿元文本；空值返回空字符串，无法解析时原样返回。
 */
function formatAmount(value: string): string {
  const amount = numberOf(value);
  if (amount === null) {
    return value;
  }
  return `${(amount / 1e8).toFixed(2)} 亿元`;
}

/**
 * 读取以亿元为单位的资金流净额并换算成元
 *
 * :param row: 资金流原始记录。
 * :param key: 候选字段名。
 * :return: 以元为单位的净额；字段缺失时返回 null。
 */
function flowAmountOf(row: Record<string, unknown> | null, key: string[]): number | null {
  const value = metricNumber(row, key);
  return value === null ? null : value * 1e8;
}

function formatMetric(value: number | null, suffix = ""): string {
  return value === null ? "未知" : `${formatNumber(value)}${suffix}`;
}

const MARKET_UP_BUCKET = ["up_0pct_to_1pct", "up_1pct_to_5pct", "up_5pct_to_limited", "up_limited"];
const MARKET_DOWN_BUCKET = ["down_0pct_to_1pct", "down_1pct_to_5pct", "down_5pct_to_limited", "down_limited"];
const MARKET_FLAT_BUCKET = ["flat"];

/**
 * 汇总市场快照 distribution 中指定涨跌区间的股票家数
 *
 * :param snapshot: 市场快照原始记录。
 * :param bucketNameList: 需要求和的分布桶名称。
 * :return: 指定桶的家数总和；快照缺少 distribution 时返回 null。
 */
function distributionTotal(snapshot: Record<string, unknown> | null, bucketNameList: string[]): number | null {
  const distribution = read(snapshot, ["distribution"]);
  if (!distribution || typeof distribution !== "object" || Array.isArray(distribution)) {
    return null;
  }
  const record = distribution as Record<string, unknown>;
  return bucketNameList.reduce((total, name) => total + (numberOf(record[name]) ?? 0), 0);
}

function normalizeDate(value: unknown): string {
  const text = textOf(value);
  if (/^\d{8}$/.test(text)) {
    return `${text.slice(0, 4)}-${text.slice(4, 6)}-${text.slice(6, 8)}`;
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(text)) {
    return text.slice(0, 10);
  }
  return "";
}

function shiftDate(date: string, day: number): string {
  const value = new Date(`${date}T00:00:00.000Z`);
  value.setUTCDate(value.getUTCDate() + day);
  return value.toISOString().slice(0, 10);
}

function shanghai(now: Date): { date: string; hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const value = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  return {
    date: `${value("year")}-${value("month")}-${value("day")}`,
    hour: Number(value("hour")),
    minute: Number(value("minute")),
  };
}

function stockCodeOf(row: Record<string, unknown>): string {
  return metricText(row, ["symkey", "symbol", "stockCode", "stock_code", "tradeCode", "trade_code", "code", "股票代码"]);
}

function industryCodeOf(row: Record<string, unknown>): string {
  return metricText(row, ["industryCode", "industry_code", "index_code", "swCode", "sw_code", "申万行业代码"]);
}

function industryNameOf(row: Record<string, unknown>): string {
  return metricText(row, ["industryName", "industry_name", "index_name", "swName", "sw_name", "申万行业名称"]);
}

function changePctOf(row: Record<string, unknown>): number | null {
  const direct = metricNumber(row, ["changePct", "change_pct", "pctChg", "pct_chg", "pct_change", "涨跌幅"]);
  if (direct !== null) {
    return direct;
  }
  const decimal = metricNumber(row, ["changeRate", "change_rate"]);
  return decimal === null ? null : decimal * 100;
}

function dateOf(row: Record<string, unknown>): string {
  return normalizeDate(read(row, ["tradeDate", "trade_date", "date", "time", "calendarDate", "calendar_date", "交易日期"]));
}

/**
 * 把市场快照原始记录转换为线索墙市场快照
 *
 * :param row: 市场快照原始记录，无记录时传 null。
 * :param asOf: 本次快照读取时刻，使用带时区的 ISO 字符串。
 * :param limitUp: 涨停池股票数量。
 * :param limitDown: 跌停池股票数量。
 * :param limitBreak: 炸板池股票数量。
 * :return: 标准化市场快照，row 为 null 时返回 null。
 */
export function marketSnapshotOf(
  row: Record<string, unknown> | null,
  asOf: string,
  limitUp: number,
  limitDown: number,
  limitBreak: number,
): MarketSnapshot | null {
  if (!row) {
    return null;
  }
  return {
    asOf,
    up: distributionTotal(row, MARKET_UP_BUCKET) ?? 0,
    down: distributionTotal(row, MARKET_DOWN_BUCKET) ?? 0,
    flat: distributionTotal(row, MARKET_FLAT_BUCKET) ?? 0,
    turnover: formatAmount(metricText(row, ["turnover", "amount", "totalAmount", "total_amount", "成交额"])),
    limitUp,
    limitDown,
    limitBreak,
  };
}

/**
 * 把大盘资金流与北向原始记录转换为线索墙资金流
 *
 * 上游资金流净额以亿元为单位，统一换算成元写入模型；北向成交额以元为单位，换算成亿元文本。
 *
 * :param rows: 大盘资金流原始记录，函数选取交易日期最新的一条。
 * :param northbound: 同一交易日的北向原始记录，无记录时传 null。
 * :return: 标准化资金流，rows 为空时返回 null。
 */
export function marketFlowOf(
  rows: Record<string, unknown>[],
  northbound: Record<string, unknown> | null,
): MarketFlow | null {
  const latest = [...rows].sort((left, right) => dateOf(left).localeCompare(dateOf(right))).at(-1) ?? null;
  if (!latest) {
    return null;
  }
  const northAmount = metricText(northbound, ["totalAmount", "total_amount", "amount", "成交额"]);
  return {
    asOf: dateOf(latest),
    mainNet: flowAmountOf(latest, ["mainNet", "main_net", "mainNetInflow", "main_net_inflow", "主力净流入"]),
    xlargeNet: flowAmountOf(latest, ["xlargeNet", "xlarge_net", "superLargeNet", "super_large_net", "超大单净流入"]),
    largeNet: flowAmountOf(latest, ["largeNet", "large_net", "大单净流入"]),
    midNet: flowAmountOf(latest, ["midNet", "mid_net", "mediumNet", "medium_net", "中单净流入"]),
    smallNet: flowAmountOf(latest, ["smallNet", "small_net", "小单净流入"]),
    northAmount: northAmount === "" ? null : formatAmount(northAmount),
  };
}

/**
 * 把同花顺热榜原始记录转换为线索墙热榜
 *
 * :param rows: 热榜原始记录。
 * :return: 最多前二十条标准化热榜记录，保留上游顺序。
 */
export function hotListOf(rows: Record<string, unknown>[]): HotItem[] {
  return rows.slice(0, 20).map((row, index) => ({
    rank: metricNumber(row, ["rank", "排名"]) ?? index + 1,
    code: metricText(row, ["code", "symbol", "stockCode", "stock_code", "symkey", "股票代码"]),
    name: metricText(row, ["name", "stockName", "stock_name", "股票名称"]),
    hot: metricNumber(row, ["hotValue", "hot_value", "hot", "热度"]),
    changePct: changePctOf(row) ?? metricNumber(row, ["riseAndFall", "rise_and_fall"]),
  }));
}

function latestByIndustry(rows: Record<string, unknown>[]): Map<string, Record<string, unknown>> {
  const result = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const code = industryCodeOf(row);
    if (code === "") {
      continue;
    }
    const previous = result.get(code);
    if (!previous || dateOf(row) >= dateOf(previous)) {
      result.set(code, row);
    }
  }
  return result;
}

function closeReturn(candles: Candle[], day: number): number | null {
  if (day === 1) {
    const latest = candles.at(-1);
    if (latest?.changePct !== null && latest?.changePct !== undefined) {
      return latest.changePct;
    }
  }
  if (candles.length < day + 1) {
    return null;
  }
  const latest = candles.at(-1)?.close;
  const previous = candles.at(-1 - day)?.close;
  if (latest === undefined || previous === undefined || previous === 0) {
    return null;
  }
  return (latest - previous) / previous * 100;
}

function marketState(input: MarketAnalysisInput): string {
  const snapshot = input.marketSnapshot;
  const detail: string[] = [];
  const turnover = metricText(snapshot, ["turnover", "amount", "totalAmount", "total_amount", "成交额"]);
  if (turnover !== "") {
    detail.push(`成交额 ${formatAmount(turnover)}`);
  }
  const up = distributionTotal(snapshot, MARKET_UP_BUCKET);
  const down = distributionTotal(snapshot, MARKET_DOWN_BUCKET);
  const flat = distributionTotal(snapshot, MARKET_FLAT_BUCKET);
  if (up !== null && down !== null && flat !== null && up + down + flat > 0) {
    detail.push(`上涨家数占比 ${formatNumber(up / (up + down + flat) * 100)}%`);
  }

  const flow = [...input.dapanFlow].sort((left, right) => dateOf(left).localeCompare(dateOf(right)));
  const latestFlow = flow.at(-1) ?? null;
  const mainNet = metricNumber(latestFlow, ["mainNet", "main_net", "mainNetInflow", "main_net_inflow", "主力净流入"]);
  if (mainNet !== null) {
    let consecutive = 0;
    const direction = Math.sign(mainNet);
    for (let index = flow.length - 1; index >= 0; index -= 1) {
      const value = metricNumber(flow[index] ?? null, ["mainNet", "main_net", "mainNetInflow", "main_net_inflow", "主力净流入"]);
      if (value === null || Math.sign(value) !== direction) {
        break;
      }
      consecutive += 1;
    }
    detail.push(`主力净流入 ${formatNumber(mainNet)} 亿元，同方向连续 ${consecutive} 个交易日`);
  }

  return `市场状态：${detail.length > 0 ? `${detail.join("；")}。` : "暂无市场状态数据。"}`;
}

function marketRotation(indexCandles: Map<string, Candle[]>): string {
  const large = indexCandles.get("000300.SH") ?? [];
  const small = indexCandles.get("000852.SH") ?? indexCandles.get("932000.CSI") ?? [];
  const detail: string[] = [];
  for (const day of [1, 5, 20]) {
    const largeReturn = closeReturn(large, day);
    const smallReturn = closeReturn(small, day);
    if (largeReturn !== null && smallReturn !== null) {
      detail.push(`${day} 日大盘减小盘 ${formatNumber(largeReturn - smallReturn)} 个百分点`);
    }
  }
  return `风格轮动：${detail.length > 0 ? `${detail.join("；")}。` : "暂无足够指数日 K 计算收益差。"}`;
}

function marketEmotion(input: MarketAnalysisInput): string {
  const detail: string[] = [];
  const upCount = input.limitUp.length > 0
    ? input.limitUp.length
    : metricNumber(input.marketSnapshot, ["limitUp", "limit_up", "涨停家数"]);
  const downCount = input.limitDown.length > 0
    ? input.limitDown.length
    : metricNumber(input.marketSnapshot, ["limitDown", "limit_down", "跌停家数"]);
  const breakCount = input.limitBreak.length > 0
    ? input.limitBreak.length
    : metricNumber(input.marketSnapshot, ["limitBreak", "limit_break", "炸板家数"]);
  if (upCount !== null) {
    detail.push(`涨停 ${upCount} 家`);
  }
  if (downCount !== null) {
    detail.push(`跌停 ${downCount} 家`);
  }
  if (upCount !== null && breakCount !== null && upCount + breakCount > 0) {
    detail.push(`炸板率 ${formatNumber(breakCount / (upCount + breakCount) * 100)}%`);
  }

  const snapshotChange = new Map<string, number>();
  for (const row of input.stockSnapshots) {
    const code = stockCodeOf(row);
    const change = changePctOf(row);
    if (code !== "" && change !== null) {
      snapshotChange.set(code, change);
      snapshotChange.set(code.split(".")[0] ?? code, change);
    }
  }
  const premium = input.previousLimitUp.map((row) => {
    const code = stockCodeOf(row);
    return snapshotChange.get(code) ?? snapshotChange.get(code.split(".")[0] ?? code) ?? null;
  }).filter((value): value is number => value !== null);
  if (premium.length > 0) {
    detail.push(`昨日涨停溢价 ${formatNumber(premium.reduce((sum, value) => sum + value, 0) / premium.length)}%`);
  }
  if (input.previousLimitUp.length > 0) {
    const current = new Set(input.limitUp.map((row) => stockCodeOf(row)));
    const promoted = input.previousLimitUp.filter((row) => current.has(stockCodeOf(row))).length;
    detail.push(`晋级率 ${formatNumber(promoted / input.previousLimitUp.length * 100)}%`);
  }
  const highest = input.limitUp.reduce((best, row) => {
    const value = metricNumber(row, ["limitDays", "limit_days", "continuousLimit", "continuous_limit", "连板数"]);
    return value === null ? best : Math.max(best, value);
  }, 0);
  if (highest > 0) {
    detail.push(`最高连板 ${formatNumber(highest)} 板`);
  }
  return `涨停情绪：${detail.length > 0 ? `${detail.join("；")}。` : "暂无涨停情绪数据。"}`;
}

interface IndustryAggregate {
  code: SwCode;
  name: string;
  changePct: number;
  upRatio: number;
}

function industryStrength(input: MarketAnalysisInput): {
  text: string;
  industryRank: Map<SwCode, number>;
  rank: Map<SwCode, RankMember[]>;
} {
  const stockByCode = new Map<string, Stock>();
  for (const stock of input.stock.values()) {
    stockByCode.set(stock.code, stock);
    stockByCode.set(stock.code.split(".")[0] ?? stock.code, stock);
  }

  // 同一份股票截面同时生成三级行业成员，重复代码只保留最后一条记录。
  const memberGroup = new Map<SwCode, Map<StockCode, RankMember>>();
  for (const row of input.stockSnapshots) {
    const code = stockCodeOf(row);
    const stock = stockByCode.get(code) ?? stockByCode.get(code.split(".")[0] ?? code);
    if (!stock) {
      continue;
    }
    const member: RankMember = {
      code: stock.code,
      name: stock.name,
      changePct: changePctOf(row),
      amount: metricNumber(row, ["amount", "turnover", "成交额"]),
    };
    for (const industryCode of [stock.swLevel1Code, stock.swLevel2Code, stock.swLevel3Code]) {
      if (!industryCode) {
        continue;
      }
      const members = memberGroup.get(industryCode) ?? new Map<StockCode, RankMember>();
      members.set(stock.code, member);
      memberGroup.set(industryCode, members);
    }
  }
  const rank = new Map<SwCode, RankMember[]>(
    [...memberGroup.entries()].map(([code, members]) => [code, [...members.values()]]),
  );

  const grouped = new Map<SwCode, { sum: number; count: number; up: number }>();
  for (const stock of input.stock.values()) {
    if (!stock.swLevel1Code) {
      continue;
    }
    const member = memberGroup.get(stock.swLevel1Code)?.get(stock.code);
    const changePct = member?.changePct;
    if (changePct === null || changePct === undefined) {
      continue;
    }
    const aggregate = grouped.get(stock.swLevel1Code) ?? { sum: 0, count: 0, up: 0 };
    aggregate.sum += changePct;
    aggregate.count += 1;
    if (changePct > 0) {
      aggregate.up += 1;
    }
    grouped.set(stock.swLevel1Code, aggregate);
  }
  const rows: IndustryAggregate[] = [...grouped.entries()].map(([code, value]) => ({
    code,
    name: input.sw.get(code)?.name ?? code,
    changePct: value.sum / value.count,
    upRatio: value.up / value.count * 100,
  })).sort((left, right) => right.changePct - left.changePct);
  const industryRank = new Map<SwCode, number>(rows.map((row, index) => [row.code, index + 1]));
  const format = (row: IndustryAggregate, index: number): string => `${index + 1}. ${row.name} 平均涨跌幅 ${formatNumber(row.changePct)}%，上涨占比 ${formatNumber(row.upRatio)}%`;
  const strongest = rows.slice(0, 10).map(format);
  const weakest = rows.slice(-10).reverse().map((row) => format(row, rows.indexOf(row)));
  const detail = rows.length === 0 ? "暂无全市场股票截面数据。" : `领涨行业 ${strongest.join("；")}。领跌行业 ${weakest.join("；")}。`;
  return { text: `行业当日强弱：${detail}`, industryRank, rank };
}

function industryQuadrant(input: MarketAnalysisInput): string {
  const metric = latestByIndustry(input.swMetrics);
  const quoteGroup = new Map<string, Record<string, unknown>[]>();
  for (const row of input.swQuotes) {
    const code = industryCodeOf(row);
    if (code === "") {
      continue;
    }
    const list = quoteGroup.get(code) ?? [];
    list.push(row);
    quoteGroup.set(code, list);
  }
  const detail: string[] = [];
  for (const [code, rows] of quoteGroup) {
    rows.sort((left, right) => dateOf(left).localeCompare(dateOf(right)));
    const latest = rows.at(-1) ?? null;
    let change20 = metricNumber(latest, ["change20", "change_20", "change20Pct", "change_20_pct", "20日涨跌幅"]);
    if (change20 === null && rows.length >= 21) {
      const first = metricNumber(rows.at(-21) ?? null, ["close_index", "close", "收盘"]);
      const last = metricNumber(latest, ["close_index", "close", "收盘"]);
      if (first !== null && first !== 0 && last !== null) {
        change20 = (last - first) / first * 100;
      }
    }
    const percentileValue = metricNumber(metric.get(code) ?? null, ["ttmPeQuantile", "pbQuantile"]);
    const percentile = percentileValue === null ? null : percentileValue * 100;
    if (change20 === null || percentile === null) {
      continue;
    }
    const trend = change20 >= 0 ? "趋势走强" : "趋势走弱";
    const valuation = percentile >= 50 ? "高估值" : "低估值";
    const name = industryNameOf(latest ?? {}) || input.sw.get(asSwCode(code))?.name || code;
    detail.push(`${name} ${trend}${valuation}，20 日 ${formatNumber(change20)}%，估值分位 ${formatNumber(percentile)}%`);
  }
  return `行业趋势与估值象限：${detail.length > 0 ? `${detail.join("；")}。` : "暂无完整申万趋势与估值分位数据。"}`;
}

function limitTheme(input: MarketAnalysisInput): string {
  const stockByCode = new Map<string, Stock>();
  for (const stock of input.stock.values()) {
    stockByCode.set(stock.code, stock);
    stockByCode.set(stock.code.split(".")[0] ?? stock.code, stock);
  }
  const industryCount = new Map<SwCode, number>();
  for (const row of input.limitUp) {
    const code = stockCodeOf(row);
    const stock = stockByCode.get(code) ?? stockByCode.get(code.split(".")[0] ?? code);
    if (stock?.swLevel2Code) {
      industryCount.set(stock.swLevel2Code, (industryCount.get(stock.swLevel2Code) ?? 0) + 1);
    }
  }
  const top = [...industryCount.entries()].sort((left, right) => right[1] - left[1]).slice(0, 5);
  const detail = top.map(([code, count]) => {
    const industry = input.sw.get(code)?.name ?? code;
    const sector = input.swToSector.get(code) ?? [];
    return `${industry} ${count} 家${sector.length > 0 ? `，关联板块 ${sector.join("、")}` : ""}`;
  });
  return `涨停主线：${detail.length > 0 ? `${detail.join("；")}。` : "暂无涨停股行业归属数据。"}`;
}

function unlockPressure(input: MarketAnalysisInput, anchor: TradeDateAnchor): string {
  const end = shiftDate(anchor.date, 28);
  const weekly = new Map<number, { marketCap: number; industry: Map<string, number> }>();
  for (const row of input.unlock) {
    const date = normalizeDate(read(row, ["unlockDate", "unlock_date", "liftDate", "lift_date", "解禁日期"]));
    if (date === "" || date <= anchor.date || date > end) {
      continue;
    }
    const marketCap = metricNumber(row, ["liftMarketCap", "lift_market_cap", "marketCap", "market_cap", "解禁市值"]);
    if (marketCap === null) {
      continue;
    }
    const day = Math.floor((Date.parse(`${date}T00:00:00.000Z`) - Date.parse(`${anchor.date}T00:00:00.000Z`)) / 86400000);
    const week = Math.min(4, Math.floor(Math.max(0, day - 1) / 7) + 1);
    const aggregate = weekly.get(week) ?? { marketCap: 0, industry: new Map<string, number>() };
    aggregate.marketCap += marketCap;
    const code = stockCodeOf(row);
    const stock = input.stock.get(asStockCode(code));
    const industry = stock?.swLevel2Code ? input.sw.get(stock.swLevel2Code)?.name ?? stock.swLevel2Code : "未分类";
    aggregate.industry.set(industry, (aggregate.industry.get(industry) ?? 0) + marketCap);
    weekly.set(week, aggregate);
  }
  const detail = [...weekly.entries()].sort((left, right) => left[0] - right[0]).map(([week, value]) => {
    const industry = [...value.industry.entries()].sort((left, right) => right[1] - left[1]).slice(0, 5)
      .map(([name, marketCap]) => `${name} ${formatNumber(marketCap / 1e4)} 亿元`).join("、");
    return `第 ${week} 周解禁市值 ${formatNumber(value.marketCap / 1e4)} 亿元，重点行业 ${industry}`;
  });
  return `解禁压力：${detail.length > 0 ? `${detail.join("；")}。` : "未来 4 周暂无已提供的解禁记录。"}`;
}

const WEEKDAY_FORMAT = new Intl.DateTimeFormat("zh-CN", { weekday: "long", timeZone: "Asia/Shanghai" });

/**
 * 生成可以直接复述的当前时间、交易时段与交易日历文本
 *
 * :param calendar: 已排序交易日列表，必须覆盖当前数据交易日及其上一交易日。
 * :param now: 计算文本的服务端当前时刻，按 Asia/Shanghai 读取日期和时间。
 * :return: 包含北京时间、时区、星期、交易状态、交易时段、数据口径和交易日锚点的文本。
 * :raises Error: 交易日历无法确定实际数据交易日或上一交易日时抛出。
 *
 * Sample 输入：``calendar=['2026-12-03', '2026-12-04', '2026-12-07'], now=new Date('2026-12-07T01:05:00Z')``
 * Sample 输出：``当前时间 2026-12-07 09:05（北京时间），时区 Asia/Shanghai，星期一，是否交易日：是，交易时段：盘前。……``
 */
export function systemContextOf(calendar: TradeDate[], now: Date): string {
  const anchor = tradeDateAnchor(now, calendar);
  const time = shanghai(now);
  const clock = `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
  const weekday = WEEKDAY_FORMAT.format(new Date(`${anchor.today}T00:00:00+08:00`));
  const trading_status = anchor.todayIsTradingDay ? "是" : "否";
  const current = `当前时间 ${anchor.today} ${clock}（北京时间），时区 Asia/Shanghai，${weekday}，是否交易日：${trading_status}，交易时段：${anchor.tradingSession.label}`;
  const next = anchor.nextTradeDate ?? "未知";
  const month = anchor.monthTradeDays.length > 0 ? anchor.monthTradeDays.join("、") : "未知";
  return `${current}。数据口径：${anchor.tradingSession.dataPolicy}。当前数据对应交易日 ${anchor.currentTradeDate}，当前数据的上一交易日 ${anchor.previousTradeDate}，下一交易日 ${next}。本月交易日：${month}。`;
}

function swMetricText(input: MarketAnalysisInput): Snapshot["swMetric"] {
  const result: Snapshot["swMetric"] = new Map();
  const metric = latestByIndustry(input.swMetrics);
  const quoteGroup = new Map<string, Record<string, unknown>[]>();
  for (const row of input.swQuotes) {
    const code = industryCodeOf(row);
    if (code === "") {
      continue;
    }
    const list = quoteGroup.get(code) ?? [];
    list.push(row);
    quoteGroup.set(code, list);
  }
  const codes = new Set<string>([...metric.keys(), ...quoteGroup.keys()]);
  for (const code of codes) {
    const row = metric.get(code) ?? null;
    const rows = quoteGroup.get(code) ?? [];
    rows.sort((left, right) => dateOf(left).localeCompare(dateOf(right)));
    const quote = rows.at(-1) ?? null;
    let change20 = metricNumber(quote, ["change20", "change_20", "change20Pct", "change_20_pct", "20日涨跌幅"]);
    if (change20 === null && rows.length >= 21) {
      const first = metricNumber(rows.at(-21) ?? null, ["close_index", "close", "收盘"]);
      const last = metricNumber(quote, ["close_index", "close", "收盘"]);
      if (first !== null && first !== 0 && last !== null) {
        change20 = (last - first) / first * 100;
      }
    }
    const quantile = (key: string[]): number | null => {
      const value = metricNumber(row, key);
      return value === null ? null : value * 100;
    };
    const percentile = quantile(["ttmPeQuantile", "pbQuantile"]);
    const trend = change20 === null ? "趋势未知" : change20 >= 0 ? "趋势走强" : "趋势走弱";
    const valuation = percentile === null ? "估值未知" : percentile >= 50 ? "高估值" : "低估值";
    const pe = metricText(row, ["ttmPe", "ttm_pe", "peTtm", "pe_ttm"]);
    const detail = [
      `TTM PE ${pe === "" ? "未知" : `${pe} 倍`}`,
      `PE 分位 ${formatMetric(quantile(["ttmPeQuantile"]), "%")}`,
      `PB ${formatMetric(metricNumber(row, ["pb", "PB"]), "倍")}`,
      `PB 分位 ${formatMetric(quantile(["pbQuantile"]), "%")}`,
      `股息率 ${formatMetric(metricNumber(row, ["dvRatio", "dvTtm"]), "%")}`,
      `换手率 ${formatMetric(metricNumber(row, ["turnoverRate", "turnoverRateF"]), "%")}`,
      `成交额拥挤度 ${formatMetric(metricNumber(row, ["amountCongestion"]))}`,
      `拥挤度分位 ${formatMetric(quantile(["amountCongestionQuantile"]), "%")}`,
      `当日涨跌幅 ${formatMetric(quote ? changePctOf(quote) : null, "%")}`,
      `成交额占比 ${formatMetric(metricNumber(quote, ["amount_ratio", "amountRatio"]), "%")}`,
      `20 日趋势 ${formatMetric(change20, "%")}`,
      `象限 ${trend}${valuation}`,
    ];
    result.set(asSwCode(code), detail.join("，"));
  }
  return result;
}

function boardMap(rows: Record<string, unknown>[]): Map<string, BoardOhlc> {
  const latest = new Map<string, Record<string, unknown>>();
  for (const row of rows) {
    const name = metricText(row, ["boardName", "board_name", "sectorName", "sector_name", "name", "板块名称"]);
    if (name === "") {
      continue;
    }
    const previous = latest.get(name);
    if (!previous || dateOf(row) >= dateOf(previous)) {
      latest.set(name, row);
    }
  }
  const result = new Map<string, BoardOhlc>();
  for (const [name, row] of latest) {
    result.set(name, {
      time: dateOf(row),
      open: metricNumber(row, ["open", "开盘"]),
      high: metricNumber(row, ["high", "最高"]),
      low: metricNumber(row, ["low", "最低"]),
      close: metricNumber(row, ["close", "收盘"]),
      amount: metricNumber(row, ["amount", "turnover", "成交额"]),
      // 板块日线的 change_rate 上游已经是百分数，不能按个股快照的小数比例再次换算。
      changePct: metricNumber(row, ["changePct", "change_pct", "pctChg", "pct_chg", "pct_change", "changeRate", "change_rate", "涨跌幅"]),
    });
  }
  return result;
}

function boardForSector(board: Map<string, BoardOhlc>, sector: Sector): BoardOhlc | null {
  const candidate = [sector.name, sector.name.replace(/^A股/, ""), ...sector.alias];
  for (const name of candidate) {
    const value = board.get(name);
    if (value) {
      return value;
    }
  }
  return null;
}

export function boardQuoteText(board: BoardOhlc): string {
  const price = (label: string, value: number | null): string | null => value === null ? null : `${label} ${value} 点`;
  const parts = [
    board.time,
    price("开", board.open),
    price("高", board.high),
    price("低", board.low),
    price("收", board.close),
    board.amount === null ? null : `成交额 ${(board.amount / 1e8).toFixed(2)} 亿元`,
    board.changePct === null ? null : `涨跌幅 ${board.changePct}%`,
  ].filter((item) => item !== null);
  return parts.join(" ");
}

/**
 * 把交易日历原始记录转换为升序交易日列表
 *
 * :param rows: 交易日历原始记录，支持常见日期和开市字段别名。
 * :return: 去重并按日期升序排列的 YYYY-MM-DD 交易日。
 */
export function calendarOf(rows: Record<string, unknown>[]): TradeDate[] {
  const dates = new Set<TradeDate>();
  for (const row of rows) {
    const open = read(row, ["isOpen", "is_open", "isTradingDay", "is_trading_day", "open", "是否交易"]);
    if (open === false || open === 0 || open === "0" || open === "false" || open === "休市") {
      continue;
    }
    const date = dateOf(row);
    if (date !== "") {
      dates.add(date);
    }
  }
  return [...dates].sort();
}

const TRADING_SESSION_LABEL: Record<TradingSessionKind, string> = {
  non_trading_day: "非交易日",
  pre_market: "盘前",
  morning_session: "上午盘中",
  lunch_break: "午间休市",
  afternoon_session: "下午盘中",
  post_market: "收盘后",
};

/**
 * 计算当前交易时段、实际数据交易日和数据口径
 *
 * 09:30 进入上午盘中，11:30 进入午间休市，13:00 进入下午盘中，15:00 进入收盘后。
 * 盘前选取当日之前的交易日，非交易日选取最近交易日，其余时段选取当日。
 *
 * :param now: 服务端当前时刻，按 Asia/Shanghai 判断日期和时分。
 * :param calendar: 已排序交易日列表，必须包含实际数据交易日。
 * :return: 交易时段种类、展示名称、实际数据交易日和对应数据口径。
 * :raises Error: 交易日历缺少实际数据交易日时抛出。
 *
 * Sample 输入：``now=new Date('2026-12-07T03:30:00Z'), calendar=['2026-12-04', '2026-12-07']``
 * Sample 输出：``{ kind: 'lunch_break', label: '午间休市', dataDate: '2026-12-07', dataPolicy: '使用当日 2026-12-07 上午已经产生的数据，数据截至 11:30（北京时间）' }``
 */
export function trading_session_of(now: Date, calendar: TradeDate[]): TradingSession {
  const time = shanghai(now);
  const minute_of_day = time.hour * 60 + time.minute;
  const today_is_trading_day = calendar.includes(time.date);
  let kind: TradingSessionKind;
  if (!today_is_trading_day) {
    kind = "non_trading_day";
  } else if (minute_of_day < 9 * 60 + 30) {
    kind = "pre_market";
  } else if (minute_of_day < 11 * 60 + 30) {
    kind = "morning_session";
  } else if (minute_of_day < 13 * 60) {
    kind = "lunch_break";
  } else if (minute_of_day < 15 * 60) {
    kind = "afternoon_session";
  } else {
    kind = "post_market";
  }

  // 数据交易日直接来自交易日历，盘前不能读取当日尚未产生的数据。
  const data_date = calendar.filter((item) => kind === "pre_market" ? item < time.date : item <= time.date).at(-1);
  if (data_date === undefined) {
    throw new Error(`交易日历无法确定 ${time.date} 在${TRADING_SESSION_LABEL[kind]}时段的数据交易日`);
  }
  const clock = `${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")}`;
  let data_policy: string;
  switch (kind) {
    case "non_trading_day":
      data_policy = `使用最近交易日 ${data_date} 的收盘数据`;
      break;
    case "pre_market":
      data_policy = `忽略当日尚未产生的零值和占位数据，使用上一交易日 ${data_date} 的收盘数据`;
      break;
    case "morning_session":
    case "afternoon_session":
      data_policy = `使用当日 ${data_date} 实时数据，数据时刻 ${time.date} ${clock}（北京时间）`;
      break;
    case "lunch_break":
      data_policy = `使用当日 ${data_date} 上午已经产生的数据，数据截至 11:30（北京时间）`;
      break;
    case "post_market":
      data_policy = `使用当日 ${data_date} 收盘数据`;
      break;
  }
  return { kind, label: TRADING_SESSION_LABEL[kind], dataDate: data_date, dataPolicy: data_policy };
}

/**
 * 确定本次刷新对应的完整交易日锚点
 *
 * today 始终取北京时间今天，date 是实际数据交易日，nextTradeDate 是 date 之后的下一交易日。
 * 盘前和非交易日使用上一交易日或最近交易日复盘。
 *
 * :param now: 服务端刷新时刻，按 Asia/Shanghai 读取。
 * :param calendar: 已排序交易日列表，必须覆盖实际数据交易日及其上一交易日。
 * :return: 今天及交易状态、实际数据交易日、前后交易日、本月交易日和交易时段。
 * :raises Error: 交易日历无法确定实际数据交易日或上一交易日时抛出。
 *
 * Sample 输入：``now=new Date('2026-12-07T01:05:00Z'), calendar=['2026-12-03', '2026-12-04', '2026-12-07']``
 * Sample 输出：``{ date: '2026-12-04', previousDate: '2026-12-03', previousTradingDay: true, today: '2026-12-07' }``
 */
export function tradeDateAnchor(now: Date, calendar: TradeDate[]): TradeDateAnchor {
  const time = shanghai(now);
  const trading_session = trading_session_of(now, calendar);
  const date = trading_session.dataDate;
  const previous_date = calendar.filter((item) => item < date).at(-1);
  if (previous_date === undefined) {
    throw new Error(`交易日历缺少 ${date} 之前的上一交易日`);
  }
  const next_trade_date = calendar.find((item) => item > date) ?? null;
  const month = time.date.slice(0, 7);
  return {
    date,
    previousDate: previous_date,
    previousTradingDay: trading_session.kind === "pre_market" || trading_session.kind === "non_trading_day",
    today: time.date,
    todayIsTradingDay: calendar.includes(time.date),
    currentTradeDate: date,
    previousTradeDate: previous_date,
    nextTradeDate: next_trade_date,
    monthTradeDays: calendar.filter((item) => item.startsWith(`${month}-`)),
    tradingSession: trading_session,
  };
}

/**
 * 计算刷新阶段的九项市场分析文字及板块行情位置
 *
 * 前八项由已提供的数据纯计算。第九项通过 review 调用一次模型，review 只能读取前八项文字。
 *
 * :param input: 已预载的市场、指数、行业、板块、股票和交易日数据。
 * :param review: 行情复盘函数，输入前八项文字与是否上一交易日复盘，返回模型正文。
 * :return: 九项分析文字、申万估值文字、板块行情和板块分析所需行情位置。
 * :raises Error: review 抛出的错误原样向上传递。
 */
export async function buildAnalysisData(
  input: MarketAnalysisInput,
  review: (text: MarketAnalysisText, previousTradingDay: boolean) => Promise<string>,
): Promise<MarketAnalysisResult> {
  const anchor = tradeDateAnchor(input.now, input.calendar);
  const strength = industryStrength(input);
  const text: MarketAnalysisText = {
    state: marketState(input),
    rotation: marketRotation(input.indexCandles),
    emotion: marketEmotion(input),
    industryStrength: strength.text,
    industryQuadrant: industryQuadrant(input),
    limitTheme: limitTheme(input),
    unlock: unlockPressure(input, anchor),
    calendar: systemContextOf(input.calendar, input.now),
  };
  const reviewBody = await review(text, anchor.previousTradingDay);
  const title = anchor.previousTradingDay ? "上一交易日复盘" : "当日复盘";
  const time = shanghai(input.now);
  const data: MarketAnalysisData = {
    ...text,
    review: `### ${title}\n${reviewBody}`,
    asOf: `${anchor.date}，${String(time.hour).padStart(2, "0")}:${String(time.minute).padStart(2, "0")} 刷新`,
    today: anchor.today,
    todayIsTradingDay: anchor.todayIsTradingDay,
    currentTradeDate: anchor.currentTradeDate,
    previousTradeDate: anchor.previousTradeDate,
    nextTradeDate: anchor.nextTradeDate,
    monthTradeDays: anchor.monthTradeDays,
  };

  const board = boardMap(input.boardRows);
  const boardQuote: Snapshot["boardQuote"] = new Map();
  const sectorMarket = new Map<SectorName, SectorMarketInput>();
  const level1ByIndustry = new Map<SwCode, SwCode>();
  for (const stock of input.stock.values()) {
    if (!stock.swLevel1Code) {
      continue;
    }
    if (stock.swLevel2Code && !level1ByIndustry.has(stock.swLevel2Code)) {
      level1ByIndustry.set(stock.swLevel2Code, stock.swLevel1Code);
    }
    if (stock.swLevel3Code && !level1ByIndustry.has(stock.swLevel3Code)) {
      level1ByIndustry.set(stock.swLevel3Code, stock.swLevel1Code);
    }
  }
  for (const sector of input.sectorList) {
    const quote = boardForSector(board, sector);
    if (quote) {
      boardQuote.set(sector.name, boardQuoteText(quote));
    }
    let industryStrengthRank: number | null = null;
    for (const [code, sectorNameList] of input.swToSector) {
      if (!sectorNameList.includes(sector.name)) {
        continue;
      }
      const level1 = level1ByIndustry.get(code);
      const rank = strength.industryRank.get(code) ?? (level1 ? strength.industryRank.get(level1) : undefined);
      if (rank !== undefined && (industryStrengthRank === null || rank < industryStrengthRank)) {
        industryStrengthRank = rank;
      }
    }
    sectorMarket.set(sector.name, {
      changePct: quote?.changePct ?? null,
      industryStrengthRank,
    });
  }
  return {
    data,
    rank: strength.rank,
    swMetric: swMetricText(input),
    board,
    boardQuote,
    sectorMarket,
  };
}
