// 卡片化回答的组件目录。模型参数、线路参数、区域归属与提示词说明只在这里定义一次。
import { z } from "zod";
import type { NodeId } from "./model.js";

export const ANSWER_CATALOG_ID = "https://ft-pa-sub.local/catalogs/answer/v1/catalog.json";
export const BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json";

export type AnswerComponent =
  | "MoverBoard" | "StockTicker" | "StatGroup" | "DataTable" | "LineChart"
  | "NewsList" | "InsightCard" | "ExpandChoice" | "FollowUp";

export type AnswerZone = "evidence" | "conclusion" | "guide";
export type TurnMode = "ask" | "expand";

export const STAT_KEYS = ["breadth", "turnover", "limitUp", "limitDown", "limitBreak", "mainNet", "north"] as const;
export type StatKey = typeof STAT_KEYS[number];

// breadth 在服务端展开为上涨、平盘、下跌三项，线路参数使用独立键名
export const STAT_WIRE_KEYS = [...STAT_KEYS, "breadthUp", "breadthFlat", "breadthDown"] as const;
export type StatWireKey = typeof STAT_WIRE_KEYS[number];

export const INSIGHT_LEVELS = ["major", "normal", "minor"] as const;
export type InsightLevel = typeof INSIGHT_LEVELS[number];

export const TABLE_FORMATS = ["text", "pct", "num"] as const;
export type TableFormat = typeof TABLE_FORMATS[number];

export const MoverSchema = z.object({
  id: z.string(),
  name: z.string(),
  code: z.string(),
  price: z.number().nullable(),
  changePct: z.number(),
  limit: z.enum(["up", "down"]).nullable(),
});

export const MoverBoardModel = z.object({
  title: z.string().describe("标题，不超过 12 字"),
  ids: z.array(z.string()).min(1).max(40).describe("1 到 40 个 stock、index 或 sector 节点编号，逐字照抄上下文中的编号"),
});

export const MoverBoardWire = z.object({
  title: z.string(),
  asOf: z.string(),
  strong: z.array(MoverSchema),
  notable: z.array(MoverSchema),
  calm: z.array(MoverSchema),
  calmBound: z.number(),
  missing: z.array(z.object({ id: z.string(), name: z.string() })),
});

export const StockTickerModel = z.object({
  nodeId: z.string().describe("stock 或 index 节点编号"),
  note: z.string().optional().describe("一句点评，不超过 30 字，可以带 [[编号]]"),
});

export const StockTickerWire = z.object({
  nodeId: z.string(),
  symbol: z.string(),
  name: z.string(),
  price: z.number().nullable(),
  change: z.number().nullable(),
  changePct: z.number().nullable(),
  priceUnit: z.enum(["元", "点"]),
  asOf: z.string(),
  series: z.array(z.number()),
  stats: z.array(z.object({ label: z.string(), value: z.string() })),
  note: z.string().optional(),
});

export const StatGroupModel = z.object({
  keys: z.array(z.enum(STAT_KEYS)).min(2).max(6).describe("从 breadth、turnover、limitUp、limitDown、limitBreak、mainNet、north 中选 2 到 6 个"),
});

export const StatGroupWire = z.object({
  asOf: z.string(),
  items: z.array(z.object({
    key: z.enum(STAT_WIRE_KEYS),
    label: z.string(),
    value: z.string(),
    delta: z.string().optional(),
    trend: z.enum(["up", "down", "flat"]).optional(),
    tone: z.enum(["default", "positive", "negative"]),
  })),
});

export const DataTableModel = z.object({
  title: z.string().describe("标题"),
  columns: z.array(z.object({
    key: z.string(),
    label: z.string(),
    format: z.enum(TABLE_FORMATS),
  })).min(2).max(5).describe("2 到 5 列，format 为 text、pct 或 num"),
  rows: z.array(z.record(z.string(), z.union([z.string(), z.number()]))).min(1).max(12)
    .describe("1 到 12 行，键与列的 key 对应；text 列可以带 [[编号]]"),
});

