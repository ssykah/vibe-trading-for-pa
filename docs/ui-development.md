# 界面开发说明

本文说明如何把现有页面改造成以线索墙为唯一主界面的应用。视觉与交互细节见 [界面设计说明](ui-design.md)。现有刷新工作流、快照、密钥与部署规则见 [架构说明](architecture.md)，本次改造保持不变，下文只写改动部分。

## 改动范围

| 部分 | 改动 |
|---|---|
| 刷新工作流 | 记录每条新闻由哪些关键词检索到 |
| 快照 | `SectorBrief` 增加 `newsKeyword` |
| 共享类型 | 新增线索墙节点、边、上下文选择的类型；新增节点与边的类型注册表；新增线索墙合并、点亮计算、上下文估算函数 |
| 服务端 | 新增全量线索墙构建、自选捕获、统一上下文渲染、行情缓存；新增四个接口；问答接口改为按上下文选择组装上下文，上限改为 400000 字符 |
| 前端 | 整体重写为 Preact 应用：全屏线索墙、详情面板、对话窗口、超限警告窗口、自绘日 K 图、窄屏布局 |
| 删除 | `GET /api/neighbor`、`neighborOf`、`focusText`、`renderMarkdown`、`estimateToken`、`llm.maxContextToken`、`lightweight-charts` 依赖、旧前端五个模块 |

## 依赖

新增：

| 包 | 版本 | 用途 |
|---|---|---|
| `preact` | `^10` | 前端组件 |
| `@preact/signals` | `^2` | 前端状态 |
| `@preact/preset-vite` | `^2` | Vite 的 JSX 编译插件，放在 `devDependencies` |
| `@sigma/edge-curve` | `^3.1.0` | 曲线边，兼容 sigma 3 |
| `@sigma/node-border` | `3.0.0` | 节点描边；4.x 只支持 sigma 4，必须固定在 3.0.0 |

保留 `sigma`（3.0.x）、`graphology`、`graphology-layout-forceatlas2`、`marked`、`dompurify`。

删除 `lightweight-charts`。

`vite.config.ts` 加入 `preact()` 插件，入口改为 `src/client/main.tsx`。`tsconfig.json` 设置 `"jsx": "react-jsx"` 与 `"jsxImportSource": "preact"`。服务端 `.tsx` 文件只用模板字符串，不受影响。

## 数据形状

### 节点编号

节点编号格式为 `<类型>:<引用>`，前后端共用。

| 类型 | 编号 | 示例 |
|---|---|---|
| 股票 | `stock:<股票代码>` | `stock:688981.SH` |
| 申万行业 | `sw:<申万代码>` | `sw:801081.SI` |
| 板块 | `sector:<板块名>` | `sector:A股半导体` |
| 关键词 | `keyword:<板块名>:<关键词>` | `keyword:A股半导体:设备国产化` |
| 新闻 | `news:<新闻 id>` | `news:650505295788773400` |
| 事实 | `fact:<事实 id>` | `fact:A股半导体-fact-0` |
| 洞察 | `insight:<洞察 id>` | `insight:A股半导体-insight-1` |
| 影响分析 | `analysis:<板块名>` | `analysis:A股半导体` |

股票编号使用快照中的完整代码，同一只股票无论用户输入代码还是名称，都对应同一个节点。

### 类型定义

写在 `src/shared/model.ts`。

```ts
export type NodeId = string & { readonly brand: "NodeId" };

export type NodeKind = "stock" | "sw" | "sector" | "keyword" | "news" | "fact" | "insight" | "analysis";

export type NodeBody =
  | { kind: "stock"; code: StockCode; name: string }
  | { kind: "sw"; code: SwCode; level: 1 | 2 | 3 }
  | { kind: "sector"; name: SectorName; description: string; alias: string[] }
  | { kind: "keyword"; keyword: string; where: string }
  | { kind: "news"; title: string; source: string; url: string; summary: string; publishedAt: string; score: number; reason: string }
  | { kind: "fact"; title: string; summary: string; publishedAt: string; influence: number | null }
  | { kind: "insight"; title: string; summary: string; entity: string[]; publishedAt: string; influence: number | null }
  | { kind: "analysis"; sector: SectorName; markdown: string };

export interface GraphNode {
  id: NodeId;
  label: string;
  weight: number;
  body: NodeBody;
}

export type EdgeKind =
  | "constituent" | "parent" | "map" | "keyword" | "retrieve"
  | "belong" | "analyze" | "cite" | "mention";

export type EdgeNote =
  | { kind: "none" }
  | { kind: "score"; score: number; reason: string }
  | { kind: "where"; where: string }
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
  node: GraphNode[];
  edge: GraphEdge[];
  maxContextChar: number;
}

export interface CaptureEntry {
  id: NodeId;
  stock: StockCode[];
}

export interface Capture {
  generation: number;
  holding: Holding[];
  node: GraphNode[];
  edge: GraphEdge[];
  captured: CaptureEntry[];
  quote: Quote[];
}

export interface Quote {
  code: StockCode;
  close: number;
  changePct: number | null;
  time: string;
}

export interface ContextSelection {
  watch: string[];
  kind: NodeKind[];
  include: NodeId[];
  exclude: NodeId[];
  all: boolean;
}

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
}
```

