# 线索墙扩充开发文档

本文档面向在此代码库上实现 `docs/clue-wall-data.md` 所规划功能的工程师。阅读本文档前先通读 `clue-wall-data.md`，它是数据层的设计规范；本文档只描述实现路径、文件改动、函数签名与测试要求。

每个阶段以一次可运行的检验收尾，才能开始下一个阶段。

---

## 阶段一：类型层扩充

**目标**：让编译器知道新节点和新接口形状，不改任何业务逻辑。

### 改动文件

**`src/shared/model.ts`**

`NodeKind` 包含五个市场与事件相关变体：

```ts
| "market" | "unlock" | "index" | "event" | "rank"
```

`NodeBody` 包含对应变体（字段参照数据清单，待接口文档确认后填写 nullable 字段）：

```ts
interface MarketBody { kind: "market"; snapshot: MarketSnapshot | null; flow: MarketFlow | null; emotion: MarketEmotion | null; hotList: HotItem[] | null; analysis: MarketAnalysis | null; unlock: UnlockSummary | null; calendar: TradeCalendar | null; }
interface UnlockBody { kind: "unlock"; text: string; }
interface IndexBody  { kind: "index"; code: string; name: string; candles: Candle[] }
interface EventBody  { kind: "event"; stock: StockCode; unlock: UnlockBatch[] | null; comment: StockComment | null; limitBrief: string | null; limitAttribution: string | null; }
interface RankBody   { kind: "rank"; swCode: SwCode; members: RankMember[] }
```

`KnowledgeGraph` 增加 `systemContext: string`，`mergeCapture` 原样保留该字段。`MarketAnalysisData.calendar` 与现有交易日字段继续作为生成文本的数据来源。

`EdgeKind` 增加：

```ts
| "attach" | "correlate"
```

`ContextSelection` 增加：

```ts
section?: string[];
```

`RenderedContext` 的 `digest` 增加：

```ts
degraded: { batch: number; over: boolean };
```

`Snapshot` 增加：

```ts
market: MarketData | null;
indexCandles: Map<string, Candle[]>;
swMetric: Map<SwCode, SwMetric>;
board: Map<string, BoardOhlc>;
calendar: TradeDate[] | null;
analysisData: MarketAnalysisData;
```

`RenderLimit` 与常量放在 `src/shared/model.ts`（供前后端共用）：

```ts
export interface RenderLimit {
  exclude: NodeKind[];
  candleDay: number;
  newsPerSector: number;
  indexSummaryOnly: boolean;
  factorBrief: boolean;
  dropCorrelate: boolean;
}

export const LIMIT_FULL: RenderLimit = {
  exclude: [], candleDay: 10, newsPerSector: 3,
  indexSummaryOnly: false, factorBrief: false, dropCorrelate: false,
};

export const DEGRADE_STEP: RenderLimit[] = [
  { ...LIMIT_FULL, exclude: ["rank"], factorBrief: true, dropCorrelate: true },
  { ...LIMIT_FULL, exclude: ["rank", "event"], candleDay: 5, indexSummaryOnly: true, factorBrief: true, dropCorrelate: true },
  { ...LIMIT_FULL, exclude: ["rank", "event"], candleDay: 5, indexSummaryOnly: true, factorBrief: true, dropCorrelate: true, newsPerSector: 1 },
];
```

`Capture` 增加：

```ts
correlate: NodeId[];
```

**`src/shared/context.ts`**

`litOf` 签名增加可选末参数：

```ts
export function litOf(
  node: GraphNode[],
  captured: Map<NodeId, StockCode[]>,
  selection: ContextSelection,
  dropCorrelate?: NodeId[],
): Map<NodeId, LitReason[]>
```

当 `dropCorrelate` 非空时，先从候选节点集合中剔除这些编号，再走原有判定。

新增：

```ts
export function degrade_of(
  render: (limit: RenderLimit) => RenderedContext,
  budget: number,
): { doc: RenderedContext; batch: number; over: boolean }
```

按 `LIMIT_FULL` 与 `DEGRADE_STEP` 的四档依次尝试，第一次 `doc.digest.char <= budget` 时返回；四档均超限时返回最后一档并置 `over: true`。

