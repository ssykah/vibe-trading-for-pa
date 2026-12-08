// 把模型写的编号与短句填充成前端可以直接渲染的线路参数。
import {
  MOVER_BOUND,
  limitPctOf,
  type ModelProps,
  type WebSource,
  type WireProps,
} from "../shared/answer-catalog.js";
import {
  asNodeId,
  type BoardOhlc,
  type Candle,
  type GraphNode,
  type IndexPoint,
  type NodeId,
  type Snapshot,
  type StockCode,
} from "../shared/model.js";

export class HydrateReject extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HydrateReject";
  }
}

export interface AnswerSource {
  node: Map<NodeId, GraphNode>;
  snapshot: Snapshot;
  candle: (code: StockCode[], day: number) => Promise<Map<StockCode, Candle[]>>;
  web: WebSource[];
}

type Mover = WireProps["MoverBoard"]["strong"][number];

function numText(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined ? "—" : value.toFixed(digits);
}

function pctText(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function indexPointOf(node: GraphNode, snapshot: Snapshot): IndexPoint | null {
  if (node.body.kind !== "index") {
    return null;
  }
  const body = node.body;
  if ("point" in body && body.point) {
    return body.point;
  }
  const rows = "candles" in body && body.candles.length > 0
    ? body.candles
    : snapshot.indexCandles?.get(body.code) ?? [];
  const last = rows.at(-1);
  if (!last) {
    return null;
  }
  return { code: body.code, name: body.name, close: last.close, changePct: last.changePct, closed: true, asOf: last.time };
}

function indexCandlesOf(node: GraphNode, snapshot: Snapshot): Candle[] {
  if (node.body.kind !== "index") {
    return [];
  }
  const body = node.body;
  if ("candles" in body && body.candles.length > 0) {
    return body.candles;
  }
  return snapshot.indexCandles?.get(body.code) ?? [];
}

function boardOf(node: GraphNode, snapshot: Snapshot): BoardOhlc | null {
  if (node.body.kind !== "sector" || !snapshot.board) {
    return null;
  }
  const body = node.body;
  const candidate = [body.name, body.name.replace(/^A股/, ""), ...body.alias];
  for (const name of candidate) {
    const found = snapshot.board.get(name);
    if (found) {
      return found;
    }
  }
  return null;
}

function assertRefs(text: string | undefined, source: AnswerSource): void {
  if (text === undefined) {
    return;
  }
  const web = new Set<string>(source.web.map((item) => item.id));
  for (const match of text.matchAll(/\[\[([^\]]+)\]\]/g)) {
    const id = match[1]!;
    if (!source.node.has(asNodeId(id)) && !web.has(id)) {
      throw new HydrateReject(`编号不在本轮上下文: ${id}`);
    }
  }
}

function moverOf(node: GraphNode, snapshot: Snapshot): Mover | null {
  const body = node.body;
  if (body.kind === "stock") {
    const quote = body.quote;
    if (!quote || quote.missing || quote.price === null || quote.changePct === null) {
      return null;
    }
    const limit = limitPctOf(body.code, quote.st);
    const reached = Math.abs(quote.changePct) >= limit - 0.1;
    return {
      id: node.id,
      name: body.name,
      code: body.code,
      price: quote.price,
      changePct: quote.changePct,
      limit: reached ? (quote.changePct > 0 ? "up" : "down") : null,
    };
  }
  if (body.kind === "index") {
    const point = indexPointOf(node, snapshot);
    if (!point || point.close === null || point.changePct === null) {
      return null;
    }
    return { id: node.id, name: body.name, code: body.code, price: point.close, changePct: point.changePct, limit: null };
  }
  if (body.kind === "sector") {
    const board = boardOf(node, snapshot);
    if (!board || board.close === null || board.changePct === null) {
      return null;
    }
    return { id: node.id, name: body.name, code: "", price: board.close, changePct: board.changePct, limit: null };
  }
  return null;
}

function moverKind(node: GraphNode): "stock" | "index" | "sector" | null {
  const kind = node.body.kind;
  return kind === "stock" || kind === "index" || kind === "sector" ? kind : null;
}