`NodeBody` 是按 `kind` 区分的联合类型。`GraphNode` 不再单独存 `kind`，读取一律走 `node.body.kind`，节点类型只有一个来源。

`EdgeNote` 的 `snippet` 中 `start`、`end` 是股票名在片段中的位置，前端据此高亮。

`ContextSelection.watch` 保存用户输入的原始文本项，服务端用现有 `parseHolding` 与 `findStock` 识别。

`Capture.node` 只包含自选股票节点，以及全量线索墙中没有的申万行业节点；板块、知识节点已经在全量线索墙中。线索墙中的股票节点全部来自自选。

`Capture.captured` 的每一项记录一个被捕获的节点和捕获它的全部自选股票，详情面板据此显示「自选捕获：中芯国际」。

`Holding` 沿用现有定义。旧的 `Node`、`Edge`、`Subgraph`、`QueryResult`、`ChatRequest` 删除。

### 快照改动

`SectorBrief` 增加一个字段：

```ts
newsKeyword: Map<string, string[]>;
```

键为新闻 id，值为检索到这条新闻的关键词。豆包搜索得到的新闻没有关键词，不出现在这张表里。

`pipeline.ts` 的 `collectSector` 中，`searched[i]` 与 `keyword[i]` 一一对应。去重前遍历一次，按 `newsKey` 收集关键词，`SectorDraft` 增加同名字段，构建 `SectorBrief` 时按新闻 id 转换。

## 注册表

写在 `src/shared/graph-kind.ts`。节点和边的展示属性集中在两张表中，新增一类知识只需在表中加一行，并在服务端线索墙来源列表中加一个来源函数。

```ts
export const NODE_KIND: Record<NodeKind, { label: string; color: string; order: number }> = {
  stock:    { label: "股票",     color: "#E08DA0", order: 0 },
  sector:   { label: "板块",     color: "#4F7DB0", order: 1 },
  sw:       { label: "申万行业", color: "#8AAED3", order: 2 },
  analysis: { label: "影响分析", color: "#D9B36C", order: 3 },
  news:     { label: "新闻",     color: "#77B394", order: 4 },
  fact:     { label: "事实",     color: "#5EA7AE", order: 5 },
  insight:  { label: "洞察",     color: "#8B79C2", order: 6 },
  keyword:  { label: "关键词",   color: "#A597D1", order: 7 },
};

export const EDGE_KIND: Record<EdgeKind, { label: string }> = {
  constituent: { label: "成份" },
  parent:      { label: "上级" },
  map:         { label: "映射" },
  keyword:     { label: "核心矛盾" },
  retrieve:    { label: "检索" },
  belong:      { label: "属于" },
  analyze:     { label: "分析" },
  cite:        { label: "依据" },
  mention:     { label: "提及" },
};

export const UNLIT_COLOR = "#C3CEDA";
```

## 合并与点亮计算

写在 `src/shared/context.ts`。前端和服务端调用同一组函数：服务端按它们组装上下文，前端按它们着色和估算，两边得到的亮起集合一致。

```ts
export function mergeCapture(graph: KnowledgeGraph, capture: Capture): KnowledgeGraph;

export function capturedMap(capture: Capture): Map<NodeId, StockCode[]>;

export function litOf(
  node: GraphNode[],
  captured: Map<NodeId, StockCode[]>,
  selection: ContextSelection,
): Map<NodeId, LitReason[]>;

export function contextSize(node: GraphNode[], lit: Map<NodeId, LitReason[]>): ContextSize;
```

`mergeCapture` 把 `capture.node`、`capture.edge` 加入全量线索墙，节点按编号去重、边按 `source|kind|target` 去重，返回新对象，不修改入参。

`capturedMap` 把 `capture.captured` 转成以节点编号为键的映射。

`litOf` 遍历全部节点，对每个节点收集亮起原因：

1. `selection.all` 为真时加入 `all`。
2. `captured` 中有该节点时，每只捕获它的股票加入一条 `capture`。
3. 节点类型在 `selection.kind` 中时加入 `kind`。
4. 节点在 `selection.include` 中时加入 `include`。
5. 节点在 `selection.exclude` 中时清空原因。

返回值只包含原因非空的节点。`include`、`exclude` 中不存在于线索墙的编号被忽略。

`contextSize` 是前端用的估算：对每个亮起节点累加标签与正文全部文字字段的字符数，再加每个节点 24 个字符的格式开销，按节点类型分别统计。服务端以 `renderContext` 实际输出的 Markdown 长度为准。

上下文上限以字符数计算，配置项为 `llm.maxContextChar`，默认 400000。原有的 `llm.maxContextToken` 与 `estimateToken` 删除，`llm.ts` 的 `streamAnswer` 改为比较字符数。

## 服务端

### 全量线索墙

新文件 `src/server/graph.ts`。

```ts
type GraphSource = (snapshot: Snapshot) => { node: GraphNode[]; edge: GraphEdge[] };

const GRAPH_SOURCE: GraphSource[] = [sectorSource, swSource, keywordSource, knowledgeSource, analysisSource];

export function graphOf(snapshot: Snapshot, maxContextChar: number): KnowledgeGraph;
```

各来源的职责：