### 检验

```sh
npm run typecheck
```

类型检查通过，零错误，才继续。

---

## 阶段二：接口文档核对

**目标**：确认四个待核对接口的参数与返回字段，再动代码。

打开 FTShare 文档站：`https://market.ft.tech/gateway/doc`

| 接口 | 需要确认的字段 |
|---|---|
| `/api/v1/market/data/stock-correlation-topk` | 请求参数（股票代码列表或单只），`k` 的范围，返回是否含相关系数值，是否可批量 |
| `/api/v3/market/data/limit-up-reports/attribution` | 参数是股票代码还是交易日，返回结构（是否含 Markdown 段落），是否按票聚合 |
| `/api/v1/market/data/kline-pattern` | 请求单只还是批量，返回的标注标签集合，是否有空值格式 |
| `/api/v1/market/data/trade-calendar` | 能否一次取一个月，`start`/`end` 参数格式，返回字段名 |

以上字段确定后，补全阶段一中标注了 `待接口文档确认` 的类型字段，并在本文档此处记录每个接口的实际参数格式与返回结构示例。

**此阶段不产生 commit，确认完毕后直接进入阶段三。**

---

## 阶段三：FTShare 取数方法

**目标**：在 `src/server/source/ftshare.ts` 新增 18 个取数方法，不触碰 `pipeline.ts`。

### 设计说明

现有 `FtshareClient` 已有节流（`minIntervalMs: 200`, `concurrency: 4`）和统一的错误处理（非 200 直接失败）。新方法沿用相同模式。

每个方法必须有 reST 风格 docstring，包含 `:param`、`:return:`、`Sample 输入`、`Sample 输出`。

新增方法清单（方法名、接口路径、批量能力）：

| 方法名 | 路径 | 备注 |
|---|---|---|
| `getMarketSnapshot` | `/api/v1/market/data/daec/market/snapshot` | 无参数 |
| `getDapanFlow` | `/api/v1/market/data/eastmoney-dapan-flow` | 无参数 |
| `getLimitList` | `/api/v1/market/data/limit-list` | 无参数 |
| `getNorthbound` | `/api/v1/market/data/northbound` | 无参数 |
| `getThsHotList` | `/api/v1/market/data/ths-hot-list` | 无参数 |
| `getIndexCandles` | `/api/v1/market/data/index-candlesticks` | 多指数 |
| `getSwMetrics` | `/api/v1/market/data/sw-industry/daily-metrics` | 全量 |
| `getSwQuotes` | `/api/v1/market/data/sw-index/daily-quotes` | 全量 |
| `getBoardOhlc` | `/api/v1/market/data/eastmoney-board-daily-ohlc` | 全量 |
| `getStockFactor` | `/api/v2/market/data/stock-factor` | 每批 10 只 |
| `getKlinePattern` | `/api/v1/market/data/kline-pattern` | 待文档确认 |
| `getStockUnlock` | `/api/v1/market/data/unlock/stock_unlock` | 单只 |
| `getStockComment` | `/api/v1/market/data/stock-comment/{type}` | 单只，type 为 score/focus/desire/org-participate |
| `getLimitBriefs` | `/api/v3/market/data/limit-up-reports/briefs` | 交易日 |
| `getLimitAttribution` | `/api/v3/market/data/limit-up-reports/attribution` | 待文档确认 |
| `getCorrelationTopk` | `/api/v1/market/data/stock-correlation-topk` | 待文档确认 |
| `getTradeCalendar` | `/api/v1/market/data/trade-calendar` | 月份 |
| `getStockSnapshots` | 复用现有 `listStockFilter` | 已有，只需确认 `page_size` 覆盖 |

`getStockFactor` 在每批 10 只之间须让出令牌 2 秒，在方法内部用 `setTimeout` 实现，不改外层调用方。

### 检验

```sh
npm run typecheck
npm test
```

现有测试不应因纯增接口而失败。

---

## 阶段四：快照扩充与刷新流程

**目标**：`pipeline.ts` 在构建 `Snapshot` 时预载 market、index、sw、sector、calendar 数据，并计算刷新阶段的分析数据。

### 设计说明

