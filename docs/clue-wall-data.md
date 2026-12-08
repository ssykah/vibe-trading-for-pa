# 线索墙数据扩充方案

## 目的

用户提问集中在当前大盘、板块强弱、个股估值与技术位置、组合决策四类。问答阶段关闭模型思考，答案依据必须以数字和句子出现在上下文里。本方案扩充线索墙的数据层，使这几类问题在载入上下文后可以直接回答。

约束来自部署平台。单进程 Node.js 20，无数据库，应用目录只读，缓存只能放在进程内存，进程重启后重新拉取。FTShare 接口 QPS 上限 10，相邻请求最小间隔 200 毫秒。问答上下文上限 400000 字符。

## 节点分类

### 一级分类

节点按承载主体分为五级。数据时刻作为 market 段内的口径行渲染。当前时间与交易日历组成独立的 `systemContext`，解禁压力由 `unlock` 子节点承载。

| 一级 | 含义 | 包含的节点类型 |
| --- | --- | --- |
| 市场 | 全市场整体状态，全站唯一 | market、unlock |
| 指数 | 基准指数序列 | index |
| 行业 | 申万行业与板块 | sw、sector、rank |
| 个股 | 自选股及其事件与估值 | stock、event、valuation |
| 情报 | 板块的新闻与语料 | keyword、news、analysis |

### 二级分类

| 一级 | 二级 | 载体 | 内容 |
| --- | --- | --- | --- |
| 市场 | 快照 | market | 涨跌家数九档、两市成交额、涨停跌停炸板家数 |
| 市场 | 资金 | market | 主力、超大单、大单、中单、小单五档净流入，北向成交额 |
| 市场 | 情绪 | market | 炸板率、昨日涨停溢价、晋级率、最高连板数、涨停主线 |
| 市场 | 热榜 | market | 同花顺股票日榜前 20 |
| 市场 | 盘面分析 | market | 市场状态、风格轮动、行情复盘与观察点 |
| 市场 | 解禁压力 | unlock | 未来 4 周按周汇总的解禁市值与重点行业 |
| 市场 | 交易日历 | systemContext | 当前北京时间、交易状态、当前数据交易日、前后交易日与本月交易日 |
| 指数 | 基准 | index | 上证、深证成指、创业板指、科创 50、沪深 300、中证 1000、中证 2000 |
| 行业 | 申万估值 | sw | TTM PE 及分位、PB 及分位、股息率、换手率、拥挤度及分位 |
| 行业 | 申万行情 | sw | 当日涨跌幅、成交额占比、20 日趋势、象限定位 |
| 行业 | 板块行情 | sector | 最新交易日开高低收、成交额、涨跌幅 |
| 行业 | 成份排行 | rank | 行业涨幅前 5 与后 5、成交额前 5 |
| 个股 | 基础 | stock | 代码、名称、申万三级归属 |
| 个股 | 快照 | stock | 最新价、涨跌幅、振幅、换手、量比、市值、PE(TTM)、区间涨跌幅、是否 ST、行情时刻 |
| 个股 | 技术面 | stock | MA20 与 MA60、布林上中下轨、ATR、RSI、KDJ、K 线形态标注 |
| 个股 | 资金流 | stock | 日内分钟资金流与近 10 个交易日日度资金流 |
| 个股 | 事件 | event | 解禁批次、千股千评四件套、涨停简报、涨停归因 |
| 个股 | 估值 | valuation | 最新交易日 PE(TTM)、PE(LYR)、PB(MRQ)、市现率、市销率、PEG、总市值、流通市值、总股本、流通股本、收盘价、涨跌幅 |
| 个股 | 关联 | stock 加 correlate 边 | 相关系数最高的 5 只股票 |
| 情报 | 矛盾 | keyword | 板块核心矛盾 |
| 情报 | 新闻 | news | 评分新闻、评分理由与带来源编号的语料摘要 |
| 情报 | 分析 | analysis | 板块影响分析 Markdown |

节点类型共 12 个，包括 market、unlock、index、event、rank、valuation，以及 stock、sw、sector、keyword、news、analysis。`attach` 把指数、解禁压力、事件、估值、排行挂到宿主节点并计 0 跳，`correlate` 连接高相关股票。当前时间与交易日历由独立的 `systemContext` 提供。