| 来源 | 节点 | 边 |
|---|---|---|
| `sectorSource` | 每个板块 | 无 |
| `swSource` | 映射表中的每个申万行业 | `map` |
| `keywordSource` | 每个板块的关键词 | `keyword`（带 `where`）、`retrieve`（来自 `newsKeyword`） |
| `knowledgeSource` | 新闻、事实、洞察 | `belong`，新闻边带 `score` |
| `analysisSource` | 每个板块的影响分析 | `analyze`、`cite`（该板块入选全局前 30 的新闻） |

全量线索墙不包含股票节点。股票节点只来自自选捕获。

同一节点被多个来源或多个板块产生时按编号合并，同一条边按 `source|kind|target` 去重。新闻可能同时属于多个板块，合并后只有一个新闻节点和多条 `belong` 边。

`graphOf` 用 `WeakMap<Snapshot, { graph: KnowledgeGraph; json: string }>` 缓存，同一快照只构建和序列化一次。

节点权重按 [界面设计说明](ui-design.md) 的节点大小表计算，写在各来源函数中。

### 自选捕获

`src/server/match.ts` 中的 `runQuery` 与 `buildSubgraph` 合并改写为：

```ts
export function captureOf(snapshot: Snapshot, graph: KnowledgeGraph, watch: string[]): Omit<Capture, "quote">;
```

步骤：

1. 用现有 `findStock` 识别每一项，得到 `Holding[]`。
2. 对每只识别成功的股票，生成股票节点，以及申万一到三级行业节点。全量线索墙中已有的申万节点不重复生成。生成 `constituent` 边连到它的每一级行业，`parent` 边把三级连到二级、二级连到一级。
3. 用申万代码查 `swToSector`，命中的板块及其在全量线索墙中经由 `keyword`、`belong`、`analyze`、`retrieve` 可达的节点全部记入捕获范围。
4. 在事实标题与摘要、洞察摘要与实体、新闻标题与摘要、影响分析正文中查找股票名。每一处命中生成一条 `mention` 边，附带前后各 40 个字的片段，被提及的节点记入捕获范围。旧代码在每个板块命中第一处后 `break`，新代码记录全部命中。
5. 未识别的输入项只出现在 `holding` 中，不产生节点。

返回的 `captured` 中，每个节点只出现一次，`stock` 列出捕获它的全部自选股票。

`parseHolding`、`findStock` 保持不变。

### 统一上下文渲染

`src/server/render.ts` 改写为一个渲染函数，问答、`/portfolio.md`、`/doc/:id` 共用：

```ts
export function renderContext(
  graph: KnowledgeGraph,
  lit: Map<NodeId, LitReason[]>,
  candle: Candle[],
): { markdown: string; digest: ContextDigest };
```

输出结构：

```markdown
# 上下文

快照版本 3，生成于 2026-12-02 10:00。每个节点后的 [[编号]] 用于引用。

## 自选股票

### 中芯国际 [[stock:688981.SH]]

申万行业：电子 › 半导体 › 数字芯片设计
日 K 表（最近 quote.candleDay 根）

## 板块：A股半导体 [[sector:A股半导体]]

板块描述

### 关键词
- 设备国产化：出处 [[keyword:A股半导体:设备国产化]]

### 新闻
- 标题（评分 87）理由。摘要 [[news:...]]

### 事实
### 洞察
### 影响分析

## 其他节点
```

规则：

- 只渲染 `lit` 中的节点。
- 知识节点按 `belong`、`keyword`、`analyze` 边找到所属板块，放在该板块标题下。属于多个板块的节点只在第一个板块下出现一次，并注明「另属：板块名」。
- 板块节点本身未亮起、但其下有亮起的知识节点时，仍输出板块标题，不输出板块描述。
- 股票节点亮起时输出申万路径和日 K 表。
- `digest` 统计实际输出的节点编号、各类型数量、Markdown 总字符数，以及每个节点所在文字块的字符数按类型汇总的结果。

`renderMarkdown`、`focusText`、`candleTable` 删除，日 K 表格逻辑并入本文件的私有函数。

### 行情缓存

新文件 `src/server/quote.ts`：

```ts
export class QuoteCache {
  constructor(ftshare: FtshareClient, config: AppConfig);
  candle(codeList: StockCode[], day: number): Promise<Candle[]>;
}
```

按 `代码|根数` 缓存 `listCandle` 的结果 `quote.cacheSecond` 秒。一次调用中未命中缓存的代码合并成一次批量请求。上游失败直接抛出，不写入缓存。

### 接口

| 方法与路径 | 作用 |
|---|---|
| `GET /` | 应用页面外壳 |
| `GET /api/graph?generation=` | 全量线索墙 `KnowledgeGraph`。不带 `generation` 时返回当前版本。响应头 `ETag: "g<版本>"`，命中 `If-None-Match` 时返回 304。版本不存在时 410，无快照时 503 |
| `GET /api/capture?generation=&holding=` | 自选捕获 `Capture`。`holding` 格式与 `/portfolio` 相同。`quote` 取每只股票最近 2 根日 K 的最后一根 |
| `GET /api/stock/:code?generation=` | 股票详情 `StockDetail`，日 K 为 `quote.panelCandleDay` 根 |
| `GET /api/stock-search?q=&limit=` | 按代码前缀或名称子串搜索全部股票，返回 `Stock[]`，`limit` 默认 8，最大 20 |
| `POST /api/chat` | 问答，请求体见下文 |
| `GET /portfolio?holding=` | 语义 HTML，供外部代理和不运行脚本的读者读取；页面不再加载前端脚本，顶部链接到 `/?holding=` |
| `GET /portfolio.md` | `renderContext` 以「仅自选捕获」为选择时的 Markdown |
| `GET /doc/:id` | `renderContext` 以「只包含该节点」为选择时的 Markdown 或 HTML |
| `GET /api/status`、`POST /api/refresh`、`GET /llms.txt` | 保持不变；`llms.txt` 增加 `/api/graph` 与 `/api/capture` 的说明 |