function moverBoardOf(props: ModelProps["MoverBoard"], source: AnswerSource): WireProps["MoverBoard"] {
  const strong: Mover[] = [];
  const notable: Mover[] = [];
  const calm: Mover[] = [];
  const missing: { id: string; name: string }[] = [];
  const bounds = new Set<number>();
  const movers: { mover: Mover; kind: "stock" | "index" | "sector" }[] = [];
  for (const id of props.ids) {
    const node = source.node.get(asNodeId(id));
    if (!node) {
      throw new HydrateReject(`编号不在本轮上下文: ${id}`);
    }
    const kind = moverKind(node);
    if (!kind) {
      throw new HydrateReject(`MoverBoard 不支持该节点类型: ${id}`);
    }
    const mover = moverOf(node, source.snapshot);
    if (!mover) {
      missing.push({ id, name: node.label });
      continue;
    }
    movers.push({ mover, kind });
    bounds.add(MOVER_BOUND[kind].notable);
  }
  movers.sort((left, right) => Math.abs(right.mover.changePct) - Math.abs(left.mover.changePct));
  for (const { mover, kind } of movers) {
    const bound = MOVER_BOUND[kind];
    const abs = Math.abs(mover.changePct);
    if (mover.limit !== null || abs >= bound.strong) {
      strong.push(mover);
    } else if (abs >= bound.notable) {
      notable.push(mover);
    } else {
      calm.push(mover);
    }
  }
  const market = source.node.get(asNodeId("market:CN"));
  const asOf = market?.body.kind === "market" && market.body.snapshot
    ? market.body.snapshot.asOf
    : source.snapshot.generatedAt;
  return {
    title: props.title,
    asOf,
    strong,
    notable,
    calm,
    calmBound: bounds.size === 0 ? MOVER_BOUND.stock.notable : Math.max(...bounds),
    missing,
  };
}

function absolute_change_of(price: number | null, change_pct: number | null): number | null {
  if (price === null || change_pct === null) {
    return null;
  }
  const denominator = 1 + change_pct / 100;
  if (denominator === 0) {
    return null;
  }
  const change = price - price / denominator;
  return Number.isFinite(change) ? Number(change.toFixed(2)) : null;
}

async function stock_ticker_of(props: ModelProps["StockTicker"], source: AnswerSource): Promise<WireProps["StockTicker"]> {
  assertRefs(props.note, source);
  const node = source.node.get(asNodeId(props.nodeId));
  if (!node) {
    throw new HydrateReject(`编号不在本轮上下文: ${props.nodeId}`);
  }
  if (node.body.kind === "stock") {
    const body = node.body;
    const quote = body.quote;
    const rows = (await source.candle([body.code], 20)).get(body.code) ?? [];
    const price = quote?.price ?? null;
    const change_pct = quote?.changePct ?? null;
    return {
      nodeId: props.nodeId,
      symbol: body.code,
      name: body.name,
      price,
      change: absolute_change_of(price, change_pct),
      changePct: change_pct,
      priceUnit: "元",
      asOf: quote?.asOf ?? "",
      series: rows.map((row) => row.close),
      stats: [
        { label: "PE(TTM)", value: quote?.peTtm === null || quote?.peTtm === undefined ? "—" : `${numText(quote.peTtm)} 倍` },
        { label: "换手率", value: quote?.turnoverRate === null || quote?.turnoverRate === undefined ? "—" : `${numText(quote.turnoverRate)}%` },
        { label: "MA20", value: body.factor?.ma20 === null || body.factor?.ma20 === undefined ? "—" : `${numText(body.factor.ma20)} 元` },
        { label: "RSI", value: numText(body.factor?.rsi) },
      ],
      note: props.note,
    };
  }
  if (node.body.kind === "index") {
    const body = node.body;
    const point = indexPointOf(node, source.snapshot);
    const rows = indexCandlesOf(node, source.snapshot).slice(-20);
    const close = rows.map((row) => row.close);
    const amount = rows.at(-1)?.amount ?? null;
    const change_text = (span: number): string => {
      const first = close.at(-span - 1);
      const last = close.at(-1);
      return first === undefined || last === undefined ? "—" : pctText((last / first - 1) * 100);
    };
    const price = point?.close ?? null;
    const change_pct = point?.changePct ?? null;
    return {
      nodeId: props.nodeId,
      symbol: body.code,
      name: body.name,
      price,
      change: absolute_change_of(price, change_pct),
      changePct: change_pct,
      priceUnit: "点",
      asOf: point?.asOf ?? "",
      series: close,
      stats: [
        { label: "5 日", value: change_text(5) },
        { label: "20 日", value: change_text(20) },
        { label: "成交额", value: amount === null ? "—" : `${numText(amount / 1e8)} 亿元` },
        { label: "状态", value: point?.closed ? "已收盘" : "未收盘" },
      ],
      note: props.note,
    };
  }
  throw new HydrateReject(`StockTicker 只支持 stock 与 index: ${props.nodeId}`);
}