## 数据清单

### 通道

| 通道 | 含义 | 存放位置 |
| --- | --- | --- |
| 预载 | 后台刷新时取，写进 Snapshot | 进程内存 |
| 实时 | 页面载入时取，短 TTL | 进程内存加请求级 |
| 按需 | 自选确定后取，按股票集合 | 进程内存 |

### 明细

| 数据 | 节点或字段 | 接口 | 通道 | TTL | 默认点亮 |
| --- | --- | --- | --- | --- | --- |
| 市场快照 | market | `/api/v1/market/data/daec/market/snapshot` | 实时 | 60 秒 | 是 |
| 大盘资金流 | market | `/api/v1/market/data/eastmoney-dapan-flow` | 实时 | 60 秒 | 是 |
| 涨跌停池 | market | `/api/v1/market/data/limit-list` | 实时 | 60 秒 | 是 |
| 北向资金 | market | `/api/v1/market/data/northbound` | 实时 | 60 秒 | 是 |
| 同花顺热榜 | market | `/api/v1/market/data/ths-hot-list` | 实时 | 60 秒 | 是 |
| 指数日 K | index | `/api/v1/market/data/index-candlesticks` | 预载 | 快照代次 | 是 |
| 个股快照 | stock | `/api/v1/market/data/daec/stocks/all` | 实时 | 60 秒 | 是 |
| 个股日 K | stock | `/api/v2/market/data/stock-candlesticks/batch` | 实时 | 60 秒 | 是 |
| 个股日内资金流 | stock | `/api/v4/market/data/stock-realtime-minute-capital-flow` | 实时 | 60 秒 | 是 |
| 个股日度资金流 | stock | `/api/v1/market/data/ths-stock-daily-flow` | 按需 | 24 小时 | 是 |
| 技术面因子 | stock | `/api/v2/market/data/stock-factor` | 按需 | 至下一交易日 15:30 | 是 |
| K 线形态标注 | stock | `/api/v1/market/data/kline-pattern` | 按需 | 至下一交易日 15:30 | 是 |
| 解禁明细 | event | `/api/v1/market/data/unlock/stock_unlock` | 按需 | 24 小时 | 是 |
| 千股千评 | event | `/api/v1/market/data/stock-comment/{score,focus,desire,org-participate}` | 按需 | 24 小时 | 是 |
| 涨停简报 | event | `/api/v3/market/data/limit-up-reports/briefs` | 按需 | 至下一交易日 | 是 |
| 涨停归因 | event | `/api/v3/market/data/limit-up-reports/public-report` | 按需 | 至下一交易日 | 是 |
| 个股估值 | valuation | `/api/v1/market/data/eastmoney-stock-valuation` | 按需 | 24 小时 | 是 |
| 相关性 Top-K | correlate 边 | `/api/v1/market/data/stock-correlation-topk` | 按需 | 24 小时 | 是 |
| 申万估值 | sw | `/api/v1/market/data/sw-industry/daily-metrics` | 预载 | 快照代次 | 是 |
| 申万行情 | sw | `/api/v1/market/data/sw-index/daily-quotes` | 预载 | 快照代次 | 是 |
| 板块日线 | sector | `/api/v1/market/data/eastmoney-all-board-daily-ohlc` | 预载 | 快照代次 | 是 |
| 成份排行 | rank | `/api/v1/market/data/daec/stocks/all` | 预载 | 快照代次 | 是 |
| 交易日历 | systemContext | `/api/v1/market/data/time/trading-calendar` | 预载 | 快照代次 | 始终附带 |
| 解禁压力 | unlock | 由 event 原始数据汇总 | 预载 | 快照代次 | 否 |
| 板块新闻与语料 | news、analysis | 现有流程 | 预载 | 快照代次 | 是 |