`GET /api/neighbor` 删除。

全站加 `hono/compress` 中间件，全量线索墙 JSON 经 gzip 传输。

### 问答

请求体：

```ts
{
  generation: number;
  selection: ContextSelection;
  question: string;
  history: { role: "user" | "assistant"; content: string }[];
  expand?: { origin: string; query: string };
}
```

服务端处理：

1. zod 校验请求体，按现有规则限流。
2. 取 `generation` 对应快照，不存在返回 410。
3. `graphOf`、`captureOf(selection.watch)`、`mergeCapture`、`capturedMap`、`litOf`。
4. 对亮起的自选股票取 `quote.candleDay` 根日 K。
5. `renderContext` 得到 Markdown 与 `digest`。`digest.char` 超过 `llm.maxContextChar` 时返回 413，响应体为 `{ error, char, charByKind, limit }`，前端据此弹出超限警告。
6. 请求体带 `expand` 时并行搜索原问题与所选方向，联网资料追加到上下文末尾。
7. 打开 SSE，依次发送 `context`、展开轮的 `web`、交错的默认 `message` 文本与 `a2ui` 卡片、`reject` 拒绝原因，最后发送 `raw` 与 `done`。

系统提示词由 `src/server/prompt/answer.ts` 的 `answerPrompt` 生成，包含回答范式、`@a2ui/agent` 根据 `src/shared/answer-catalog.ts` 生成的组件签名与本轮模式说明。完整文本与示例见 `docs/answer-card.md`。

`history` 中的助手消息使用上一轮的 `raw` 原文，只含节点编号与短句。

## 前端

### 目录

```text
src/client/
  main.tsx
  app.tsx
  api.ts
  theme.css
  state/
    graph-store.ts
    ui-store.ts
    chat-store.ts
  graph/
    canvas.tsx
    layout.ts
    halo.ts
    label.ts
    camera.ts
  panel/
    top-bar.tsx
    watch-input.tsx
    search.tsx
    legend.tsx
    toast.tsx
    drawer.tsx
    node-view.tsx
    edge-view.tsx
    chat-dock.tsx
    context-card.tsx
    message.tsx
    cite.ts
    limit-dialog.tsx
    sheet.tsx
    tool-bar.tsx
  chart/
    candle-layout.ts
    candle-chart.tsx
    sparkline.tsx
```

旧的 `main.ts`、`graph.ts`、`candle.ts`、`chat.ts`、`status.ts`、`style.css` 删除。

### 状态

三个模块各管一类状态，都用 `@preact/signals`。

`graph-store.ts`：

| 信号 | 内容 |
|---|---|
| `graph` | 当前 `KnowledgeGraph` |
| `capture` | 当前 `Capture` |
| `selection` | `ContextSelection`，变化时写入 `localStorage`，键 `ftpa.selection` |
| `merged` | 计算信号：全量线索墙与捕获节点、边合并后的结果 |
| `lit` | 计算信号：`litOf(merged.node, capturedMap, selection)` |
| `size` | 计算信号：`contextSize(merged.node, lit)` |
| `overLimit` | 计算信号：`size.char > graph.maxContextChar` |
| `quoteByCode` | `Capture.quote` 转成的映射 |

动作：`load(generation?)`、`setWatch(list)`、`toggleKind(kind)`、`toggleAll()`、`onlyWatch()`、`include(id)`、`exclude(id)`。`setWatch` 变化后重新请求 `/api/capture`。

会扩大上下文的动作（`setWatch` 加入股票、`toggleKind` 点亮、`toggleAll` 开启、`include`）执行前记下 `overLimit`，新的捕获与点亮计算完成后再读一次；由 `false` 变为 `true` 时调用 `ui-store` 的 `openLimitDialog({ source: "estimate", size })`。页面加载时从 `localStorage` 恢复的选择本身超限时，同样弹出一次。

`graph-store.ts` 同时持有 `status` 信号，每 60 秒请求一次 `/api/status`（该接口不计入用户活跃），首次快照未就绪时改为每 5 秒一次。`latestGeneration` 大于当前线索墙版本时，顶栏显示「载入新数据」；点击后调用 `load()` 重新取线索墙与捕获，`selection` 保持不变。

`ui-store.ts`：