export const DataTableWire = DataTableModel;

export const LineChartModel = z.object({
  title: z.string().describe("标题"),
  ids: z.array(z.string()).min(1).max(3).describe("1 到 3 个 stock 或 index 节点编号"),
  days: z.union([z.literal(20), z.literal(60)]).describe("区间长度，20 或 60 个交易日"),
});

export const LineChartWire = z.object({
  title: z.string(),
  subtitle: z.string().optional(),
  height: z.number().optional(),
  format: z.enum(["number", "percent"]),
  unit: z.enum(["元", "点", "%"]).optional(),
  data: z.array(z.object({ x: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), y: z.number(), series: z.string() })),
  curve: z.boolean().optional(),
  highlight: z.string().optional(),
});

export const NewsListModel = z.object({
  title: z.string().describe("标题"),
  items: z.array(z.object({
    id: z.string(),
    take: z.string().optional(),
  })).min(1).max(8).describe("1 到 8 条新闻，id 为 news 节点编号，take 为一句不超过 30 字的看法，可省略"),
});

export const NewsListWire = z.object({
  title: z.string(),
  items: z.array(z.object({
    id: z.string(),
    title: z.string(),
    source: z.string(),
    publishedAt: z.string(),
    score: z.number(),
    url: z.string(),
    take: z.string().optional(),
  })),
});

export const InsightCardModel = z.object({
  level: z.enum(INSIGHT_LEVELS).describe("重要程度，major 最重要，minor 只写标题"),
  title: z.string().describe("major 与 normal 不超过 20 字，minor 不超过 30 字"),
  text: z.string().optional().describe("正文不超过 60 字，必须带至少一个 [[编号]]；minor 省略正文"),
});

export const InsightCardWire = InsightCardModel;

export const ExpandChoiceModel = z.object({
  intro: z.string().describe("一句话，固定以「我将从下面几个方向展开分析」开头，不超过 40 字"),
  options: z.array(z.object({
    label: z.string(),
    query: z.string(),
  })).min(2).max(4).describe("2 到 4 个方向；label 不超过 16 字，query 不超过 30 字，是联网搜索关键词"),
});

export const ExpandChoiceWire = ExpandChoiceModel;

export const FollowUpModel = z.object({
  items: z.array(z.string()).min(1).max(3).describe("1 到 3 个具体问题，每个不超过 24 字"),
});

export const FollowUpWire = FollowUpModel;

export interface ComponentSpec<Model, Wire> {
  zone: AnswerZone;
  description: string;
  model: z.ZodType<Model>;
  wire: z.ZodType<Wire>;
}

export interface ModelProps {
  MoverBoard: z.infer<typeof MoverBoardModel>;
  StockTicker: z.infer<typeof StockTickerModel>;
  StatGroup: z.infer<typeof StatGroupModel>;
  DataTable: z.infer<typeof DataTableModel>;
  LineChart: z.infer<typeof LineChartModel>;
  NewsList: z.infer<typeof NewsListModel>;
  InsightCard: z.infer<typeof InsightCardModel>;
  ExpandChoice: z.infer<typeof ExpandChoiceModel>;
  FollowUp: z.infer<typeof FollowUpModel>;
}

export interface WireProps {
  MoverBoard: z.infer<typeof MoverBoardWire>;
  StockTicker: z.infer<typeof StockTickerWire>;
  StatGroup: z.infer<typeof StatGroupWire>;
  DataTable: z.infer<typeof DataTableWire>;
  LineChart: z.infer<typeof LineChartWire>;
  NewsList: z.infer<typeof NewsListWire>;
  InsightCard: z.infer<typeof InsightCardWire>;
  ExpandChoice: z.infer<typeof ExpandChoiceWire>;
  FollowUp: z.infer<typeof FollowUpWire>;
}