解禁压力写入 `unlock:CN`，通过 `attach` 边连接 `market:CN`，默认熄灭，点亮后渲染。个股估值写入 `valuation:<代码>`，通过 `attach` 边连接对应 `stock` 节点，默认点亮。上游估值字段全部是字符串，空字符串按缺失处理；总市值与流通市值以元存储，总股本与流通股本以股存储，涨跌幅已经是百分数，渲染时不再乘以一百。个股日内资金流写入 `stock` 节点的 `flow.minute`，上游金额以元返回，直接以元存储；个股日度资金流写入 `flow.daily`，上游金额以亿元返回，统一换算成元存储，渲染时换算成亿元。解禁市值上游以万元返回，统一换算成元存储，解禁比例上游为小数，渲染时换算成百分数。申万 PE、PB 与拥挤度的历史分位上游为小数，渲染时换算成百分数；股息率、换手率、成交额占比与涨跌幅上游已经是百分数。股票价格使用元，指数与板块点位使用点，金额统一换算成亿元展示。日内接口只接受当前交易日，非交易日或北交所代码返回 HTTP 400，按空数据处理。`systemContext` 始终包含当前北京时间、星期、交易状态、当前数据交易日、前后交易日和本月交易日清单。`graphOf` 使用快照生成时刻，`contextOf` 使用请求发生时刻。pipeline 并行读取上个月、当前月与下个月，合并后去重排序。

## 载入流程

`GET /api/capture`、`POST /api/context` 与 `POST /api/chat` 都等待自选股票的因子、事件、估值、K 线形态、相关性与近十个交易日资金流全量载入。日内分钟资金流按六十秒缓存，与实时快照同代次刷新。进程内缓存继续复用新鲜数据，每次请求只加载缺失或已过期的股票代码，同一代码共享在途请求。

```mermaid
flowchart TD
    A[GET /api/graph] --> B[GET /api/capture]
    B --> C[等待自选详情全量载入]
    C --> D[合并六十秒市场实时节点]
    D --> E[POST /api/context 或 /api/chat]
    E --> F{renderContext 实际字符超过 400000}
    F -->|是| G[degrade_of 按现有档位裁剪]
    F -->|否| H[保留完整上下文]
```

载入阶段不按文本长度分批。`degrade_of` 只在 `renderContext` 返回的实际字符数超过 `llm.maxContextChar` 时执行，默认上限为 400000。排行成员来自快照构建时的全市场股票截面，随三级申万归属写入 `Snapshot.rank`，渲染时计算涨幅前 5、跌幅前 5 与成交额前 5。

## 刷新阶段的分析数据

这些量在快照构建时算好，问答阶段直接复述。

| 分析项 | 回答的问题 | 计算方式 | 额外请求 | 字符 |
| --- | --- | --- | --- | --- |
| 市场状态 | 当前大盘怎么样 | 成交额相对 5 日与 20 日均值的比值、上涨家数占比、主力净流入连续天数 | 1 | 600 |
| 风格轮动 | 资金在切换什么 | 大盘与小盘的 1、5、20 日收益差 | 0 | 400 |
| 涨停情绪 | 连板退潮、情绪怎么样 | 炸板率、昨日涨停溢价、晋级率、最高连板数 | 5 | 500 |
| 行业当日强弱 | 领涨领跌板块 | 全市场截面按申万归属分组，平均涨跌幅与上涨占比，取前后各 10；同一截面生成三级行业成员，按股票代码去重并写入 Snapshot.rank | 28 | 2500 |
| 行业趋势与估值象限 | 哪个行业值得关注 | 20 日涨幅排名与估值分位交叉，分四象限 | 20 | 2000 |
| 涨停主线 | 今天的主线是什么 | 涨停股按申万二级与板块计数，取前 5 方向 | 0 | 400 |
| 解禁压力 | 未来有什么抛压 | 未来 4 周按周汇总，列单周前 5 行业 | 0 | 600 |
| 交易日锚点 | 当前数据对应哪天 | 当前北京时间及交易状态、当前数据交易日、上一交易日、下一交易日、本月交易日清单，写入 systemContext | 0 | 500 |
| 行情复盘 | 复盘最近一个交易日并给观察点 | 一次模型调用，只允许引用已算出的数字 | 0 | 1500 |

模型复盘调用 1 次。市场节点默认渲染其余七项分析，`systemContext` 始终附带交易日锚点，解禁压力由 `unlock` 子节点点亮后进入上下文。字符估算只用于容量参考，实际裁剪以 `renderContext` 的返回值为准。