/**
 * 把模型选择的指标键展开成线路参数条目
 *
 * breadth 展开为上涨、平盘、下跌三项，其余键各生成一项。
 *
 * :param key: 模型选择的指标键。
 * :param snapshot: 市场快照，包含涨跌家数、成交额与涨跌停家数。
 * :param flow: 市场资金流，包含主力净流入与北向成交额。
 * :return: 线路参数条目列表，每项包含键名、标签、数值与 tone。
 *
 * Sample 输入：``key='breadth'``
 * Sample 输出：``[{key: 'breadthUp', label: '上涨', value: '3048 家', tone: 'positive'}, ...]``
 */
function stat_items_of(
  key: ModelProps["StatGroup"]["keys"][number],
  snapshot: Snapshot["market"],
  flow: Extract<GraphNode["body"], { kind: "market" }>["flow"],
): WireProps["StatGroup"]["items"] {
  const market = snapshot;
  const tone_of = (value: number | null): "default" | "positive" | "negative" => value === null ? "default" : value > 0 ? "positive" : value < 0 ? "negative" : "default";
  switch (key) {
    case "breadth": {
      const up = market?.snapshot?.up ?? 0;
      const flat = market?.snapshot?.flat ?? 0;
      const down = market?.snapshot?.down ?? 0;
      return [
        { key: "breadthUp", label: "上涨", value: `${up} 家`, tone: "positive" },
        { key: "breadthFlat", label: "平盘", value: `${flat} 家`, tone: "default" },
        { key: "breadthDown", label: "下跌", value: `${down} 家`, tone: "negative" },
      ];
    }
    case "turnover":
      return [{ key, label: "两市成交额", value: market?.snapshot?.turnover ?? "—", tone: "default" }];
    case "limitUp":
      return [{ key, label: "涨停", value: `${market?.snapshot?.limitUp ?? 0} 家`, tone: "default" }];
    case "limitDown":
      return [{ key, label: "跌停", value: `${market?.snapshot?.limitDown ?? 0} 家`, tone: "default" }];
    case "limitBreak":
      return [{ key, label: "炸板", value: `${market?.snapshot?.limitBreak ?? 0} 家`, tone: "default" }];
    case "mainNet": {
      const value = flow?.mainNet ?? null;
      return [{ key, label: "主力净流入", value: value === null ? "—" : `${(value / 1e8).toFixed(1)} 亿元`, tone: tone_of(value) }];
    }
    case "north":
      return [{ key, label: "北向成交额", value: flow?.northAmount ?? "—", tone: "default" }];
  }
}

function stat_group_of(props: ModelProps["StatGroup"], source: AnswerSource): WireProps["StatGroup"] {
  const node = source.node.get(asNodeId("market:CN"));
  if (!node || node.body.kind !== "market") {
    throw new HydrateReject("market:CN 不在本轮上下文");
  }
  const body = node.body;
  return {
    asOf: body.snapshot?.asOf ?? "",
    items: props.keys.flatMap((key) => stat_items_of(key, source.snapshot.market, body.flow)),
  };
}

function dataTableOf(props: ModelProps["DataTable"], source: AnswerSource): WireProps["DataTable"] {
  const keys = props.columns.map((column) => column.key);
  for (const row of props.rows) {
    for (const key of keys) {
      if (!(key in row)) {
        throw new HydrateReject(`DataTable 行缺少列 ${key}`);
      }
    }
    for (const column of props.columns) {
      if (column.format !== "text" && typeof row[column.key] !== "number") {
        throw new HydrateReject(`DataTable 列 ${column.key} 需要数字`);
      }
      if (column.format === "text") {
        assertRefs(String(row[column.key]), source);
      }
    }
  }
  return props;
}