| 信号 | 内容 |
|---|---|
| `target` | `{ kind: "node"; id: NodeId } \| { kind: "edge"; id: string } \| null` |
| `history` | 详情面板的浏览历史，返回按钮从末尾取出上一个目标 |
| `hover` | 悬停的节点或边 |
| `dock` | 对话窗口状态，见下文 |
| `hideUnlit` | 是否隐藏灰色节点 |
| `viewport` | `"wide" \| "narrow" \| "narrowLandscape"`，由两条 `matchMedia` 查询得到：宽度小于 768px 为窄屏；窄屏且高度小于 480px 且横屏为窄屏横屏 |
| `sheet` | 窄屏底部抽屉 `SheetState \| null`，见下文 |
| `dialog` | 超限警告：`{ source: "estimate" \| "server"; size: ContextSize } \| null` |
| `insets` | 计算信号：详情面板、对话窗口、底部抽屉占据的上、右、下、左边距，供相机计算可视区域 |

对话窗口状态用一个归约函数管理：

```ts
type DockMode = "bubble" | "bottom" | "side";

interface DockState {
  mode: DockMode;
  lastOpen: "bottom" | "side";
  bottomRatio: number;
  sideWidth: number;
}

type DockAction =
  | { type: "open" }
  | { type: "collapse" }
  | { type: "dock"; to: "bottom" | "side" }
  | { type: "resize"; value: number };

export function dockReduce(state: DockState, action: DockAction): DockState;
```

`resize` 按当前模式写入 `bottomRatio`（限制在 0.28 到 0.85）或 `sideWidth`（限制在 360 到 640）。状态写入 `localStorage`，键 `ftpa.dock`。

`viewport` 为窄屏时，`chat-dock.tsx` 把 `bottom` 与 `side` 都渲染为全屏对话页，`bubble` 渲染为底部工具条中的提问按钮；`dockReduce` 本身不读取视窗，回到宽屏后恢复原来的停靠方式。窄屏横屏时全屏对话页改为右侧 50% 宽的侧板。

窄屏底部抽屉用第二个归约函数管理：

```ts
interface SheetState {
  content: "detail" | "layer" | "search";
  snap: "peek" | "half" | "full";
}

type SheetAction =
  | { type: "show"; content: "detail" | "layer" | "search" }
  | { type: "snap"; to: "peek" | "half" | "full" }
  | { type: "drag"; ratio: number; velocity: number }
  | { type: "hide" };

export function sheetReduce(state: SheetState | null, action: SheetAction): SheetState | null;
```

- `show` 的初始高度：`detail` 为 `peek`，`layer` 与 `search` 为 `half`。
- `drag` 在松手时触发：`velocity` 向下大于每秒 800px 时返回 `null`；否则吸附到与 `ratio` 最接近的高度（0.32、0.60、0.92）。
- 打开对话页时 `sheet` 记入 `ui-store` 的 `sheetBeforeChat`，置为 `null`；关闭对话页时恢复。

`ui-store` 的 `openLimitDialog(dialog)` 设置 `dialog`；`dialog` 不为空时 `limit-dialog.tsx` 渲染警告窗口。

`chat-store.ts`：

```ts
interface ChatMessage {
  id: string;
  role: "user" | "assistant";
  content: string;
  digest: ContextDigest | null;
  state: "streaming" | "done" | "error";
  error: { status: number; message: string } | null;
}
```

`send(question)` 先读 `graph-store` 的 `overLimit`：为真时调用 `openLimitDialog({ source: "estimate", size })`，不发请求，输入框内容保留。否则用当前 `selection` 发起请求，解析 SSE：收到 `context` 事件时把 `digest` 写入这条用户消息，文本段追加到回答，`done` 时结束。服务端返回 413 时用响应体的 `char`、`charByKind` 调用 `openLimitDialog({ source: "server", size })`，消息标记为未发送。`stop()` 通过 `AbortController` 中止。历史只取 `state === "done"` 的消息。

### 超限警告窗口

`limit-dialog.tsx` 读取 `ui-store.dialog`：

- 说明行使用 `dialog.size.char` 与 `graph.maxContextChar`，以万字显示，保留 1 位小数。
- 占比横条按 `charByKind` 从大到小排列。`source` 为 `estimate` 时数字跟随 `graph-store.size` 实时更新；单击一行调用 `set_kind_lit(kind, false)` 熄灭该类型。`source` 为 `server` 时显示服务端数字，单击后改为跟随前端估算。
- 「恢复三跳」调用 `reset_selection()` 并关闭；「打开上下文检查器」打开对话窗口并展开检查器后关闭；「知道了」与 `Esc` 直接关闭。
- 打开时焦点锁定在窗口内，关闭后焦点回到打开前的元素。

### 线索墙画布

`canvas.tsx` 挂载 sigma，并订阅 `merged`、`lit`、`target`、`hover`、`hideUnlit`。

- `merged` 变化时增量更新 graphology 图：新增的节点和边加入，消失的移除，已有节点保留坐标。
- 其余信号变化时只调用 `renderer.refresh({ skipIndexation: true })`，颜色、大小、隐藏状态全部在 `nodeReducer`、`edgeReducer` 中按信号计算，图数据本身不存显示状态。
- sigma 设置：`enableEdgeEvents: true`，`defaultEdgeType: "curve"`，`edgeProgramClasses: { curve: EdgeCurveProgram }`，`nodeProgramClasses: { border: NodeBorderProgram }`，`labelRenderedSizeThreshold: 8`，`defaultDrawNodeLabel: drawLabel`，`zIndex: true`。亮起节点 `zIndex` 高于灰色节点。
- 事件：`clickNode`、`clickEdge`、`clickStage`、`enterNode`、`leaveNode`、`enterEdge`、`leaveEdge`、`downNode` 加鼠标移动实现拖动，拖动结束后把节点标记 `fixed: true`。