盘中刷新时成交额比值省略，因为需要分时数据做同时刻对照。申万指数日行情在交易日 22:30 后更新，行业当日强弱必须用全市场截面现算。06:00 那次刷新属于上一交易日，复盘标题写「上一交易日复盘」。

板块影响分析的输入增加板块当日涨跌幅与行业强弱排名，使归因与行情对得上。这一处只多传数字，不增加请求。

### 点亮规则

默认点亮按「是否支撑一次就能回答的常见问题」判断，不按数据是否容易取到。

| 数据 | 默认 | 归属开关 | 理由 |
| --- | --- | --- | --- |
| market 快照、资金、情绪、热榜 | 点亮 | market | 大盘类问题覆盖面最大 |
| market 盘面分析、风格轮动、行情复盘 | 点亮 | market | 关闭思考后唯一能给出结论的来源 |
| market 涨停主线 | 点亮 | market | 板块归因的入口 |
| unlock 解禁压力 | 熄灭 | unlock 类型或 `unlock:CN` | 低频决策信息，展开占 600 字符 |
| index | 点亮 | index | 相对强弱与超额计算的基准 |
| sw 估值与行情、板块行情 | 点亮 | sw、sector | 行业类问题的核心 |
| rank | 点亮，退化第一批熄灭 | rank | 个股分化归因，体积最大 |
| correlate 邻居 | 点亮，至多 5 条，退化第一批熄灭 | `dropCorrelate` | 只保留最高系数，避免随自选数线性膨胀 |
| stock 快照、估值、均线 | 点亮 | stock | 个股问题的第一层 |
| stock 资金流 | 点亮，退化第一批熄灭 | stock | 日内与近 10 日资金流，单只约 700 字符 |
| stock 形态标注与动量细分 | 点亮，退化第一批熄灭 | stock | 与均线信息重叠 |
| event 解禁、千股千评 | 点亮 | event | 事件型问题的固定答案 |
| event 涨停简报与归因 | 点亮，无数据时静默省略 | event | 复盘类问题的直接依据 |
| valuation 个股估值 | 点亮 | valuation | 估值类问题的直接依据，单只约 220 字符 |
| systemContext 当前时间与交易日历 | 始终附带 | 独立变量 | 提供当前时间、当前数据交易日与前后交易日的明确口径 |
| keyword | 熄灭 | keyword 类型 | 板块核心矛盾，默认不进入上下文 |
| news、analysis | 点亮 | 各自类型 | 现有行为 |

`litOf` 的默认集合由 `src/client/state/store.ts` 的初始 selection 提供，`kind` 字段列出默认点亮的类型。页面默认类型是 `DEFAULT_CONTENT` 去掉 keyword，读取本地选择时会合并这组类型并保留 `exclude`，重置选择也会恢复这组类型。旧版本保存在 localStorage 里的 keyword 会在升级时移除，之后手动点亮会正常保留。`DEFAULT_CONTENT` 不包含 unlock，代理的 `content` 缺省值仍是完整的 `DEFAULT_CONTENT`。代理可以用 `market.unlock` 内容别名点亮解禁子节点，页面可以按类型或节点编号点亮。`systemContext` 在空选择、手动排除和退化渲染中始终保留。

### 默认上下文构成

50 只自选、17 个板块，全部默认点亮时估算。

| 段 | 单价 | 50 只自选 |
| --- | --- | --- |
| market 与 index | 800 加 6 乘 700 | 5000 |
| stock 快照、因子与资金流 | 250 加 1300 每只 | 77500 |
| event | 300 每只 | 15000 |
| valuation | 220 每只 | 11000 |
| rank | 900 每行业，12 个行业 | 10800 |
| correlate 邻居 | 60 每条，每只 5 条 | 15000 |
| sw 估值与板块行情 | 固定 | 14900 |
| 日 K 表 | 10 根每只 | 35000 |
| 刷新阶段分析数据 | 固定 | 7900 |

合计约 192100，对 400000 余 207900。自选增至 200 只时，stock 快照、因子与资金流 310000、event 60000、valuation 44000、correlate 60000、日 K 140000，rank 按 28 个行业计 25200，market 与 index 5000，sw 估值与板块行情 14900，分析数据 7900，合计约 667000，超出约 267000。退化第一批在 200 只时节省约 237200，执行一次降到约 429800，仍超出上限；第二批再节省约 35980，降到约 393820，回到上限以内。三批退化覆盖的是自选更多、板块归属更分散、新闻与语料更厚三者叠加的情况。