`buildSnapshot` 是 `pipeline.ts` 的核心函数，当前已串联板块情报流程。扩充在现有步骤 1（并行拉取基础数据）和步骤 7（构建 `Snapshot`）处增加字段，不改板块情报的串联逻辑。

新步骤插入顺序（附加到现有步骤 1 的并行组）：

```
并行拉取：
  - 现有：板块列表、股票列表、申万行业日期与行业数据
  - 新增：getIndexCandles、getSwMetrics、getSwQuotes、getBoardOhlc、getTradeCalendar
  - 新增：getMarketSnapshot（实时，不进 Snapshot，每次 contextOf 单独取）
```

注意：`market` 段的五类实时数据（快照、资金流、涨跌停池、北向、热榜）TTL 60 秒，放进 `QuoteCache` 而不放进 `Snapshot`，原因是 `Snapshot` 生成后不可变，实时数据需要在每次 `/api/context` 调用时单独取。

**`QuoteCache` 泛化**（`src/server/quote.ts`）：

当前 `QuoteCache` 只服务于日 K。需要扩展为按「缓存键 + TTL + 批量 loader」工作的通用缓存，使市场实时数据、个股快照、千股千评、解禁、相关性等按需数据都能使用同一套 TTL 机制。

设计形式：

```ts
class TypedCache<K, V> {
  constructor(
    private loader: (keys: K[]) => Promise<Map<K, V>>,
    private ttlMs: number,
  ) {}
  async get(keys: K[]): Promise<Map<K, V>> { ... }
}
```

原有 `QuoteCache` 保留公共接口不变，内部改为使用 `TypedCache`，外部调用方无需改动。

**刷新阶段分析数据**（`src/server/analysis.ts`，新文件）：

从 `Snapshot` 中的 market、sw、index 数据计算以下 9 项，结果写入 `Snapshot.analysisData`：

| 分析项 | 输入字段 | 输出类型 |
|---|---|---|
| 市场状态 | 成交额、主力净流入历史、上涨家数 | `string`（已格式化文字） |
| 风格轮动 | 大盘/小盘 1/5/20 日收益差 | `string` |
| 涨停情绪 | 炸板率、溢价、晋级率、最高连板 | `string` |
| 行业当日强弱 | 全量股票按申万分组，取前后各 10 | `string` |
| 行业趋势与估值象限 | sw 20 日涨幅与估值分位 | `string` |
| 涨停主线 | 涨停股按申万二级与板块计数 | `string` |
| 解禁压力 | event 解禁原始数据汇总，未来 4 周按周 | `string`（unlock 子节点，默认熄灭） |
| 交易日锚点 | 交易日历与当前时刻 | `string`（systemContext，始终渲染） |
| 行情复盘 | 一次模型调用，输入只用已算出的数字 | `string` |

行情复盘是唯一需要模型调用的分析项，使用 `llm.analysisModel`，输入只含前 8 项已格式化的文字，不引用原始数字。06:00 刷新属于上一交易日，复盘标题写「上一交易日复盘」。

注意：板块影响分析的输入需同步增加板块当日涨跌幅与行业强弱排名，让 `analyzeSector` 能在分析中引用行情位置，改动在 `llm.ts` 的 `analyzeSector` 提示词里。

### 检验

```sh
npm run typecheck
npm test
```

`test/graph.test.ts` 和 `test/context.test.ts` 使用内存快照，需要更新 fixture 以包含新字段（提供合理默认值）。测试通过后才继续。

---

## 阶段五：线索墙图构建

**目标**：`graphOf` 把新节点写入全量线索墙，`captureOf` 生成 event、rank 节点与 correlate 边。

### `src/server/graph.ts` 改动

`graphOf` 新增节点构建逻辑（顺序在现有板块节点之后）：