`label.ts` 实现 `drawLabel`：先用 3px 白色、透明度 0.85 的描边绘制文字，再用墨蓝色填充。

`halo.ts` 通过 `renderer.createCanvasContext("halo", { beforeLayer: "edges" })` 建立背景层，在 `afterRender` 事件中重绘睡莲叶：对每个板块，取它和经 `belong`、`keyword`、`analyze` 相连的节点的视窗坐标（`renderer.graphToViewport`），以质心为中心、到最远节点距离的 1.15 倍为半径画径向渐变椭圆。

`camera.ts` 的 `flyTo(id)` 读取 `insets`，把节点放在可见区域中心，调用 `camera.animate`。系统开启减少动态效果时 `duration` 为 0。

选中节点的呼吸圆环是一个绝对定位的 DOM 元素，在 `afterRender` 中按节点视窗坐标更新位置，动画用 CSS `@keyframes`。

`viewport` 为窄屏时，画布按以下设置重新配置（`renderer.setSetting`），不重建实例：

- `labelRenderedSizeThreshold: 12`。
- `hideEdgesOnMove: true`。
- 像素比取 `Math.min(window.devicePixelRatio, 2)`，在创建 sigma 前写入容器的 CSS 尺寸与画布尺寸比例。
- 节点命中：sigma 按节点渲染半径判断点击，窄屏时在 `nodeReducer` 中不改变绘制尺寸，另外监听 `clickStage`，用 `renderer.viewportToGraph` 找出 22px 以内最近的节点并按点击节点处理。
- 悬停卡片不显示；`downNode` 之后 500ms 内没有移动超过 6px 才进入拖动，否则交给相机平移。

窄屏下 `insets.bottom` 取底部抽屉当前高度或底部工具条高度，`flyTo` 把节点放在抽屉上方区域的中心。

### 布局

`layout.ts`：

```ts
export function seedPosition(graph: Graph): void;
export function settle(graph: Graph, ms: number): Promise<void>;
```

`seedPosition` 只给没有坐标的节点赋初值：板块按板块名排序后均匀排在半径 100 的圆上；知识节点放在所属板块周围，角度与距离由节点编号的哈希决定；申万节点放在对应板块外侧；股票节点放在它的第一个申万节点旁。同一份线索墙每次加载的初始位置相同。

`settle` 使用 `graphology-layout-forceatlas2/worker` 的 `FA2Layout`，设置 `barnesHutOptimize: true`、`gravity: 0.5`、`scalingRatio: 8`、`slowDown: 4`，运行指定毫秒后停止。首次加载运行 3000ms，捕获变化后运行 1500ms。`fixed` 节点不参与移动。

### 详情面板

`drawer.tsx` 读取 `target`，节点交给 `node-view.tsx`，边交给 `edge-view.tsx`。

`node-view.tsx` 内用一张表按节点类型选择内容组件：

```ts
const NODE_VIEW: { [K in NodeKind]: (props: { node: GraphNode & { body: Extract<NodeBody, { kind: K }> } }) => JSX.Element } = {
  stock: StockView,
  sector: SectorView,
  sw: SwView,
  keyword: KeywordView,
  news: NewsView,
  fact: FactView,
  insight: InsightView,
  analysis: AnalysisView,
};
```

新增节点类型时，`NodeKind` 联合类型加一项后，这张表缺项会在类型检查时报错。

所有类型共用的「关系」区块和底部按钮写在 `drawer.tsx` 中。`StockView` 挂载时请求 `/api/stock/:code`，加载中显示骨架占位。

窄屏时 `drawer.tsx` 的内容放进 `sheet.tsx`。`sheet.tsx` 负责把手、拖动、吸附动画和安全区边距，内容组件不感知自己在侧板还是抽屉里。抽屉在 `peek` 高度时，`drawer.tsx` 只渲染标题、类型胶囊、一行摘要和底部两个按钮；`half`、`full` 时渲染全部内容。`tool-bar.tsx` 是窄屏底部的「图层」「提问」两个按钮，图层抽屉复用 `legend.tsx`。

### 引用胶囊

`cite.ts` 为 `marked` 注册一个行内扩展，匹配 `\[\[([a-z]+:[^\]]+)\]\]`。编号存在于 `merged` 时输出 `<button class="cite" data-node="编号">`，不存在时原样输出文本。`DOMPurify.sanitize` 配置 `ADD_ATTR: ["data-node"]`。消息列表用事件委托处理胶囊的点击与悬停。

### 日 K 图

`candle-layout.ts` 是纯函数：

```ts
export interface CandleBox { width: number; height: number; padRight: number; padTop: number; padBottom: number }

export interface CandleShape {
  x: number;
  bodyTop: number;
  bodyHeight: number;
  wickTop: number;
  wickBottom: number;
  volumeTop: number;
  trend: "up" | "down" | "flat";
}

export interface CandleLayout {
  bodyWidth: number;
  shape: CandleShape[];
  ma5: string;
  ma10: string;
  priceTick: { y: number; text: string }[];
  dateTick: { x: number; text: string }[];
  last: { y: number; text: string; trend: "up" | "down" | "flat" };
}

export function candleLayout(row: Candle[], box: CandleBox): CandleLayout;
```