async function line_chart_of(props: ModelProps["LineChart"], source: AnswerSource): Promise<WireProps["LineChart"]> {
  const groups: WireProps["LineChart"]["data"][] = [];
  for (const id of props.ids) {
    const node = source.node.get(asNodeId(id));
    if (!node) {
      throw new HydrateReject(`编号不在本轮上下文: ${id}`);
    }
    if (node.body.kind === "stock") {
      const series_name = node.body.name;
      const rows = (await source.candle([node.body.code], props.days)).get(node.body.code) ?? [];
      groups.push(rows.map((row) => ({ x: row.time, y: row.close, series: series_name })));
      continue;
    }
    if (node.body.kind === "index") {
      const series_name = node.body.name;
      const rows = indexCandlesOf(node, source.snapshot).slice(-props.days);
      groups.push(rows.map((row) => ({ x: row.time, y: row.close, series: series_name })));
      continue;
    }
    throw new HydrateReject(`LineChart 只支持 stock 与 index: ${id}`);
  }
  if (groups.some((group) => group.length === 0)) {
    throw new HydrateReject("LineChart 缺少日 K");
  }
  const common = { title: props.title, subtitle: `${props.days} 个交易日`, height: 220, curve: true };
  if (groups.length === 1) {
    const first_node = source.node.get(asNodeId(props.ids[0]!));
    const unit = first_node?.body.kind === "index" ? "点" : "元";
    return { ...common, format: "number", unit, data: groups[0]! };
  }
  return {
    ...common,
    format: "percent",
    unit: "%",
    data: groups.flatMap((group) => {
      const first = group[0]!.y;
      return group.map((item) => ({ ...item, y: Math.round((item.y / first - 1) * 10000) / 100 }));
    }),
  };
}

function newsListOf(props: ModelProps["NewsList"], source: AnswerSource): WireProps["NewsList"] {
  const items = props.items.map((item) => {
    assertRefs(item.take, source);
    const node = source.node.get(asNodeId(item.id));
    if (!node || node.body.kind !== "news") {
      throw new HydrateReject(`新闻编号不在本轮上下文: ${item.id}`);
    }
    return {
      id: item.id,
      title: node.body.title,
      source: node.body.source,
      publishedAt: node.body.publishedAt,
      score: node.body.score,
      url: node.body.url,
      take: item.take,
    };
  });
  items.sort((left, right) => right.score - left.score);
  return { title: props.title, items };
}

function insightCardOf(props: ModelProps["InsightCard"], source: AnswerSource): WireProps["InsightCard"] {
  const titleLimit = props.level === "minor" ? 30 : 20;
  if (props.title.length > titleLimit) {
    throw new HydrateReject(`InsightCard 标题超过 ${titleLimit} 字`);
  }
  if (props.level === "minor") {
    if (props.text !== undefined && props.text !== "") {
      throw new HydrateReject("minor 观点卡不写正文");
    }
    return { level: props.level, title: props.title };
  }
  if (!props.text || props.text.length > 60) {
    throw new HydrateReject("InsightCard 正文缺失或超过 60 字");
  }
  if (!/\[\[[^\]]+\]\]/.test(props.text)) {
    throw new HydrateReject("InsightCard 正文缺少编号");
  }
  assertRefs(props.text, source);
  return props;
}

function expandChoiceOf(props: ModelProps["ExpandChoice"]): WireProps["ExpandChoice"] {
  if (!props.intro.startsWith("我将从下面几个方向展开分析")) {
    throw new HydrateReject("ExpandChoice intro 格式不符");
  }
  if (props.intro.length > 40) {
    throw new HydrateReject("ExpandChoice intro 超过 40 字");
  }
  for (const option of props.options) {
    if (option.label.length > 16) {
      throw new HydrateReject("ExpandChoice label 超过 16 字");
    }
    if (option.query.length > 30) {
      throw new HydrateReject("ExpandChoice query 超过 30 字");
    }
  }
  return props;
}

function followUpOf(props: ModelProps["FollowUp"]): WireProps["FollowUp"] {
  for (const item of props.items) {
    if (item.length > 24) {
      throw new HydrateReject("FollowUp 问题超过 24 字");
    }
  }
  return props;
}

export const HYDRATE: { [K in keyof ModelProps]: (props: ModelProps[K], source: AnswerSource) => Promise<WireProps[K]> } = {
  MoverBoard: async (props, source) => moverBoardOf(props, source),
  StockTicker: async (props, source) => stock_ticker_of(props, source),
  StatGroup: async (props, source) => stat_group_of(props, source),
  DataTable: async (props, source) => dataTableOf(props, source),
  LineChart: async (props, source) => line_chart_of(props, source),
  NewsList: async (props, source) => newsListOf(props, source),
  InsightCard: async (props, source) => insightCardOf(props, source),
  ExpandChoice: async (props) => expandChoiceOf(props),
  FollowUp: async (props) => followUpOf(props),
};