1. 从 `snapshot.market`（如存在）构建唯一的 `market` 节点，`id` 为 `market:CN`。
2. 从 `snapshot.indexCandles` 为每个指数构建 `index` 节点。
3. 从 `snapshot.sw` 对应的 `swMetric` 为每个申万行业补充估值字段（写入现有 `sw` 节点，不新建节点类型）。
4. 从 `snapshot.board` 为现有板块节点补充行情字段（同上，写入现有 `sector` 节点）。
5. 为每个申万行业构建 `rank` 节点，`id` 为 `rank:<SwCode>`，通过 `attach` 边连接对应 `sw` 节点。
6. 从市场分析构建 `unlock:CN`，正文取解禁压力，文本缺失时省略该节点。
7. `market` 节点通过 `attach` 边连接各 `index` 节点与 `unlock:CN`。
8. `graphOf` 使用 `systemContextOf(snapshot.calendar ?? [], new Date(snapshot.generatedAt))` 写入 `KnowledgeGraph.systemContext`。

`attach` 边的语义：宿主节点计 0 跳，三跳捕获不经 `attach` 边向外延伸（防止 market 节点把整张图都捕获进去）。这需要在 `capture_within_hop` 里识别 `attach` 边并阻断向外遍历（只允许宿主→附属，不允许附属→宿主扩散）。

### `src/server/match.ts` 改动

`captureOf` 在三跳捕获完成后，额外执行：

1. **event 节点**：对捕获到的每只股票，从 QuoteCache 取解禁、千股千评、涨停简报与归因数据，建立 `event` 节点，`id` 为 `event:<StockCode>`，通过 `attach` 边连接对应股票节点。
2. **correlate 边**：从 QuoteCache 取相关性 Top-K，对每只自选股最多建 5 条 `correlate` 边，邻居节点为 `stock` 类型，编号为 `stock:<code>`。将这些邻居的编号写入 `Capture.correlate`。
3. **rank 节点**：对捕获到的申万行业，确认 `graph` 中已有对应 `rank` 节点（`graphOf` 已建），不重复构建。

`captureOf` 返回类型不变，只是 `capture.correlate` 从空数组变为实际内容。

### 检验

```sh
npm test -- --reporter=verbose test/graph.test.ts test/context.test.ts
```

---

## 阶段六：渲染层

**目标**：`renderContext` 能渲染新节点，支持 `RenderLimit` 参数。

### `src/server/render.ts` 改动

`renderContext` 签名增加可选末参数：

```ts
export function renderContext(
  graph: KnowledgeGraph,
  lit: Map<NodeId, LitReason[]>,
  candle: Candle[],
  limit?: RenderLimit,
  section?: string[],
  systemContext?: string,
): RenderedContext
```

缺省等同 `LIMIT_FULL`。

市场节点、附属节点与独立上下文按以下规则渲染：

| 项目 | 渲染说明 |
|---|---|
| `market` | 分段渲染快照、资金流、情绪、热榜、市场状态、风格轮动、涨停情绪、行业强弱、行业象限、涨停主线与行情复盘 |
| `unlock` | 点亮后渲染解禁压力正文与对应节点编号，默认熄灭 |
| `systemContext` | 在 `# 上下文` 之后、快照版本之前始终渲染当前时间与交易日历，空选择与退化批次同样保留 |
| `index` | 若 `limit.indexSummaryOnly` 则只渲染摘要行（点位与涨跌），否则渲染 `limit.candleDay` 根 K 线表 |
| `event` | 渲染解禁、千股千评、涨停简报与归因；`limit.factorBrief` 为真时合并成单行摘要 |
| `rank` | 渲染行业涨幅前 5 与后 5、成交额前 5，若 `limit.exclude` 含 `rank` 则跳过 |

`lit` 的过滤增加：若节点编号在 `Capture.correlate` 中且 `limit.dropCorrelate` 为真，则跳过渲染（该逻辑在 `litOf` 的调用层实现，`render.ts` 本身感知不到 `correlate`）。

每处时刻标注（个股快照、日 K 表、market 实时段、market 分析段、指数摘要）必须以独立字符串写入，不允许省略。

`digest.degraded` 字段由 `degrade_of` 的返回值填入，不在 `renderContext` 内部计算。

### 退化字符数实测

验收 fixture 包含 50 只自选、17 个板块。下表记录修复前已复现的 `digest.char` 基线，单位为字符。

| 渲染档位 | 实测字符数 | 相对完整档减少 |
|---|---:|---:|
| 完整档 | 162184 | 0 |
| 批次一（当前旧结果） | 158434 | 3750 |
| 批次三（当前旧结果） | 94370 | 67814 |