## 上下文超限的退化

### 批次定义

退化按价值密度排序，先熄灭体积大且可替代性强的部分。每熄灭一批重新渲染并判定一次。

| 批次 | 名称 | 操作 | 分项 | 节省（50 只自选、17 个板块） |
| --- | --- | --- | --- | --- |
| 一 | 扩展视野 | 熄灭 correlate 邻居、rank 全段、个股资金流、技术面中的形态与动量细分，保留估值与均线 | 邻居 50 乘 5 个各 60 字符；rank 12 个行业各 900 字符；资金流 50 只各 700 字符；形态与动量 50 只各 60 字符 | 63800 |
| 二 | 事件与序列 | 熄灭 event 全段，个股日 K 由 10 根降为 5 根，index 只留摘要行 | event 50 只各 300 字符；日 K 省 50 乘 5 行各 70 字符；index 6 个各省 580 字符 | 35980 |
| 三 | 情报降密度 | 每板块新闻由 3 条降为 1 条，影响分析保留 | 新闻 17 乘 2 各 800 字符 | 27200 |

个股估值不参与退化，它是估值类问题的直接依据，单只约 220 字符。三批全部执行后累计节省约 126980 字符，50 只自选时从 192100 退到约 65120。

批次顺序的取舍在于可替代性。批次一熄灭的部分能由宿主节点的一句话摘要替代，个体信息损失最小。批次二熄灭的是有损序列，但首屏的价格与涨跌仍然在场。批次三只降低情报密度，保留每条结论的方向，损失集中在论据细节。

### 判定流程

```mermaid
flowchart TD
    S[渲染上下文] --> Q{char 超过 400000}
    Q -->|否| OK[正常发送]
    Q -->|是| B1[执行批次一]
    B1 --> Q1{仍超限}
    Q1 -->|否| OK
    Q1 -->|是| B2[执行批次二]
    B2 --> Q2{仍超限}
    Q2 -->|否| OK
    Q2 -->|是| B3[执行批次三]
    B3 --> Q3{仍超限}
    Q3 -->|否| OK
    Q3 -->|是| W[标记超限并继续提问]
```

规则如下。

1. 判定使用 `renderContext` 返回的实际字符数，不使用估算。
2. 每个批次执行后立即重新渲染并比较上限。
3. 任一批次后回到上限以内就停止退化，不再执行后续批次。
4. 三批全部执行仍然超限时，记录 `over` 为真，照常发送请求。
5. 前端在对话窗内提示「上下文仍超出上限，已按顺序裁剪三批数据」，并提供手动再熄灭的入口。
6. 退化只影响本次请求的渲染，不改写用户保存的 selection。
7. 代理读取的 `agent-context` 载体同步显示退化结果，`data-status` 增加 `degraded` 取值。

后端不再返回 413。响应首个 `context` 事件带 `degraded` 字段，形如 `{batch: 3, over: false, char: 54120}`。`batch` 为实际执行的批次数，0 表示未退化。

`streamAnswer` 现有的 `ContextTooLargeError` 校验必须去掉，否则三批退化后仍然抛错，退化流程没有意义。上限的判断只保留在 `contextOf` 里一次。

### 实现结构

退化参数是一份递增的上限表，不写成散落的条件分支。每档是上一档的累积结果，执行批次 N 就是把第 N 行整行应用到渲染。

```ts
interface RenderLimit {
  exclude: NodeKind[];
  candleDay: number;
  newsPerSector: number;
  indexSummaryOnly: boolean;
  factorBrief: boolean;
  dropCorrelate: boolean;
}

const LIMIT_FULL: RenderLimit = { exclude: [], candleDay: 10, newsPerSector: 3, indexSummaryOnly: false, factorBrief: false, dropCorrelate: false };

const DEGRADE_STEP: RenderLimit[] = [
  { ...LIMIT_FULL, exclude: ["rank"], factorBrief: true, dropCorrelate: true },
  { ...LIMIT_FULL, exclude: ["rank", "event"], candleDay: 5, indexSummaryOnly: true, factorBrief: true, dropCorrelate: true },
  { ...LIMIT_FULL, exclude: ["rank", "event"], candleDay: 5, indexSummaryOnly: true, factorBrief: true, dropCorrelate: true, newsPerSector: 1 },
];
```