计算规则：

- 价格区域高度为可用高度的 78%，成交额区域 22%，中间留 6px。
- 价格范围取最低价最小值与最高价最大值，上下各留 6% 余量。
- 每根间距为宽度除以根数，实体宽度为间距的 64%，最小 1px。
- 涨跌按收盘价与开盘价比较；收盘等于开盘时按与前一根收盘价比较。
- 均线不足周期的位置不画，路径从第一个完整周期开始。
- 价格刻度取 4 个整齐数值（步长取 1、2、5 乘以 10 的整数次幂中最接近的一个）。
- 日期刻度最多 5 个，均匀取样，格式 `MM-DD`。

`candle-chart.tsx` 用 `ResizeObserver` 取容器宽度，调用 `candleLayout` 后渲染 SVG。指针事件计算最近一根的下标，显示十字线和顶部数据行。成交额以亿为单位保留 2 位小数，换手率乘以 100 保留 2 位小数并加百分号。触控时按下后拖动显示十字线，SVG 设置 `touch-action: pan-y`，横向拖动用于十字线，纵向滑动仍可滚动抽屉；松手后数据行保留在最后的位置。窄屏时图表高度为 200px。

`sparkline.tsx` 只画收盘价折线与渐变填充，独立计算坐标，不画坐标轴。

### 样式

`theme.css` 定义全部颜色、圆角、阴影、字体、动效时长为 CSS 变量，取值与 [界面设计说明](ui-design.md) 一致。组件样式写在同一个文件中，按组件分段，类名使用组件名前缀，例如 `.drawer-header`、`.dock-bottom`。背景三层用 `body::before`（色块）和 `body::after`（噪点）实现，噪点为内联 SVG 数据地址。

`@media (prefers-reduced-motion: reduce)` 关闭所有 `animation` 与 `transition`。

`@media (max-width: 767px)` 处理窄屏布局：顶栏通栏、底部工具条、抽屉、全屏对话页、图例行高 44px。`@media (max-width: 767px) and (max-height: 479px) and (orientation: landscape)` 处理窄屏横屏的右侧侧板。固定在边缘的元素使用 `env(safe-area-inset-top)` 等四个安全区变量，`index` 页面的 `viewport` 元信息加 `viewport-fit=cover`。全屏对话页的输入框用 `visualViewport` 的 `resize` 事件跟随软键盘上移。

## 配置项

`config.json` 的 `quote` 增加两项，`llm.maxContextToken` 替换为 `llm.maxContextChar`：

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `quote.panelCandleDay` | `60` | 股票详情面板的日 K 根数 |
| `quote.cacheSecond` | `60` | 日 K 缓存秒数 |
| `llm.maxContextChar` | `400000` | 问答上下文的字符数上限，超过时服务端返回 413，前端弹出警告 |

`src/server/config.ts` 的 zod 结构同步修改，`docs/architecture.md` 的配置项表与「问答上下文」一节同步修改。前端的布局时长、状态轮询间隔等界面常量写在前端代码中，不进入配置文件。

## 代码规范

- 沿用项目已有规范：TypeScript 标识符使用 camelCase，类型名使用 PascalCase，常量使用全大写；注释使用中文；不写文件级说明和 shebang。
- 每个导出函数写 reST 风格说明：一句概述、`:param`、`:return:`、`:raises`、Sample 输入与输出。示例见 `src/server/source/ftshare.ts` 的 `groupCandleRows`。
- 出错就抛异常。接口返回非 2xx 时，前端在对应位置显示错误，不做静默回退。
- `src/client/` 不读取任何环境变量。

## 测试

全部用 vitest。线索墙、捕获、渲染测试用 `test/match.test.ts` 中现有的内存快照构造方式，补充关键词与新闻关键词表数据。

| 文件 | 覆盖内容 |
|---|---|
| `test/graph.test.ts` | 每类节点和边都生成；全量线索墙不含股票节点；跨板块新闻只有一个节点、多条 `belong` 边；`retrieve` 边与 `newsKeyword` 一致；同一快照两次调用返回同一对象 |
| `test/match.test.ts` | 改写为测试 `captureOf`：成份命中的捕获范围包含板块全部知识节点；提及命中记录全部位置且片段高亮位置正确；两只自选捕获同一节点时 `stock` 含两只股票；未识别输入不产生节点 |
| `test/context.test.ts` | `mergeCapture` 去重且不修改入参；`litOf` 的四种来源与排除优先级；不存在的编号被忽略；`all` 与 `exclude` 同时存在时排除生效；`contextSize` 按类型汇总 |
| `test/render.test.ts` | 只输出亮起节点；多板块节点只出现一次并注明另属；板块未亮起但有亮起子节点时输出标题；`digest` 计数与 Markdown 中的编号一致，`char` 等于 Markdown 长度 |
| `test/live/chat.test.ts` | 用真实密钥启动服务并完成首次刷新后调用 `/api/chat`：`selection.all` 为真且内容超过 `llm.maxContextChar` 时返回 413，响应体带 `char`、`charByKind`、`limit`；仅自选时 SSE 第一个事件为 `context`，其中节点编号与 `litOf` 结果一致 |
| `test/candle-layout.test.ts` | 最高价对应最小 y，最低价对应最大 y；涨跌判定含平开情形；均线不足周期时路径起点正确；价格刻度为整齐数值 |
| `test/dock.test.ts` | `dockReduce` 三种状态之间的全部转换、`lastOpen` 记忆、尺寸限制；`sheetReduce` 的初始高度、吸附、快速下滑关闭 |
| `test/cite.test.ts` | 存在的编号渲染为按钮，不存在的保持原文；清洗后保留 `data-node` |
| `test/pipeline.test.ts` | 增加 `newsKeyword` 的断言 |