批次一的减量未达到 T-21 要求的 20000 字符。修复后必须重新测量并替换本表，本表不作为阶段六验收通过记录。

### 检验

```sh
npm test -- --reporter=verbose test/render.test.ts
```

写新的渲染测试用例（见测试清单第 T-06 至 T-10）。

---

## 阶段七：路由层与退化流程

**目标**：`app.tsx` 走 `degrade_of`，去掉 413，增加 `select` 支持，更新 `llms.txt`。

### `src/server/llm.ts`

删除 `streamAnswer` 中的 `ContextTooLargeError` 校验分支（约 10 行），只保留 SDK 层错误的抛出。

### `src/server/app.tsx`

`SELECTION_SCHEMA` 增加：

```ts
section: z.array(z.string()).default([]),
```

新增 `SELECT_SCHEMA`：

```ts
const SELECT_SCHEMA = z.object({
  watch: z.array(z.string()).default([]),
  scope: z.object({
    index: z.union([z.literal("default"), z.literal("none"), z.array(z.string())]).optional(),
    sector: z.union([z.literal("related"), z.literal("all"), z.literal("none"), z.array(z.string())]).optional(),
    correlate: z.number().int().min(0).max(5).optional(),
  }).optional(),
  content: z.array(z.string()).optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});
```

`CONTEXT_SCHEMA` 和 `chatSchema` 各增加 `select: SELECT_SCHEMA.optional()`，`generation` 改为 `z.number().int().optional()`（省略时取最新快照）。

新增 `resolveSelect(select, snapshot): ResolvedSelection`（见下节），用于将 `AgentSelect` 转为与 `captureOf + litOf` 路径等效的输入，再走同一个 `renderContext`。

`contextOf` 改为：

```ts
async function contextOf(
  deps: AppDeps,
  quote: QuoteCache,
  snapshot: Snapshot,
  selection: ContextSelection,
): Promise<{ doc: RenderedContext; batch: number; over: boolean }>
```

内部用 `degrade_of` 包裹渲染，返回三元组。调用方（`/api/context` 与 `/api/chat`）从三元组里取 `doc`，同时把 `{ batch, over }` 写入响应的 `digest.degraded`。

原有 413 分支全部删除。`/api/context` 响应增加 `generation`、`generatedAt`、`maxContextChar`、`select`（补全缺省值后的实际选择）。

`/llms.txt` 路由更新（见文档末尾「使用说明书更新」节）。

### `resolveSelect` 设计

```ts
// src/server/resolve.ts（新文件）

type ContentId = NodeKind | "market.unlock" | "stock.pattern" | "stock.momentum";

interface AgentSelect {
  watch: string[];
  scope?: { index?: "default" | "none" | string[]; sector?: "related" | "all" | "none" | string[]; correlate?: number; };
  content?: ContentId[];
  include?: NodeId[];
  exclude?: NodeId[];
}

export function resolve_select(select: AgentSelect, snapshot: Snapshot, graph: KnowledgeGraph): ContextSelection
```

语义映射规则：

- `watch` 直接映射到 `ContextSelection.watch`。
- `scope.sector: "related"` → 找出 watch 股票的申万归属，从映射表取对应板块名，只点亮这些板块及其附属节点；`"all"` → 点亮全部板块；`"none"` → 只点亮股票本身。
- `scope.correlate: 0` → 相当于 `dropCorrelate: true`。
- `content` 缺省时使用 `DEFAULT_CONTENT`（见下文）；`content: [...]` 时把数组里的每个 `ContentId` 映射到 `ContextSelection.kind`，`"market.unlock"` 映射为 `"unlock"`，`"stock.pattern"` 和 `"stock.momentum"` 映射到 `section` 中对应标志。解禁子节点默认熄灭。`systemContext` 独立渲染，不受 `content` 选择影响。
- `include`/`exclude` 直接传透。

`content` **不能**直接赋值给 `selection.kind`，原因在于 `kind` 对全图生效，会把范围外的同类型节点一起点亮。`resolveSelect` 必须先确定主体范围（由 `scope` 决定），再应用内容清单（以 `include`/`exclude` 精确修正范围外节点）。