correlate 邻居是 `stock` 类型的节点，按类型无法与自选股区分，所以 `Capture` 增加 `correlate: NodeId[]`，由 `captureOf` 记录只经 `correlate` 边连到自选的邻居。`litOf` 增加可选参数 `dropCorrelate: boolean`，为真时先剔除 `correlate` 列表里的节点，再走原有的点亮判定。这样不需要往 `LitReason` 里加新种类，也不会误伤用户手动 include 的股票。

`src/shared/context.ts` 增加 `degrade_of(render: (limit: RenderLimit) => RenderedContext, budget: number): { doc: RenderedContext; batch: number; over: boolean }`。它按顺序尝试 `LIMIT_FULL` 与 `DEGRADE_STEP` 的每一项，第一次渲染结果 `char` 小于等于上限就返回。全部试完仍超限，返回最后一档并置 `over` 为真。

`renderContext` 增加第四个可选参数 `limit: RenderLimit`，缺省为 `LIMIT_FULL`。前端用同一份表在本地预演，显示退化后的字符数；后端在 `/api/chat` 与 `/api/context` 里各执行一次真实渲染。两处共用 `degrade_of`，没有第二份判定逻辑。

## 空值处理

| 情况 | 处理 |
| --- | --- |
| 涨停简报该日无数据 | event 不写涨停段，不重试 |
| 归因对非涨停股无记录 | 跳过该股，不写空段 |
| 形态标注查不到 | 省略形态行，不写未知 |
| 相关性无结果 | 不建 correlate 边 |
| 千股千评无记录 | 省略该段 |
| 热榜失败 | market 热榜段整段省略 |
| 个股快照少于自选数 | 缺失项标注「无最新行情」 |
| 解禁无批次 | event 不写解禁段 |
| 个股估值无记录 | valuation 渲染「暂无估值数据」，不重试 |

## 时间锚点

盘面数据必须带时刻，否则模型会把半天成交额当全天比较。

| 位置 | 标注 |
| --- | --- |
| 个股快照 | 最新价与涨跌幅截至某时刻 |
| 个股估值 | 估值截至某交易日 |
| 日 K 表 | 日 K 截至某交易日 |
| market 实时段 | 盘面数据截至某时刻 |
| market 分析段 | 分析基于某交易日某次刷新 |
| 指数摘要 | 收盘点位或最新点位，注明是否收盘 |

两处价格通常不一致，必须分开标注，防止混用。

## 待核对的接口

以下接口只在套餐表中见到名称，参数与返回字段未核对，实现前先读文档。

| 接口 | 需要确认 |
| --- | --- |
| 相关性 Top-K | 是否返回系数，是否支持批量 |
| 涨停对外归因报告 | 参数是股票还是交易日，返回是否含 Markdown |
| K 线形态标注 | 是否支持批量，标签集合 |

取值边界按文档确定，不按猜测实现。

## 改动清单