`test/refresher.test.ts` 保持不变。`test/config.test.ts` 需要通过修改后的配置项校验。

`test/live/` 下的测试依赖真实上游。`vitest.config.ts` 增加 `exclude: ["test/live/**"]`，`npm test` 不运行它们；新增 `vitest.live.config.ts`（`include: ["test/live/**/*.test.ts"]`，`testTimeout: 600000`）与脚本 `npm run test:live`，在有密钥的环境运行。`docs/development.md` 的测试一节同步说明。

### 页面验证

在本机用真实密钥启动服务（`npm run dev`），用浏览器自动化逐项确认：

1. 首页加载后线索墙铺满视窗，全部节点为灰色，板块标签可见，睡莲叶背景可见。
2. 在自选输入框输入 `688981`，中芯国际胶囊出现并带涨跌幅，相关节点亮起，图例计数变化。
3. 单击中芯国际节点，详情面板打开，日 K 图显示 60 根，指针移动时十字线与数据行跟随，切换 20 日后根数变化。
4. 单击一条提及边，详情面板显示高亮片段。
5. 在节点目录点击「新闻」展开该类节点；点击「全亮」后全部新闻亮起，点击「熄灭」后全部新闻变灰；点击「恢复三跳」回到自选捕获范围。
6. 在详情面板排除一个节点，节点变灰，上下文计数减一。
7. 打开对话窗口，提问后用户消息下出现上下文卡片，节点数与图例一致；回答中的引用胶囊可点击并定位到节点。
8. 对话窗口在底部、左侧、气泡三种状态间切换，拖动调整尺寸，刷新页面后状态保留。
9. 逐类点击「全亮」使估算超过 40 万字时，立即弹出超限警告窗口，横条按字数排序；单击「新闻」一行后数字下降；单击「恢复三跳」后窗口关闭且只剩自选三跳捕获。再次超限后点击发送，警告窗口弹出且没有发出请求。
10. 视窗设为 390×844，顶栏变为通栏，底部出现「图层」「提问」按钮；轻点节点后详情抽屉以预览高度升起，上拉吸附到半屏与展开，快速下滑关闭；相机把选中节点放在抽屉上方。
11. 在 390×844 下打开「图层」抽屉切换分类，打开「提问」进入全屏对话页，下拉超过 120px 收起；股票详情中按住日 K 图横向拖动出现十字线，纵向滑动可滚动抽屉。
12. 视窗设为 844×390，详情与对话改为右侧侧板。

`npm run typecheck`、`npm test`、`bash build.sh` 全部通过后才算完成。

## 文档同步

实现完成时同步修改：

- `docs/architecture.md`：线索墙结构、问答上下文、模块划分、路由、配置项五节按本文更新，删除 `lightweight-charts`、`/api/neighbor`、双击展开的描述。
- `docs/development.md`：测试一节列出新增测试文件，补充页面验证步骤。
- `README.md`：一句话说明改为以线索墙为主界面。

## 实现顺序

每一步结束时都有可运行的检查。

```mermaid
flowchart TD
    A["第 1 步：共享类型、注册表、mergeCapture、capturedMap、litOf、contextSize，加 context 测试"] --> B["第 2 步：pipeline 记录 newsKeyword，加 pipeline 断言"]
    B --> C["第 3 步：graphOf 与 captureOf，加 graph、match 测试"]
    C --> D["第 4 步：renderContext、QuoteCache、maxContextChar、新接口与问答改写，删除旧接口和旧渲染函数，加 render 与 live/chat 测试"]
    D --> E["第 5 步：前端依赖与 Vite 配置，删除旧前端模块和 lightweight-charts"]
    E --> F["第 6 步：状态模块、dockReduce、sheetReduce、viewport，加 dock 测试"]
    F --> G["第 7 步：线索墙画布、布局、睡莲叶、标签、相机、窄屏画布设置"]
    G --> H["第 8 步：顶栏、自选输入、搜索、图例、提示、窄屏工具条"]
    H --> I["第 9 步：详情面板、底部抽屉、全部节点视图、边视图"]
    I --> J["第 10 步：candleLayout 与日 K 图、迷你走势、触控十字线，加 candle-layout 测试"]
    J --> K["第 11 步：对话窗口、全屏对话页、上下文卡片、引用胶囊、超限警告窗口，加 cite 测试"]
    K --> L["第 12 步：主题样式、窄屏与窄屏横屏样式、安全区、减少动态效果"]
    L --> M["第 13 步：页面验证十二项、构建、文档同步"]
```