**`DEFAULT_CONTENT`**（`src/shared/model.ts`，导出常量）：

```ts
export const DEFAULT_CONTENT: NodeKind[] = [
  "market", "index", "sw", "sector", "stock", "event",
  "keyword", "news", "analysis", "rank",
];
```

代理的 `content` 缺省值使用这份清单。网页默认 `selection.kind` 使用 `DEFAULT_CONTENT` 去掉 keyword（`src/client/state/store.ts` 的 `DEFAULT_KIND`），关键词默认熄灭；旧版本保存在 localStorage 里的 keyword 会在升级时移除，之后手动点亮会正常保留。

### 前端改动（`src/client/state/store.ts` 与 `src/client/panel/panels.tsx`）

- `store.ts`：移除发送前的 `overLimit` 拦截逻辑；改为在收到 `context` 事件的 `degraded` 字段后，向 UI 派发退化状态。
- `panels.tsx`：对话窗在 `degraded.batch > 0` 时显示「已自动裁剪第 N 批数据」提示；`degraded.over: true` 时额外显示「上下文仍超出上限」并提供手动熄灭入口；删除 413 分支。
- `agent-context` 载体的 `data-status` 新增 `degraded` 取值（原 `ready/loading/error/idle` 四值保持）。

### 检验

```sh
npm test -- --reporter=verbose test/route.test.ts
```

写新的路由测试（见测试清单第 T-14 至 T-18）。

---

## 阶段八：客户端全量载入

**目标**：自选捕获、上下文预览和问答都使用完整的个股因子、千股千评、涨停信息、形态与相关性数据。

### 设计说明

前端通过 `GET /api/capture` 获取自选节点，通过 `GET /api/graph` 获取全量图。服务端先等待缺失或已过期的自选详情载入，再返回捕获结果。`POST /api/context` 与 `POST /api/chat` 使用同一份进程内缓存，重复请求只读取缺失或已过期的股票代码，同一代码共享在途请求。

具体方案：

- `/api/capture` 等待全部自选详情载入，节点目录直接展示完整股票与事件。
- `/api/status` 的 `captureGeneration` 在实际写入新数据后递增，前端据此刷新捕获。
- 上下文长度只在 `renderContext` 实际返回字符数超过 400000 时触发 `degrade_of`，载入阶段不按长度分批。

### 检验

```sh
npm run mock
```

打开 `http://127.0.0.1:4173/?mock=1&holding=688981.SH`。浏览器确认股票、事件、市场、指数和成份排行完整显示，上下文没有「数据加载中」占位。

---

## 测试清单

每条测试标注归属文件、类型（单元/路由/集成）和通过条件。

### 类型与模型层

| 编号 | 文件 | 类型 | 条件 |
|---|---|---|---|
| T-01 | `test/model.test.ts` | 单元 | `NodeKind` 枚举包含 market/unlock/index/event/rank；`KnowledgeGraph` 含 `systemContext`；`DEGRADE_STEP` 长度为 3 |
| T-02 | `test/context.test.ts` | 单元 | `litOf` 传入 `dropCorrelate` 节点列表时，这些节点不出现在返回的 Map 中，即使它们被 `capture` 命中 |
| T-03 | `test/context.test.ts` | 单元 | `litOf` 传入 `dropCorrelate` 但节点同时在 `selection.include` 时，节点**仍然**出现（include 优先） |
| T-04 | `test/context.test.ts` | 单元 | `degrade_of` 在首次渲染满足预算时返回 `batch: 0, over: false` |
| T-05 | `test/context.test.ts` | 单元 | `degrade_of` 在四档全部超限时返回最后一档且 `over: true`，不抛异常 |

### 渲染层