| 文件 | 改动 |
| --- | --- |
| `src/shared/model.ts` | `NodeKind` 包含 market、unlock、index、event、rank、valuation；`NodeBody` 包含对应变体；新增 `StockValuation`、`StockFlow`、`StockFlowMinute`、`StockFlowDay`；`stock` body 增加 `flow`；`RenderLimit` 增加 `flowBrief`；`DEFAULT_CONTENT` 增加 valuation；`KnowledgeGraph` 增加 `systemContext`；`stock`、`sw`、`sector` 增加可空字段；`EdgeKind` 增加 attach、correlate；`ContextSelection` 增加 `section`；`RenderedContext` 的 `digest` 增加 `degraded`；`Snapshot` 增加 market、index、swMetric、board、calendar、rank 字段；`MarketAnalysisData` 增加完整交易日锚点 |
| `src/server/source/ftshare.ts` | 增加 21 个取数方法，其中 `getStockValuation` 读取个股日估值，`stockMinuteFlow` 读取日内分钟资金流，`stockDailyFlow` 读取近十个交易日日度资金流；`get` 增加 `badRequestAsEmpty`，非当前交易日或北交所代码按空数据处理 |
| `src/server/pipeline.ts` | `buildSnapshot` 增加预载与分析计算，影响分析输入增加行情数字 |
| `src/server/graph.ts` | `graphOf` 收录新节点与 attach 边，并按快照生成时刻写入 `systemContext` |
| `src/server/match.ts` | `captureOf` 生成 event、valuation、rank 节点与 correlate 边 |
| `src/shared/context.ts` | `litOf` 增加 `dropCorrelate` 参数；新增 `LIMIT_FULL`、`DEGRADE_STEP` 与 `degrade_of`；`bodyText` 增加 valuation |
| `src/server/render.ts` | 渲染市场段、指数段、点亮的解禁子节点、个股估值与个股资金流；估值总市值换算亿元、总股本换算亿股；资金流金额换算亿元；`flowBrief` 为真时省略个股资金流；`systemContext` 在快照版本前始终渲染；`nodeLine` 增加新类型；`renderContext` 增加 `RenderLimit` 参数 |
| `src/server/quote.ts` | `QuoteCache` 泛化为按「键 加 TTL 加 批量 loader」的缓存 |
| `src/server/app.tsx` | `contextOf` 走 `degrade_of`；两张 413 分支改为退化；`SELECTION_SCHEMA` 增加 `section`；`WatchDetail` 增加 valuation 与 flowDaily，`load_watch_detail` 读取估值与近十个交易日资金流，`apply_watch_detail` 写入；新增 `minute_flow_cache` 与 `apply_stock_flow`，日内分钟资金流按六十秒缓存并写入股票节点；`/llms.txt` 更新说明 |
| `src/server/llm.ts` | 去掉 `streamAnswer` 的 `ContextTooLargeError` 校验 |
| `src/server/resolve.ts` | 新文件。`ContentId`、`AgentSelect`、`resolve_select`，把代理的声明式选择解析成 `ContextSelection`；`CONTENT_IDS` 增加 valuation，`scope_of` 把估值节点纳入自选范围 |
| `src/server/app.tsx` | 两张接口同时接受 `select`，`generation` 可省略；响应带 `generation`、`select`、`digest.degraded` |
| `src/client/state/store.ts` | 移除发送前的 `overLimit` 拦截，改为显示退化预览；页面默认 `kind` 使用 `DEFAULT_CONTENT` 去掉 keyword，旧版本保存的 keyword 在升级时移除 |
| `src/client/state/store.ts` | 移除发送前的 `overLimit` 拦截，改为显示退化预览；`DENSITY_KIND.standard` 增加 valuation |
| `src/client/panel/panels.tsx` | 对话窗显示退化提示与超限警告；移除 413 分支；`body_text` 增加估值详情与个股资金流，股本换算亿股，资金流金额换算亿元 |
| `src/shared/graph-kind.ts` | `NODE_KIND` 增加 valuation，排行顺延 |
| `src/client/theme.css` | 增加 valuation 颜色变量与节点配色 |
| `src/client/fixture.ts` | 演示数据增加 valuation 节点与 attach 边，个股节点增加日内与近十个交易日资金流 |

整个方案唯一新增的抽象是缓存泛化这一处，其余都是沿着现有函数边界加字段。

## 不作为

`streamAnswer` 的错误处理保留现状，只删除超限分支，其余 SDK 错误照常抛出。不做字符级截断，因为截断会破坏 [[编号]] 引用。不对 markdown 做二次压缩，因为问答阶段依赖原文引用。

## 验收

1. 50 只自选、120 只、200 只三档构造 selection，默认点亮后分别渲染，记录字符数。
2. 构造超过上限的 selection，断言退化批次按一、二、三顺序执行，且任一批次后回到上限以内就停止。
3. 构造三批执行后仍超限的 selection，断言响应为 200 且 `degraded.over` 为真，前端出现提示。
4. 断言退化不修改用户保存的 selection，刷新后选择不变。
5. 断言日 K 表与个股快照的时刻标注同时存在且不相同。
6. 断言涨停简报无数据的交易日不产生空段，也不触发重试。
7. 断言自选估值节点随自选捕获生成、默认点亮，渲染时总市值以亿元、总股本以亿股输出，涨跌幅不再乘以一百。