export const ANSWER_CATALOG: { [K in AnswerComponent]: ComponentSpec<ModelProps[K], WireProps[K]> } = {
  MoverBoard: {
    zone: "evidence",
    description: "报一组股票、指数或板块的涨跌。只写节点编号，价格、涨跌幅、排序与分档由系统填充。",
    model: MoverBoardModel,
    wire: MoverBoardWire,
  },
  StockTicker: {
    zone: "evidence",
    description: "单只股票或指数的详细行情。只写节点编号与可选点评，数值由系统填充。",
    model: StockTickerModel,
    wire: StockTickerWire,
  },
  StatGroup: {
    zone: "evidence",
    description: "大盘概况指标组。只写指标键，数值由系统填充。",
    model: StatGroupModel,
    wire: StatGroupWire,
  },
  DataTable: {
    zone: "evidence",
    description: "罗列几项内容并且每项有多个属性时使用。数字必须来自上下文。",
    model: DataTableModel,
    wire: DataTableWire,
  },
  LineChart: {
    zone: "evidence",
    description: "走势或几条走势的对比。只写节点编号与区间长度，日 K 由系统填充。",
    model: LineChartModel,
    wire: LineChartWire,
  },
  NewsList: {
    zone: "evidence",
    description: "新闻列表。只写新闻节点编号与可选看法，标题、来源、评分由系统填充。",
    model: NewsListModel,
    wire: NewsListWire,
  },
  InsightCard: {
    zone: "conclusion",
    description: "判断与建议。最重要的 1 到 2 个结论用 major，一般结论用 normal，补充信息用 minor 并且只写标题。",
    model: InsightCardModel,
    wire: InsightCardWire,
  },
  ExpandChoice: {
    zone: "guide",
    description: "上下文不足时给出 2 到 4 个展开方向，用户选择后联网搜索再分析。",
    model: ExpandChoiceModel,
    wire: ExpandChoiceWire,
  },
  FollowUp: {
    zone: "guide",
    description: "回答末尾推荐 1 到 3 个具体问题，引导用户继续提问。",
    model: FollowUpModel,
    wire: FollowUpWire,
  },
};

export interface ZoneLimit {
  evidence: number;
  conclusion: number;
  major: number;
  expandChoice: number;
  followUp: number;
}

export const ZONE_LIMIT: Record<TurnMode, ZoneLimit> = {
  ask: { evidence: 3, conclusion: 4, major: 2, expandChoice: 1, followUp: 1 },
  expand: { evidence: 6, conclusion: 6, major: 2, expandChoice: 0, followUp: 1 },
};

export type WireCard = { [K in AnswerComponent]: { component: K; props: WireProps[K] } }[AnswerComponent];

export type AnswerPart =
  | { type: "text"; text: string }
  | { type: "card"; surfaceId: string; card: WireCard }
  | { type: "reject"; reason: string };

export type WebId = `web:${number}`;

export interface WebSource {
  id: WebId;
  title: string;
  source: string;
  url: string;
  publishedAt: string;
  summary: string;
}

export const MOVER_BOUND = {
  stock: { strong: 5, notable: 2 },
  index: { strong: 2, notable: 1 },
  sector: { strong: 3, notable: 1.5 },
} as const;

/**
 * 按股票代码与 ST 标记推算涨跌停幅度
 *
 * ST 股票为 5%，科创板与创业板为 20%，北交所为 30%，其余为 10%。
 *
 * :param code: 股票代码，可以带市场后缀。
 * :param st: 是否为 ST 股票。
 * :return: 涨跌停幅度，单位为百分点。
 */
export function limitPctOf(code: string, st: boolean): number {
  if (st) {
    return 5;
  }
  const bare = code.split(".")[0] ?? code;
  if (bare.startsWith("688") || bare.startsWith("300") || bare.startsWith("301")) {
    return 20;
  }
  if (/^(43|83|87|92)/.test(bare)) {
    return 30;
  }
  return 10;
}