| 编号 | 文件 | 类型 | 条件 |
|---|---|---|---|
| T-06 | `test/render.test.ts` | 单元 | 含 `market` 节点的图，渲染结果包含「市场状态」段落 |
| T-07 | `test/render.test.ts` | 单元 | 默认选择不包含解禁压力，市场段保留其余七项分析，空选择也包含 `systemContext` 与当前时间 |
| T-08 | `test/render.test.ts` | 单元 | 点亮 `unlock:CN` 后，渲染结果包含解禁正文与节点编号，九项分析均可读取，图中没有交易日历节点 |
| T-09 | `test/render.test.ts` | 单元 | `limit.indexSummaryOnly: true` 时，`index` 节点渲染结果不含完整 K 线表，仅含摘要行 |
| T-10 | `test/render.test.ts` | 单元 | `limit.exclude: ["rank"]` 时，`rank` 节点渲染结果为空 |
| T-11 | `test/render.test.ts` | 单元 | 个股快照渲染行包含时刻字符串；日 K 表渲染行包含交易日字符串；两者内容不同 |
| T-12 | `test/render.test.ts` | 单元 | 涨停简报数据为 null 时，event 渲染结果不含涨停段，不出现「null」或「undefined」字样 |
| T-13 | `test/render.test.ts` | 单元 | 解禁批次为空时，event 渲染结果不含解禁段 |

### 路由层

| 编号 | 文件 | 类型 | 条件 |
|---|---|---|---|
| T-14 | `test/route.test.ts` | 路由 | `POST /api/context` 传 `select: { watch: ["688981"] }` 返回 200，响应含 `generation`、`markdown`、`digest.degraded` |
| T-15 | `test/route.test.ts` | 路由 | `POST /api/chat` 传超大 selection 时，响应 SSE `context` 事件含 `degraded.batch >= 1`，不返回 413 |
| T-16 | `test/route.test.ts` | 路由 | `POST /api/chat` 传三批全部熄灭仍超限的 selection 时，响应 200 且 `degraded.over: true` |
| T-17 | `test/route.test.ts` | 路由 | 退化后 `/api/status` 返回的 selection 与用户提交的 selection 完全一致（退化不写回） |
| T-18 | `test/route.test.ts` | 路由 | `POST /api/context` 省略 `generation` 字段时，使用最新快照且返回正常 |
| T-19 | `test/route.test.ts` | 路由 | `GET /llms.txt` 响应包含 `select` 字段说明文字（见使用说明书更新节） |

### 退化字符数

| 编号 | 文件 | 类型 | 条件 |
|---|---|---|---|
| T-20 | `test/context-doc.test.ts` | 集成 | 构造含 50 只自选、17 个板块的 fixture，默认点亮后 `digest.char` 在 100000 至 200000 之间（粗估范围，具体接受区间在 fixture 建好后确定） |
| T-21 | `test/context-doc.test.ts` | 集成 | 执行批次一后 `digest.char` 比执行前减少 20000 以上 |
| T-22 | `test/context-doc.test.ts` | 集成 | 执行批次三后 `digest.char` 比批次一前减少 50000 以上 |

---

## 文档更新义务

每个阶段完成后，立即更新以下文档，不积压到最后。

| 阶段完成 | 需要更新 |
|---|---|
| 阶段一（类型层） | `docs/architecture.md` 的快照结构表增加新字段 |
| 阶段二（接口核对） | `docs/clue-wall-data.md` 的「待核对的接口」节替换为确认后的字段文档 |
| 阶段三（取数方法） | `docs/architecture.md` 的模块划分增加 `source/ftshare.ts` 新方法说明 |
| 阶段四（快照与刷新） | `docs/architecture.md` 的快照结构表（`analysisData` 字段）与刷新工作流图 |
| 阶段五（图构建） | `docs/architecture.md` 的线索墙结构（节点类型与边类型） |
| 阶段六（渲染层） | 本文档此节：记录 RenderLimit 各档在真实 fixture 下的实测字符数 |
| 阶段七（路由层） | `docs/architecture.md` 路由表（增加 `select` 参数说明与响应字段变更）；`/llms.txt` 文字 |
| 全部完成 | `docs/guide/README.md`（见使用说明书更新节） |

---

## 使用说明书更新

以下是阶段七完成后需要对 `docs/guide/README.md` 和 `src/server/app.tsx` 中 `/llms.txt` 路由所做的改动内容。

### `docs/guide/README.md` 新增「代理使用」节

在「刷新数据」节之后，「测试做到哪一步」节之前，插入以下内容：

---

## 代理使用

如果要用代理程序（agent）自动查询线索墙，推荐使用 `POST /api/context` 或 `POST /api/chat` 的 `select` 字段，不必先下载整张线索墙再逐一指定节点编号。

**最简请求**，只看两只股票的行情与事件：

```json
{
  "select": {
    "watch": ["688981", "300750"],
    "content": ["market", "index", "stock", "event", "sw", "sector", "news", "analysis"]
  }
}
```

省略 `generation` 时使用最新快照。响应体包含 `generation`，后续请求可带上这个版本号固定数据。

**`select` 字段说明**

| 字段 | 缺省 | 含义 |
|---|---|---|
| `watch` | `[]` | 关注股票，支持六位代码、完整代码或股票名称 |
| `scope.index` | `"default"` | `"default"` 点亮标准基准指数；`"none"` 熄灭；数组指定具体指数代码 |
| `scope.sector` | `"related"` | `"related"` 只含自选股归属的行业；`"all"` 含全部；`"none"` 不含；数组直接指定板块名 |
| `scope.correlate` | `5` | 每只股票附带的高相关股票数量，0 表示不附带 |
| `content` | 全部默认点亮类型 | 精确指定内容类型清单；`"market.unlock"` 点亮解禁压力子节点，解禁压力默认熄灭。`systemContext` 始终附带当前时间和交易日历 |
| `include` | `[]` | 额外加入的节点编号 |
| `exclude` | `[]` | 最终排除的节点编号，优先级高于所有入口 |

响应的 `digest.degraded` 字段说明本次是否自动裁剪了数据：`batch` 为执行的裁剪批次数（0 表示未裁剪），`over` 为真时表示裁剪后仍超过上限但已照常返回。

页面 DOM 中 `id` 为 `agent-context` 的 `pre` 元素保存当前上下文 Markdown，`data-status` 属性取值为 `ready`、`loading`、`error`、`idle` 或 `degraded`。

---

### `/llms.txt` 更新内容

将 `app.tsx` 中 `/llms.txt` 路由的字符串数组替换为：

```ts
app.get("/llms.txt", (c) => c.text([
  "# 持仓线索墙",
  "",
  "页面：GET /",
  "全量线索墙：GET /api/graph?generation=<版本>",
  "自选捕获：GET /api/capture?generation=<版本>&holding=<持仓文本>",
  "holding 用换行、逗号、顿号或空格分隔股票代码或股票名称。",
  "自选捕获按无向图三跳计算，包含与每只股票距离不超过三条边的节点。",
  "GET /portfolio.md?holding= 返回仅自选捕获的 Markdown。",
  "",
  "POST /api/context 请求体 {generation?, selection?, select?}，返回当前选择的完整上下文 Markdown 与统计。",
  "POST /api/chat 请求体 {generation?, selection?, select?, question, history?}，SSE 流式回答。",
  "",
  "推荐 agent 使用 select 字段，无需了解节点编号：",
  "  watch: 关注股票代码或名称列表",
  "  scope.sector: related（自选归属行业）/ all / none / 板块名数组",
  "  scope.correlate: 每只股票附带的高相关股票数量，0 至 5",
  "  content: 内容类型清单，省略时使用默认点亮集合",
  "    可选值：market / unlock / index / sw / sector / stock / event / rank / keyword / news / analysis",
  "    market.unlock 点亮解禁压力子节点，解禁压力默认熄灭",
  "  systemContext 始终附带当前时间和交易日历，空选择与退化渲染也会保留",
  "  include: 额外加入的节点编号",
  "  exclude: 最终排除的节点编号",
  "",
  "省略 generation 时使用最新快照，响应含 generation 供后续请求固定版本。",
  "响应 digest.degraded.batch 为自动裁剪批次数（0 表示未裁剪），over 为真时表示裁剪后仍超限但已照常返回。",
  "selection 含 watch/kind/include/exclude/all/section，形状与旧有接口兼容，select 与 selection 可同时省略。",
  "超出上限时自动退化，不返回 413。",
  "页面 DOM 中 id 为 agent-context 的 pre 元素保存当前上下文 Markdown，data-status 属性标记 ready/loading/error/idle/degraded。",
].join("\n")));
```