const LEVEL_ORDER: Record<InsightLevel, number> = { major: 0, normal: 1, minor: 2 };

/**
 * 把回答部件分到引言、论据、结论、引导四个区域
 *
 * 文本部件进入其前一个卡片所在的区域，第一个卡片之前的文本进入引言。
 * 结论区按 major、normal、minor 稳定排序。拒绝部件不进入任何区域。
 *
 * :param parts: 按模型书写顺序排列的回答部件。
 * :return: 四个区域的部件列表。
 */
export function layoutOf(parts: AnswerPart[]): Record<"lead" | AnswerZone, AnswerPart[]> {
  const zones: Record<"lead" | AnswerZone, AnswerPart[]> = { lead: [], evidence: [], conclusion: [], guide: [] };
  let current: "lead" | AnswerZone = "lead";
  for (const part of parts) {
    if (part.type === "reject") {
      continue;
    }
    if (part.type === "text") {
      zones[current].push(part);
      continue;
    }
    const zone = ANSWER_CATALOG[part.card.component].zone;
    zones[zone].push(part);
    current = zone;
  }
  zones.conclusion = [...zones.conclusion].sort((left, right) => {
    const left_level = left.type === "card" && left.card.component === "InsightCard" ? LEVEL_ORDER[left.card.props.level] : 0;
    const right_level = right.type === "card" && right.card.component === "InsightCard" ? LEVEL_ORDER[right.card.props.level] : 0;
    return left_level - right_level;
  });
  return zones;
}

/**
 * 把组件目录转成 A2UI catalog 文档
 *
 * 每个组件的模型参数用 zod 4 转成 JSON Schema，并在属性前加上 component 常量。
 * 组件说明汇总为 catalog 的 instructions，进入模型提示词。
 *
 * :return: 可以被 Catalog.fromJson 读取的 catalog 文档。
 */
export function catalogDocOf(): Record<string, unknown> {
  const components = Object.fromEntries((Object.keys(ANSWER_CATALOG) as AnswerComponent[]).map((name) => {
    const spec = ANSWER_CATALOG[name];
    const schema = z.toJSONSchema(spec.model, { io: "input" }) as Record<string, unknown>;
    const properties = schema.properties as Record<string, unknown>;
    const required = (schema.required ?? []) as string[];
    return [name, {
      ...schema,
      properties: { component: { const: name }, ...properties },
      required: ["component", ...required],
    }];
  }));
  const instructions = [
    "## 线索墙回答组件",
    "",
    ...(Object.keys(ANSWER_CATALOG) as AnswerComponent[]).map((name) => `- ${name}：${ANSWER_CATALOG[name].description}`),
    "",
    "每个 <a2ui> 块只放一个组件，surface 编号从 a1 起递增。",
    "MoverBoard、StockTicker、StatGroup、LineChart、NewsList 只写节点编号，不写价格与涨跌幅。",
    "编号只能使用上下文中出现过的编号，逐字照抄，包括有无市场后缀。",
  ].join("\n");
  return {
    catalogId: ANSWER_CATALOG_ID,
    protocolVersion: "1.0",
    components,
    instructions,
  };
}

/**
 * 从 A2UI 根组件里取出线路参数
 *
 * 去掉 component 与 @catalogId 两个协议字段，其余属性按组件名对应的线路 schema 解析。
 *
 * :param component: 根组件的组件名。
 * :param props: 根组件的全部属性。
 * :return: 解析后的线路参数。
 * :raises z.ZodError: 属性不符合线路 schema 时抛出。
 */
export function wireOf(component: AnswerComponent, props: Record<string, unknown>): WireProps[AnswerComponent] {
  const { component: _component, "@catalogId": _catalog, ...rest } = props;
  return ANSWER_CATALOG[component].wire.parse(rest) as WireProps[AnswerComponent];
}

export type { NodeId };
