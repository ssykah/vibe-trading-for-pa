# 架构说明

## 部署平台约束

站点部署在 TRAE 一键部署插件提供的应用平台上。

- 应用运行在一个 Node.js 20 前台进程中，不包含数据库。
- 应用目录只读。唯一可写位置是 `TMPDIR`，进程重启后其中的文件会丢失。
- 不能单独部署后台任务。定时刷新放在同一个进程内。
- 浏览器直接读取的 JS、CSS 由进程从 `assets` 目录按 `/_assets/<version_id>/` 提供，HTML 由进程返回。

缓存放在进程内存中。进程重启后重新向上游拉取并构建快照。

## 进程结构

一个 Node.js 20 进程同时提供网页、定时调度和后台刷新。

- 进程先在 `0.0.0.0:$PORT` 监听，再执行第一次数据准备。第一次准备完成前，`/portfolio` 与 `/portfolio.md` 返回 503 和「数据准备中」提示页，并带 `Retry-After`；`/` 返回带等待界面的主页，`/api/graph` 返回 503 JSON。第一次准备失败时进程以非零状态退出。
- 后续刷新有三个来源。用户请求进入时，距上次刷新超过 `refreshOnRequestAfterMinute` 分钟就后台刷新一次。进程每 10 分钟检查一次北京时间，处理当前时间之前最近的固定时刻，每个时刻当天最多处理一次，且距上次刷新达到 `refreshScheduleMinGapMinute` 分钟才执行刷新，触发时间最多延迟 10 分钟。用户也可以点击刷新按钮，受 `refreshCooldownMinute` 冷却限制。
- `/api/status` 轮询和静态资源请求不算用户活跃，不参与上述判断。
- 新快照生成后，页面提示有新数据，由用户决定是否重新查询。
- 用户通过 `GET /portfolio?holding=` 提交持仓。服务端匹配板块后返回语义 HTML，正文是渲染后的上下文 Markdown。

```mermaid
sequenceDiagram
    participant U as 浏览器
    participant W as Hono 路由
    participant R as RefreshRunner
    participant S as SnapshotStore
    participant L as 大语言模型
    U->>W: GET /portfolio?holding=...
    W->>S: current()
    S-->>W: 当前快照版本 G1
    W-->>U: 语义 HTML（版本 G1）
    U->>W: POST /api/refresh
    W->>R: trigger()
    R-->>W: RefreshTicket(state=started)
    W-->>U: 202，页面仍显示 G1
    R->>R: 拉取上游并构建 Snapshot，成功后把 current 替换为 G2
    U->>W: GET /api/status
    W-->>U: latest=G2，页面提示有新数据
    U->>W: POST /api/chat（generation=G1）
    W->>S: get(G1)
    W->>W: 用 G1 重新执行 captureOf 与 renderContext，生成页面 Markdown
    W->>L: 流式请求
    L-->>U: SSE 流式回答
```

## 刷新工作流

`src/server/pipeline.ts` 自行编排，不使用 Agent 框架。搜索意图生成、两阶段标题打分、补充查询规划与语料摘要使用 `llm.pipelineModel`。详细影响分析与行情复盘使用 `llm.analysisModel`。全部模型调用使用在线推理（常规）模式。一次刷新的步骤：

1. 基础数据分三个并发批次拉取。第一批并行拉取板块列表、全量股票列表、最近一个有数据的申万行业日期（当天收盘前接口返回空，向前最多查 10 天）、指数日 K、申万行业日行情、板块日线、前后三个月交易日历、市场快照、大盘资金流与全市场股票快照。第一批结束后先合并交易日历并计算交易日锚点，第二批按锚点并行拉取申万二三级行业、当日涨停、跌停、炸板、前一交易日涨停、热榜与北向。第三批并行拉取每个申万一级行业的成份股和全部申万行业的估值指标。单个行业内的成份股原始记录会重复且部分记录缺少二三级代码，`FtshareClient.listSwConstituent` 按股票代码合并时优先保留非空归属；`buildSnapshot` 跨行业汇总时按 `row.code` 直接写入 `stock` 映射，后写入的行业覆盖先写入的行业。最后把全量股票列表中尚未出现的代码补入 `stock`，申万字段为 null。
2. 校验 `data/sector-map.json` 中的板块名都存在于板块列表。缺失时刷新失败。
3. 用 `p-limit(pipeline.sectorConcurrency)` 并发处理每个板块，先做到板块内新闻筛选：
   1. 收集语料：并行拉取五组数据。最近一天的板块事实最多 10 条，最近一天的板块洞察最多 10 条，影响力大于 90 的板块事实最多 5 条，影响力大于 90 的板块洞察最多 5 条，豆包搜索 `"<板块名> 最新"`。最近一天按自然日过滤。事实和洞察分别按发布时间倒序合并，有效日期排在未知日期之前。重复 id 保留较新版本，id 缺失时按标题去重。
   2. 生成搜索意图：模型通过方舟 Responses API 的 `json_schema` 结构化输出，固定生成 `pipeline.searchIntentPerSector` 条搜索意图。豆包语料仅用于生成搜索意图。
   3. 检索新闻：每条搜索意图请求 `pipeline.newsPerSearchIntent` 条 FTShare 新闻。北京时间 09:00 前筛选过去 8 小时，09:00 起筛选过去 3 小时，剔除无效时间、未来新闻和空白链接，空白标题使用正文前 50 个字补全。每条意图按发布时间倒序并按链接去重后最多保留 `pipeline.candidatePerSearchIntent` 条，合并 8 条意图时再次按链接去重并保留全部搜索意图关联，每个板块最多 40 条候选。
   4. 板块内标题打分：每条新闻的内容输入仅包含编号与标题，板块名称和关联搜索意图作为评分上下文，摘要、来源、发布时间、权威度和正文不作为新闻内容输入。候选按每 `pipeline.scoreBatchSize` 条一批分组，40 条候选最多 4 批，并行请求模型，结构化输出返回 id、分数和理由。相关度占 60 分，影响程度占 40 分。合并全部批次分数后按分数降序、发布时间降序、新闻键升序保留前 `pipeline.sectorNewsLimit` 条。
4. 跨板块合并：同一新闻被多个板块选中时，按链接或标题合并成一条，保留发布时间较新的记录，并记录它所属的全部板块及对应搜索意图。
5. 全局标题打分：合并后的新闻使用与板块内相同的标题打分规则，内容输入仅包含编号与标题，所属板块及搜索意图作为评分上下文，相关度占 60 分，影响程度占 40 分。按每 10 条一批并行请求模型，结构化输出返回 id、分数和理由，评分按全局新闻键关联，避免不同新闻共用原始 id 时互相覆盖。板块内与全局共用内部函数 `score_news_in_batch` 完成分批并行打分。所有批打完后归并，按分数降序、发布时间降序、`key` 升序取前 30 条。
6. 影响分析：每个板块按全局顺序筛选自己入选且进入全局前 30 的新闻。补充查询的事实和洞察复用同一合并规则，联网结果复用同一动态新闻窗口。影响分析输入包含当前时间与交易时段上下文，输出格式不限制，按 Markdown 原样保存。一个板块的新闻可能少于 3 条。
7. 全部板块成功后构建新的 `Snapshot` 并替换 `current`。板块语料、搜索意图新闻和豆包搜索超时时按空数据继续，单个板块的超时不影响其它并行板块和下游步骤。搜索意图生成失败会让本次刷新失败；板块内打分、全局打分、补充查询规划、语料摘要与影响分析失败时按空结果继续。板块列表、股票列表和申万行业属于基础数据，失败直接抛出。行情复盘 `reviewMarket` 只发起一次模型请求，不重试也不降级，失败同样中断刷新。刷新失败时不替换快照，错误记在内存中的刷新状态。`buildAnalysisData` 的解禁输入固定为空数组，解禁压力不来自刷新阶段。

新闻和知识共用发布时间解析，支持 `YYYYMMDD`、带时区 ISO 和不带时区 ISO。不带时区的日期时间按 `Asia/Shanghai` 的 `+08:00` 解释。无效或缺失时间记为未知，新闻剔除未知时间，知识把未知时间排在有效日期之后。

搜索意图生成、标题打分、补充查询规划与语料摘要的模型输出都走 `json_schema` 结构化输出，并通过 zod 校验。搜索意图数量不为 8 时本次刷新失败；打分、补充查询规划与语料摘要出现未知 id、重复 id 或数量不一致时按空结果继续。

上游与模型的重试规则：

- `FtshareClient` 对 HTTP 429、502、503、504 以及网络错误和超时按 1 秒、2 秒退避重试，最多 3 次，响应解析错误直接抛出。`notFoundAsEmpty` 让 HTTP 404 返回空数组，`badRequestAsEmpty` 让 HTTP 400 返回空数组，用于非当前交易日、北交所代码和非涨停股票的合法空状态。板块语料请求另带 `emptyOnFailure`，最终失败返回空数组。非成功响应会读取响应体里的 `message` 作为错误原因，上游把数据缺失与参数错误都放回 HTTP 400，只有响应体能区分两者。
- 技术因子用 `stockFactorLatest` 按候选交易日逐日向前回退。候选日期来自快照交易日历，今天始终排在第一位，日历缺失时按自然日向前。上游返回「行情数据源或计算暂不可用」或「目标日期无有效行情」时跳过该日期，其他错误原样抛出。全部候选都无数据时返回空值，由调用方把因子置为 null 并记录提示。
- `DoubaoClient.searchWeb` 复用 `ftshare.timeoutMs` 作为超时，任何失败都打印警告并返回空数组。
- `LlmClient` 的模型任务除行情复盘和流式问答外最多重试 3 次。`streamAnswer` 固定传 `reasoning_effort: "none"`，关闭模型思考。

```mermaid
flowchart TD
    A[拉取板块、申万、股票、成份股] --> B[校验映射表板块名]
    B --> C[五组语料并行收集]
    C --> D[固定8条搜索意图结构化输出]
    D --> E[每意图请求50条，动态窗口筛选后保留5条]
    E --> F[合并去重至多40条候选，分批并行标题打分取前3]
    F --> G[跨板块按链接合并]
    G --> H[每10条一批并行标题打分]
    H --> I[按分数和时间取全局前30]
    I --> J[影响分析 Markdown]
    J --> K[替换 current]
```

## 时间上下文与交易时段

以服务端当前时间为准，`src/server/analysis.ts` 的 `trading_session_of` 按 `Asia/Shanghai` 的日期和时分判断交易时段，`systemContextOf` 生成包含 `YYYY-MM-DD HH:mm`、星期、是否交易日、交易时段、数据口径和交易日锚点的文本。前端设备时间不参与计算。

| 时间范围 | 交易时段 | 数据口径 |
|---|---|---|
| 非交易日 | 非交易日 | 使用最近交易日的收盘数据 |
| 交易日 09:30 前 | 盘前 | 忽略当日尚未产生的零值和占位数据，使用上一交易日的收盘数据 |
| 09:30 至 11:30 | 上午盘中 | 使用当日实时数据，注明数据时刻 |
| 11:30 至 13:00 | 午间休市 | 使用当日上午已经产生的数据，数据截至 11:30 |
| 13:00 至 15:00 | 下午盘中 | 使用当日实时数据，注明数据时刻 |
| 15:00 起 | 收盘后 | 使用当日收盘数据 |

盘前和非交易日的交易日锚点指向实际使用的上一交易日或最近交易日。同一份时间文本传给搜索意图生成、板块影响分析和行情复盘；问答与 `POST /api/context` 每次请求按服务端当前时间重新计算。全量线索墙的 `KnowledgeGraph.systemContext` 由 `graphOf` 按快照生成时刻计算。外部 Agent 通过 `POST /api/context` 与页面 `pre#agent-context` 读取本次请求对应的北京时间和交易时段。

## 快照结构

`Snapshot` 放在进程内存中，生成后不可变。

| 字段 | 内容 |
|---|---|
| `generation` | 快照版本号 |
| `generatedAt` | 生成时间 |
| `brief` | `Map<SectorName, SectorBrief>`，含搜索意图、事实、洞察、评分新闻、语料摘要与影响分析 |
| `stock` | `Map<StockCode, Stock>` |
| `stockByName` | `Map<string, StockCode>` |
| `swToSector` | `Map<SwCode, SectorName[]>`，来自映射表 |
| `sw` | `Map<SwCode, SwIndustry>` |
| `market` | `MarketData \| null`，可选市场快照、资金流、热榜与分析 |
| `index` | `IndexPoint[]`，指数最新点位 |
| `indexCandles` | 可选 `Map<string, Candle[]>`，指数日 K |
| `swMetric` | `Map<SwCode, SwMetric>`，申万行业估值指标 |
| `boardQuote` | `Map<SectorName, string>`，板块行情摘要 |
| `board` | 可选 `Map<string, BoardOhlc>`，板块日线行情 |
| `calendar` | `TradeDate[] \| null`，上个月、当前月与下个月合并去重后的交易日历 |
| `analysisData` | 可选 `MarketAnalysisData`，刷新阶段计算的市场分析与完整交易日锚点 |
| `rank` | 可选 `Map<SwCode, RankMember[]>`，全市场截面按申万一到三级归属分组的行业成员，pipeline 始终写入 |

`data/sector-map.json` 在构建时复制到 `dist/data/`，运行时只读加载进内存，之后不再写文件。平台要求应用目录只读，只读加载打包在产物里的配置符合这个约束。映射表由人工维护，键为申万行业代码，值为板块名数组。`scripts/build-sector-map.ts` 按名称二元组重合生成候选写入 `data/sector-map.candidate.json`，人工筛定后写入定稿文件，脚本不覆盖定稿文件。运行时用股票的申万一到三级代码查询映射表。

`SnapshotStore` 持有 `current`，并按 `generation` 保留近期快照。JavaScript 单线程执行，替换 `current` 是一次赋值。正在处理的请求已经拿到旧对象，继续读取旧数据。

生成时间超过 `retainMinute` 的历史快照会被清理。`current` 始终保留。请求的版本不存在时返回 410。

`RefreshRunner.trigger()` 返回三种状态：

- `started`：已开始一次新的刷新。
- `running`：已有刷新正在执行。
- `fresh`：当前快照生成时间距今不足 `refreshCooldownMinute`。

## 持仓匹配规则

`captureOf(snapshot, graph, watch)` 计算自选捕获，`parseHolding` 负责切分输入。

1. `parseHolding` 按换行、逗号、顿号、空格切分，去掉空项并按首次出现顺序去重。
2. 每项先按 6 位代码匹配股票，再按完整股票名匹配。失败时 `holding` 中该项的 `stock` 为 null，`recognized` 为 false。
3. 每只识别出的股票生成股票节点、事件节点和估值节点，事件与估值通过 `attach` 边挂在股票下。
4. 成份股命中：用股票的申万一到三级代码生成 `constituent` 边，连接股票与申万行业节点；三级到二级、二级到一级之间补 `parent` 边。全量线索墙缺少某个申万节点时按 `snapshot.sw` 补建。
5. 提及命中：在板块入选新闻的标题和摘要中查找完整股票名，命中时生成 `mention` 边，`note` 记录片段与高亮位置。
6. `capture_within_hop` 从每只自选股出发，在合并后的线索墙上遍历，普通边按无向边计一跳，`attach` 按宿主到附属方向计零跳，最多三条普通边。返回每个捕获节点对应的根股票集合。

日 K 由 `QuoteCache` 按 `代码|根数` 缓存 `quote.cacheSecond` 秒。详情面板取 `quote.panelCandleDay` 根，问答上下文取 `quote.candleDay` 根。

请求级缓存还有四组，都定义在 `src/server/app.tsx`。自选详情 `WatchDetailStore` 缓存 24 小时，包含因子、解禁、千股千评、涨停简报、涨停归因、估值与日度资金流。涨停简报按交易日缓存 60 秒。个股实时快照与日内分钟资金流按代码缓存 60 秒。实时市场节点按快照版本缓存 60 秒。自选详情与市场节点都复用在途请求，同一只股票或同一代次的并发调用只发起一次上游请求，失败结果不写入缓存。

自选详情的七个数据项各自独立降级。单项失败只让该项留空，名称与原因写入事件节点的 `unavailable`，页面与问答上下文都会显示，不再让整只股票的加载失败。因子、千股千评都带 `asOf` 日期。当日分钟资金流为空时用最近一个交易日的日度资金流收盘值代替，`source` 标为 `dailyClose`，只有合计净额，分单档明细留空。盘前快照的 `open`、`high`、`low` 为 null 时判定当日尚未开盘，涨跌幅与振幅、换手率留空，时刻按最近日 K 标注为上一交易日收盘。

## 线索墙结构

节点类型共 11 类：`market`、`unlock`、`index`、`sw`、`sector`、`stock`、`event`、`valuation`、`rank`、`news`、`analysis`。`graphOf` 按快照构建全量线索墙，不含股票、事件和估值节点，这三类由 `captureOf` 在请求时生成。板块搜索意图以 `搜索意图 <query>：<where>` 字符串写入对应 `sector` 节点的 `description`。`market` 承载市场状态、风格轮动、涨停情绪、行业当日强弱、行业趋势与估值象限、涨停主线、行情复盘，`unlock:CN` 承载解禁压力。当前时间、交易时段与交易日历存放在 `KnowledgeGraph.systemContext`，由 `graphOf` 按快照生成时刻计算。

普通边按无向边计一跳。`attach` 只允许从宿主节点向附属节点遍历且计零跳，用于 `market → index`、`market → unlock`、`sw → rank`、`stock → event`、`stock → valuation`，避免从附属节点向宿主扩散。

其余边类型为 `constituent`、`parent`、`map`、`belong`、`analyze`、`cite`、`mention`。前端用 sigma 和 graphology 渲染线索墙，点击节点或边打开详情。日 K 用 SVG 自绘。亮起规则在 `src/shared/context.ts` 的 `litOf`，前后端共用。

## 上下文与问答

`POST /api/context` 与 `POST /api/chat` 都接受 `{generation?, selection?, select?}`，问答另外要求 `question`，并可携带 `history`。省略 `generation` 时使用最新快照。后端用同一快照重新执行 `captureOf`，等待自选详情全量载入，再执行 `litOf` 与 `renderContext` 生成 Markdown。每次请求计算一次 `systemContextOf(snapshot.calendar ?? [], new Date())`，并把它传给全部退化渲染。`GET /api/capture` 同样等待全量载入，缓存只跳过新鲜且完整的股票代码。

`selection` 直接描述 `watch`、`kind`、`include`、`exclude`、`all`、`section`。`select` 面向代理程序，设计语义如下：

| 字段 | 设计语义 |
|---|---|
| `watch` | 关注股票代码或名称 |
| `scope.index` | `"default"` 使用标准基准指数，`"none"` 不含指数，数组指定指数代码 |
| `scope.sector` | `"related"` 使用自选归属板块，`"all"` 使用全部板块，`"none"` 不含板块，数组指定板块名 |
| `content` | 内容类型清单；`market.unlock` 点亮解禁压力子节点，解禁压力默认熄灭 |
| `include`、`exclude` | 额外加入或最终排除的节点编号 |

`resolve_select` 把 `select` 解析成渲染用的 `selection`：`scope.index` 决定指数范围，`scope.sector` 决定板块与申万行业范围，`content` 决定点亮的节点类型与股票细分段落，`include` 与 `exclude` 分别额外加入和最终排除节点。`market.unlock` 映射为 `unlock` 节点类型。范围之外与类型之外的节点写入手动排除。`selection` 与 `select` 同时出现时，`selection` 优先。`systemContext` 独立渲染，不受这些选择字段影响。

范围计算还有三条固定规则。自选股票本身与其事件、估值节点始终在范围内。自选股通过 `mention` 边直接提到的新闻独立进入范围，不受 `scope.sector` 限制。`scope.sector` 为 `related` 或 `all` 时，自选股自身的申万归属节点也进入范围，申万节点再通过 `attach` 边带上行业排行节点。

`POST /api/context` 与问答共用 `contextOf`，不调用大模型。响应含 `generation`、`generatedAt`、`maxContextChar`、`select`、`markdown`、`digest`，其中 `select` 回显请求中的 `select` 或 `null`。解禁压力默认熄灭，点亮 `unlock:CN` 后渲染正文与节点编号。`systemContext` 始终位于 `# 上下文` 之后、快照版本之前，包含请求发生时的北京时间、交易时段、数据口径和交易日历，空选择与退化渲染同样保留。

`POST /api/chat` 使用 `llm.chatModel` 流式生成回答。系统提示词由 `answerPrompt` 生成，包含回答范式、`@a2ui/agent` 根据 `src/shared/answer-catalog.ts` 生成的组件签名与本轮模式说明。模型输出中的 `<a2ui>` 块由 `AnswerStream` 编译、校验并填充，SSE 依次发送：

| 事件 | 内容 |
|---|---|
| `context` | 上下文统计 `digest` |
| `web` | 展开轮的联网资料列表，提问轮不发送 |
| 默认 `message` | 回答文本增量 |
| `a2ui` | 一条 `createSurface` 消息，根组件属性已由服务端填充 |
| `reject` | `{surfaceId, reason}`，该卡片不显示，其余内容照常显示 |
| `raw` | 模型原始输出全文 |
| `done` | 结束标记 |

请求体带 `expand: {origin, query}` 时，服务端并行搜索原问题与所选方向，按链接去重后保留前 `chat.webSearchCount` 条，编号为 `web:1` 起，作为「联网资料」一节追加到上下文末尾。联网资料只属于这一轮回答。

多轮追问由客户端把此前的 `user`、`assistant` 消息按时间顺序放入 `history`。服务端在系统提示后展开这些消息，再把本轮上下文与问题组成最后一条 `user` 消息。服务端不保存会话，每轮都按请求中的快照和选择重新渲染上下文。

上下文字符数超过 `llm.maxContextChar` 时，`degrade_of` 依次尝试完整档和三批裁剪：

1. 批次一排除 `rank`，并压缩个股因子与资金流。
2. 批次二再排除 `event`，日 K 从 10 根降为 5 根，指数只保留摘要。
3. 批次三把每个板块的新闻降为最多一条。

首个满足上限的档位会被采用。三批后仍超限时返回第三档结果，并设置 `digest.degraded.over: true`。`digest.degraded.batch` 记录执行的批次数。两个接口都不因上下文长度返回 413，问答继续调用模型。版本不存在返回 410。每个 IP 每分钟 `chat.ratePerMinute` 次，全站每日 `chat.dailyRequestLimit` 次，超限返回 429。

## 密钥安全

三个密钥只存在于服务端环境变量：

| 环境变量 | 唯一读取模块 |
|---|---|
| `FTSHARE_API_KEY` | `src/server/source/ftshare.ts` |
| `DOUBAO_SEARCH_API_KEY` | `src/server/source/doubao.ts` |
| `ARK_API_KEY` | `src/server/llm.ts` |

`src/server/config.ts` 只检查这三个变量是否存在，不读取它们的值。缺失时打印变量名并以非零状态退出。`src/client/` 不使用 `process.env` 和 `import.meta.env`。`build.sh` 扫描 `dist/` 与 `__trae_deploy_assets__/`，产物中出现任一非空密钥值时构建失败。

## 代码结构

### 顶层目录

| 路径 | 职责 | 入口 |
|---|---|---|
| `src/server/` | Node.js 服务端：配置、刷新、快照、路由、渲染、模型调用与上游客户端 | `src/server/main.ts` |
| `src/client/` | Preact 浏览器端：对话、线索墙、详情面板与图表 | `src/client/main.tsx` |
| `src/shared/` | 前后端共用的领域类型、纯函数与回答卡片目录 | 无独立入口，被两端导入 |
| `test/` | Vitest 测试，覆盖服务端流程、共享函数与客户端状态 | `vitest.config.ts` |
| `scripts/` | 构建、部署配置、密钥扫描、板块映射候选与问答评测脚本 | 各脚本独立运行 |
| `data/` | 运行时只读数据：板块与申万行业映射定稿及候选 | `data/sector-map.json` |
| `docs/` | 架构、开发、界面与线索墙文档 | `docs/architecture.md` |
| `.agents/skills/` | 本地技能包，供开发工具读取，不参与构建 | 无 |
| `.trae/` | 开发工具配置 | 无 |

根目录文件：`package.json` 声明脚本与依赖，`config.json` 保存运行配置，`build.sh` 与 `run.sh` 负责构建和启动，`tsconfig.json`、`vite.config.ts`、`vitest.config.ts` 负责类型检查、前端构建与测试，`.npmrc` 指定 npm 源，`.env.example` 列出三个密钥变量。

### 服务端模块

| 文件 | 职责 | 关键导出 | 依赖 |
|---|---|---|---|
| `src/server/main.ts` | 进程入口：加载配置、组装客户端与存储、监听端口、首次刷新、启动调度 | 无导出，直接执行 | `config`、`app`、`asset`、`llm`、`refresher`、`snapshot`、`source/*` |
| `src/server/config.ts` | 读取 `config.json`，用 zod 校验，检查三个密钥是否存在，读取 `PORT` | `AppConfig`、`loadConfig`、`portFromEnv` | `node:fs`、`zod` |
| `src/server/app.tsx` | Hono 应用：全部路由、请求校验、限流、上下文渲染、自选详情缓存、实时市场节点、SSE 问答 | `createApp`、`AppDeps` | `analysis`、`answer`、`asset`、`config`、`graph`、`llm`、`match`、`page`、`prompt/answer`、`quote`、`refresher`、`render`、`resolve`、`snapshot`、`source/*`、`shared/*` |
| `src/server/pipeline.ts` | 刷新工作流：基础数据、板块语料、搜索意图、新闻检索与动态筛选、板块内标题打分、跨板块合并、全局标题打分、影响分析、快照组装 | `buildSnapshot`、`collectNewsSupplement`、`filter_recent_news`、`merge_sector_candidate`、`sector_score_item`、`rank_sector_news`、`chunk`、`mergeGlobalNews`、`rankGlobalNews`、`topNewsForDraft`、`PipelineError`、`PipelineDeps`、`SectorDraft`、`SearchIntentNews`、`SectorCandidate` | `analysis`、`llm`、`source/*`、`shared/model`、`p-limit`、`data/sector-map.json` |
| `src/server/snapshot.ts` | 进程内快照存储，按版本保留近期快照 | `SnapshotStore` | `shared/model` |
| `src/server/refresher.ts` | 刷新调度：请求触发、固定时刻、冷却、状态 | `RefreshRunner`、`needRequestRefresh`、`dueScheduledRefresh`、`beijingClock`、`RefreshStatus`、`BeijingClock` | `config`、`pipeline`、`snapshot`、`shared/model` |
| `src/server/analysis.ts` | 市场分析的纯计算：市场快照、资金流、热榜、交易时段、交易日锚点、行业强弱、估值象限、涨停主线、解禁压力、复盘输入 | `buildAnalysisData`、`marketSnapshotOf`、`marketFlowOf`、`hotListOf`、`calendarOf`、`trading_session_of`、`tradeDateAnchor`、`systemContextOf`、`boardQuoteText`、`MarketAnalysisInput`、`MarketAnalysisResult`、`MarketAnalysisText`、`SectorMarketInput`、`TradeDateAnchor`、`TradingSession`、`TradingSessionKind` | `shared/model` |
| `src/server/match.ts` | 自选解析与捕获：股票、事件、估值、申万、提及、三跳遍历，申万节点缺失时补建 | `captureOf`、`parseHolding` | `shared/context`、`shared/model` |
| `src/server/graph.ts` | 全量线索墙构建与 JSON 缓存 | `graphOf`、`graphJson` | `analysis`、`shared/model` |
| `src/server/quote.ts` | 批量缓存与日 K 缓存 | `TypedCache`、`QuoteCache` | `config`、`source/ftshare`、`shared/model` |
| `src/server/render.ts` | 把亮起节点渲染成上下文 Markdown，渲染联网资料 | `renderContext`、`renderWebSection` | `shared/model`、`shared/answer-catalog` |
| `src/server/resolve.ts` | 把代理的 `select` 解析成渲染用的 `selection` | `CONTENT_IDS`、`complete_select`、`resolve_select`、`AgentSelect`、`ResolvedSelect` | `match`、`shared/context`、`shared/model` |
| `src/server/answer.ts` | 把模型流式输出编译成文本、卡片与拒绝事件 | `AnswerStream`、`AnswerEvent`、`AnswerSource` | `shared/answer-catalog`、`hydrate` |
| `src/server/hydrate.ts` | 把模型写的编号与短句填充成前端可直接渲染的卡片参数 | `HYDRATE`、`HydrateReject`、`AnswerSource` | `shared/answer-catalog`、`shared/model` |
| `src/server/asset.ts` | 解析 Vite 构建清单，返回脚本、样式与静态文件根目录 | `resolveAsset`、`AssetLocation` | `node:fs` |
| `src/server/page.tsx` | 服务端 HTML 页面：主页、持仓页、节点文档页 | `homePage`、`portfolioPage`、`docPage`、`assetTags` | 无 |
| `src/server/llm.ts` | 方舟模型客户端：结构化输出、重试、流式问答 | `LlmClient`、`ScoreItem` | `config`、`analysis`、`prompt/*`、`shared/model` |
| `src/server/source/ftshare.ts` | FTShare 上游客户端：限速、重试、分页、字段归一化 | `FtshareClient`、`FtshareError` | `config`、`shared/model` |
| `src/server/source/doubao.ts` | 豆包搜索客户端 | `DoubaoClient`、`DoubaoError` | `config`、`shared/model` |
| `src/server/prompt/keyword.ts` | 搜索意图提示词 | `SEARCH_INTENT_PROMPT` | 无 |
| `src/server/prompt/score.ts` | 标题打分提示词 | `SCORE_PROMPT` | 无 |
| `src/server/prompt/analysis.ts` | 影响分析、补充查询、语料摘要提示词 | `ANALYSIS_PROMPT`、`NEWS_QUERY_PROMPT`、`NEWS_EVIDENCE_PROMPT` | 无 |
| `src/server/prompt/answer.ts` | 问答系统提示词 | `answerPrompt` | `shared/answer-catalog` |

### 客户端模块

| 文件 | 职责 | 关键导出 | 依赖 |
|---|---|---|---|
| `src/client/main.tsx` | 浏览器入口：挂载 `App`，调用 `boot` | 无导出 | `app`、`theme.css` |
| `src/client/app.tsx` | 视图骨架、快捷键、`mock=1` 与 `holding` 参数 | `App`、`boot` | `graph/canvas`、`panel/panels`、`state/store`、`mock` |
| `src/client/api.ts` | HTTP 客户端与 SSE 解析 | `liveApi`、`read_answer_stream`、`ChatBody`、`CaptureResponse`、`StatusBody`、`AnswerStreamHandler`、`ClientApi` | `shared/answer-catalog`、`shared/model` |
| `src/client/mock.ts` | 模拟 API，地址带 `mock=1` 时替换 `liveApi`，上下文渲染复用服务端的 `renderContext` | `mockApi` | `fixture`、`api`、`shared/context`、`shared/model`、`shared/answer-catalog`、`server/render` |
| `src/client/fixture.ts` | 模拟线索墙、股票、日 K、捕获与详情 | `fixtureGraph`、`fixtureStock`、`candleOf`、`fixtureCapture`、`fixtureDetail` | `shared/model`、`shared/context` |
| `src/client/state/store.ts` | 全局信号、选择持久化、视图属性切换、快照加载、捕获刷新、上下文文档拉取 | `api`、`graph`、`capture`、`selection`、`status`、`view`、`density`、`font_size`、`merged`、`lit`、`size`、`apply_view`、`request_view`、`load`、`reloadCapture`、`setWatch`、`set_kind_lit`、`reset_selection`、`toggleNode`、`openTarget`、`open_clue`、`ask_about`、`watch_context_doc` 等 | `shared/context`、`shared/model`、`api`、`state/context-doc` |
| `src/client/state/context-doc.ts` | 上下文文档状态机、DOM 载体文本、状态摘要、防抖 | `AGENT_CONTEXT_DOM_ID`、`CONTEXT_DEBOUNCE_MS`、`ContextDocState`、`context_doc_reduce`、`context_carrier_text`、`context_block_summary`、`create_debounce` | `shared/model` |
| `src/client/panel/panels.tsx` | 对话面板、顶栏、图例、线索墙控件、悬停卡、详情、高级面板、上下文载体、加载页 | `ChatPanel`、`TopBar`、`Legend`、`WallControls`、`NodeHoverCard`、`Detail`、`Advanced`、`AgentContextCarrier`、`LoadingPage` | `shared/graph-kind`、`shared/codes`、`shared/model`、`api`、`answer/answer-view`、`chart/candle-chart`、`state/context-doc`、`state/store` |
| `src/client/graph/canvas.tsx` | sigma 与 graphology 线索墙渲染、布局、悬停、聚焦 | `GraphCanvas` | `sigma`、`graphology`、`shared/graph-kind`、`shared/model`、`state/store` |
| `src/client/chart/candle-chart.tsx` | SVG 日 K 图 | `CandleChart` | `chart/candle-layout`、`shared/model` |
| `src/client/chart/candle-layout.ts` | 日 K 几何布局 | `candleLayout`、`CandleBox`、`CandleShape`、`CandleLayout` | `shared/model` |
| `src/client/answer/answer-view.tsx` | 回答正文渲染：Markdown、线索胶囊、联网资料、卡片 | `AnswerView`、`render_answer`、`ChatMessage`、`ChatMessageState` | `dompurify`、`marked`、`shared/answer-catalog`、`state/store`、`answer/card-view` |
| `src/client/answer/card-view.tsx` | 九种回答卡片的视图，卡片内正文复用 answer-view 的 `render_answer`，两个文件互相依赖 | `CARD_VIEW`、`CardViewProps` | `shared/answer-catalog`、`answer/answer-view` |
| `src/client/theme.css` | 全局样式与响应式布局 | 无导出 | 无 |

客户端运行约定：

- 地址参数 `mock=1` 让 `boot` 用 `mockApi` 替换 `liveApi`，`holding` 参数在启动时写入自选，`view=wall` 通过 `apply_view` 覆盖初始视图。
- `localStorage` 持久化五个键：`ftpa.selection` 保存选择，`ftpa.selectionVersion` 保存选择结构版本，`ftpa.view`、`ftpa.density`、`ftpa.fontSize` 保存视图、密度与字号。
- 快捷键 `1` 切到对话视图，`2` 切到线索墙视图，`Escape` 从线索墙返回对话，输入框聚焦或弹层打开时不生效。
- `App` 只在初次渲染时通过 `view.peek()` 读取视图。`request_view` 调用 `apply_view` 直接更新 `.workspace` 的 `data-view`、两个面板的 `inert` 和 `view` 信号，顶栏根据信号更新选中状态，两个面板保持挂载。`theme.css` 用 `opacity` 过渡完成交叉淡入，`prefers-reduced-motion: reduce` 关闭过渡。视图切换不请求数据。
- 显式焦点目标位于原生 popover 内时，`focus_view` 等待弹层在 effect 中打开后再聚焦。普通切换在下一动画帧聚焦目标视图的第一个控件。
- 页面常驻 `pre#agent-context` 元素保存当前上下文 Markdown，`data-status` 标记 `ready`、`loading`、`error`、`idle`、`degraded`，对话窗收起时该元素仍在文档中。

### 共享模块

| 文件 | 职责 | 关键导出 |
|---|---|---|
| `src/shared/model.ts` | 品牌类型、领域类型、节点与边类型、快照、捕获、选择、退化档 | `SectorName`、`StockCode`、`SwCode`、`NodeId`、`NodeKind`、`EdgeKind`、`NodeBody`、`Snapshot`、`Capture`、`ContextSelection`、`RenderLimit`、`LIMIT_FULL`、`DEGRADE_STEP`、`DEFAULT_CONTENT` 等 |
| `src/shared/context.ts` | 前后端共用的图算法与选择计算 | `mergeCapture`、`capturedMap`、`capture_within_hop`、`WATCH_CAPTURE_HOP`、`selection_with_kind`、`litOf`、`contextSize`、`degrade_of` |
| `src/shared/codes.ts` | 从文本提取六位股票代码 | `extractStockCodes` |
| `src/shared/graph-kind.ts` | 节点与边的中文标签、颜色、绘制顺序 | `NODE_KIND`、`EDGE_KIND`、`UNLIT_COLOR` |
| `src/shared/answer-catalog.ts` | 回答卡片目录、zod 模型、线路参数、结构校验、目录文档 | `ANSWER_CATALOG_ID`、`BASIC_CATALOG_ID`、`ANSWER_CATALOG`、`wireOf`、`catalogDocOf`、`layoutOf`、`limitPctOf`、`MOVER_BOUND`、`WebSource`、`WireCard`、`AnswerPart` |

### 依赖方向

```mermaid
flowchart LR
    shared[src/shared]
    server[src/server]
    client[src/client]
    upstream[FTShare / 豆包 / 方舟]
    browser[浏览器 API]
    server --> shared
    client --> shared
    server --> upstream
    client --> browser
    client -. HTTP .-> server
    client -. mock 复用 renderContext .-> server
```

生产代码里 server 与 client 只共同依赖 shared。唯一的跨端源码引用是 `src/client/mock.ts` 导入 `src/server/render.ts`。`src/client/app.tsx` 静态导入 `mock.ts`，这段服务端代码会随前端构建打包，运行时只有地址带 `mock=1` 才启用。

服务端内部：

```mermaid
flowchart TD
    main[main.ts] --> config[config.ts]
    main --> app[app.tsx]
    main --> asset[asset.ts]
    main --> refresher[refresher.ts]
    main --> snapshot[snapshot.ts]
    main --> llm[llm.ts]
    main --> source[source/*]
    app --> graph[graph.ts]
    app --> match[match.ts]
    app --> render[render.ts]
    app --> resolve[resolve.ts]
    app --> answer[answer.ts]
    app --> quote[quote.ts]
    app --> analysis[analysis.ts]
    app --> page[page.tsx]
    app --> asset[asset.ts]
    app --> source
    app --> llm
    refresher --> pipeline[pipeline.ts]
    refresher --> snapshot
    pipeline --> analysis
    pipeline --> llm
    pipeline --> source
    graph --> analysis
    resolve --> match
    answer --> hydrate[hydrate.ts]
    llm --> prompt[prompt/*]
```

客户端内部：

```mermaid
flowchart TD
    main[main.tsx] --> app[app.tsx]
    app --> panels[panel/panels.tsx]
    app --> canvas[graph/canvas.tsx]
    app --> store[state/store.ts]
    app --> mock[mock.ts]
    panels --> api[api.ts]
    panels --> answer_view[answer/answer-view.tsx]
    panels --> candle[chart/candle-chart.tsx]
    panels --> context_doc[state/context-doc.ts]
    panels --> store
    canvas --> store
    answer_view --> card_view[answer/card-view.tsx]
    card_view --> answer_view
    answer_view --> store
    store --> api
    store --> context_doc
    mock --> fixture[fixture.ts]
    mock --> api
    mock --> server_render[server/render.ts]
```

### 新功能放置位置

| 需求 | 放置位置 |
|---|---|
| 新增上游接口 | `src/server/source/ftshare.ts` 或 `src/server/source/doubao.ts`；在 `src/server/main.ts` 组装，在 `src/server/pipeline.ts` 或 `src/server/app.tsx` 调用 |
| 新增刷新步骤 | `src/server/pipeline.ts`；纯计算放进 `src/server/analysis.ts` |
| 新增模型任务 | `src/server/llm.ts` 增加方法，提示词放进 `src/server/prompt/<任务>.ts` |
| 新增 HTTP 路由 | `src/server/app.tsx`；HTML 页面放进 `src/server/page.tsx` |
| 新增节点类型 | `src/shared/model.ts` 的 `NodeKind` 与 `NodeBody`；`src/server/graph.ts` 或 `src/server/match.ts` 生成节点；`src/shared/graph-kind.ts` 补标签、颜色与 `NODE_KIND.order`；`src/server/render.ts` 补上下文渲染；`src/client/graph/canvas.tsx` 与 `src/client/panel/panels.tsx` 补绘制与详情 |
| 新增边类型 | `src/shared/model.ts` 的 `EdgeKind`；`src/server/graph.ts` 或 `src/server/match.ts` 生成边；`src/shared/graph-kind.ts` 补标签；`src/client/graph/canvas.tsx` 补线型 |
| 新增上下文选择字段 | `src/server/resolve.ts` 的 `AgentSelect` 与 `resolve_select`；`src/server/app.tsx` 的 `SELECT_SCHEMA`；`src/shared/model.ts` 的 `ContextSelection` |
| 新增回答卡片 | `src/shared/answer-catalog.ts` 扩展 `AnswerComponent`、`ModelProps`、`WireProps`，补 zod 模型、线路参数与目录；`src/server/hydrate.ts` 的 `HYDRATE` 补填充；`src/client/answer/card-view.tsx` 的 `CARD_VIEW` 补视图 |
| 新增前端面板 | `src/client/panel/panels.tsx`；状态放进 `src/client/state/store.ts`；挂载点放进 `src/client/app.tsx` |
| 新增图表 | `src/client/chart/` |
| 新增配置项 | `config.json`、`src/server/config.ts` 的 zod schema、本文配置表 |
| 新增测试 | `test/<模块>.test.ts`，由 `vitest.config.ts` 收集 |

### 测试与脚本

`test/` 下 20 个测试文件：

| 文件 | 覆盖内容 |
|---|---|
| `test/answer-catalog.test.ts` | 回答组件目录、区域排版、涨跌停幅度推算 |
| `test/answer-stream.test.ts` | 回答流编译与卡片填充 |
| `test/answer-view.test.ts` | 卡片化回答渲染 |
| `test/chat-reasoning.test.ts` | 问答思考参数 |
| `test/chat-stream.test.ts` | `read_answer_stream` 的 SSE 解析 |
| `test/codes.test.ts` | `extractStockCodes` |
| `test/context.test.ts` | `mergeCapture`、`litOf`、`capture_within_hop`、`selection_with_kind`、`degrade_of`、`contextSize` |
| `test/context-doc.test.ts` | 上下文文档状态机、载体文本、状态摘要、防抖与拉取接线 |
| `test/config.test.ts` | `loadConfig` 与问答配置 |
| `test/refresher.test.ts` | 刷新触发条件、北京时钟、固定时刻刷新、模型失败时的快照发布 |
| `test/pipeline.test.ts` | 动态新闻筛选、搜索意图候选合并、两阶段标题打分、跨板块新闻归并、问答时间规则、市场分析交易日与行业成员 |
| `test/source-timeout.test.ts` | 上游失败按空数据处理 |
| `test/graph.test.ts` | `graphOf` 与 `captureOf` |
| `test/render.test.ts` | `renderContext` |
| `test/route.test.ts` | 线索墙路由联动、上下文文档路由、卡片化回答路由 |
| `test/news-analysis.test.ts` | 新闻分析结构化输出 |
| `test/news-supplement.test.ts` | 新闻补充查询 |
| `test/knowledge-id.test.ts` | 知识编号解析 |
| `test/candle-layout.test.ts` | `candleLayout` |
| `test/topbar.test.ts` | 顶栏快捷编辑自选 |

`test/sector-map.json` 是测试用映射表。

`scripts/` 下 5 个脚本：

| 文件 | 作用 |
|---|---|
| `scripts/build-sector-map.ts` | 按名称二元组重合生成板块与申万行业候选，写入 `data/sector-map.candidate.json`，不覆盖定稿文件 |
| `scripts/make-deploy-config.ts` | 从环境变量生成 `deploy/execution-config.json` |
| `scripts/scan-secret.ts` | 扫描 `dist/` 与 `__trae_deploy_assets__/`，发现密钥值即失败 |
| `scripts/mock-server.ts` | 本地模拟服务，只提供页面和静态资源，API 由前端 `mockApi` 接管，地址为 `http://127.0.0.1:4173/?mock=1` |
| `scripts/answer-eval.ts` | 问答评测。默认请求 `http://localhost:8000`，默认题库 `scripts/answer-eval-question.json`，结果写入 `.scratch/answer-eval`，可用 `--base`、`--questions`、`--out` 覆盖 |

## 路由

| 方法与路径 | 作用 |
|---|---|
| `GET /` | 对话主视图，可切换线索墙。地址带 `mock=1` 时前端使用内置模拟数据 |
| `GET /api/graph` | 全量线索墙。支持 `ETag`，版本不存在时 410，无快照时 503 |
| `GET /api/capture` | 自选捕获与最近一根行情 |
| `POST /api/context` | 返回渲染后的上下文 Markdown 与统计，不调用模型。400、410、503 |
| `GET /api/stock/:code` | 股票详情与日 K |
| `GET /api/stock-search` | 按代码或名称搜索股票 |
| `GET /portfolio?holding=` | 语义结果，不加载前端脚本 |
| `GET /portfolio.md` | 仅自选捕获的 Markdown |
| `GET /doc/:id` | 单个节点的 Markdown 或 HTML。版本缺失时 410。当前实现把省略的 `generation` 解析为 0，因此不带 `generation` 的请求会查版本 0 并返回 410 |
| `POST /api/refresh` | 触发后台刷新，返回 202 |
| `GET /api/status` | 当前版本、刷新状态、最近一次错误，另含最近提交的选择 `selection`、自选详情代次 `captureGeneration` 与自选加载错误 `captureError` |
| `POST /api/chat` | SSE 问答。400、410、429；无快照时也返回 410，不区分 503；上下文超限自动退化 |
| `GET /llms.txt` | 说明 `holding`、`select`、上下文与问答接口 |
| `GET /_assets/:version/*` | 构建后的 JS、CSS 静态文件 |

`/portfolio` 与 `/doc/:id` 带 `Accept: text/markdown` 时返回 Markdown。

## 配置项

除三个密钥和 `PORT` 外，配置都在 `config.json`，启动时用 zod 校验。`pipeline.minInfluenceExclusive`、`pipeline.searchIntentPerSector`、`pipeline.newsPerSearchIntent`、`pipeline.candidatePerSearchIntent` 是字面量常量，只能取表中默认值，改成其他值会让启动校验失败。`asset.ts` 从环境变量 `TRAE_VERSION_ID` 读取静态资源版本，缺省为 `local`。

| 配置项 | 默认值 | 含义 |
|---|---|---|
| `PORT` | `8000` | 监听端口，必须与执行配置 `runtime.port` 一致 |
| `refreshOnRequestAfterMinute` | `60` | 请求进入时，距上次刷新超过该分钟数就刷新 |
| `refreshSchedule` | `["06:00", "10:00", "11:00", "12:00", "13:15", "14:15", "15:30", "19:30"]` | 每天北京时间固定检查更新的时刻 |
| `refreshScheduleMinGapMinute` | `60` | 距上次刷新达到该分钟数才在固定时刻执行刷新 |
| `refreshCooldownMinute` | `30` | 手动刷新冷却时间 |
| `retainMinute` | `120` | 快照保留时长 |
| `staleAfterMinute` | `90` | 多少分钟后标记过期 |
| `ftshare.baseUrl` | `https://market.ft.tech/gateway` | FTShare 地址 |
| `ftshare.timeoutMs` | `20000` | 单次请求超时 |
| `ftshare.minIntervalMs` | `20` | 相邻两次请求的最小间隔 |
| `ftshare.concurrency` | `4` | FTShare 并发数 |
| `doubao.url` | `https://open.feedcoopapi.com/search_api/web_search` | 豆包搜索地址 |
| `doubao.count` | `10` | 每个板块搜索条数 |
| `doubao.timeRange` | `OneDay` | 豆包上游发文时间范围，结果仍按动态新闻窗口过滤 |
| `pipeline.market` | `CN` | 板块市场过滤 |
| `pipeline.sectorConcurrency` | `12` | 同时分析的板块数 |
| `pipeline.factLimit` | `10` | 最近一天板块事实条数上限 |
| `pipeline.insightLimit` | `10` | 最近一天板块洞察条数上限 |
| `pipeline.influenceLimit` | `5` | 高影响力事实和洞察各自的条数上限 |
| `pipeline.minInfluenceExclusive` | `90` | 高影响力阈值，接口传 91，表示大于 90 |
| `pipeline.searchIntentPerSector` | `8` | 每个板块固定生成的搜索意图数量 |
| `pipeline.newsPerSearchIntent` | `50` | 每条搜索意图请求的 FTShare 新闻数量 |
| `pipeline.candidatePerSearchIntent` | `5` | 每条搜索意图筛选后保留的候选数量上限 |
| `pipeline.sectorNewsLimit` | `3` | 板块内标题打分保留的新闻条数上限 |
| `pipeline.scoreBatchSize` | `10` | 每组打分的新闻条数 |
| `pipeline.topNewsTotal` | `30` | 全局归并后保留的新闻条数 |
| `llm.baseUrl` | `https://ark.cn-beijing.volces.com/api/v3` | 方舟接口地址 |
| `llm.pipelineModel` | `deepseek-v4-1-flash-261017` | 搜索意图生成、标题打分、补充查询规划与语料摘要使用的模型 |
| `llm.analysisModel` | `deepseek-v4-1-flash-261017` | 详细影响分析与行情复盘使用的模型 |
| `llm.chatModel` | `deepseek-v4-1-flash-261017` | 页面问答模型 |
| `llm.maxContextChar` | `400000` | 问答上下文的字符数上限 |
| `quote.candleDay` | `10` | 问答上下文中的日 K 根数 |
| `quote.panelCandleDay` | `60` | 股票详情面板的日 K 根数 |
| `quote.cacheSecond` | `60` | 日 K 缓存秒数 |
| `chat.ratePerMinute` | `6` | 每个 IP 每分钟问答次数 |
| `chat.dailyRequestLimit` | `2000` | 全站每日问答次数 |
| `chat.webSearchCount` | `8` | 展开轮联网资料保留条数 |
| `chat.webTimeRange` | `OneWeek` | 展开轮联网搜索的时间范围，取 `OneDay`、`OneWeek`、`OneMonth`、`OneYear` 或 `YYYY-MM-DD..YYYY-MM-DD` |

## 包管理与部署

- `package.json` 声明 `"engines": { "node": ">=20 <21" }`。
- `.npmrc` 指定 `registry=https://registry.npmjs.org/`。`package-lock.json` 的 `resolved` 都来自这个源。
- `build.sh` 执行 `npm ci`，取 `TRAE_VERSION_ID` 作为资源版本（缺省 `local`，存在 `scripts/prepare-assets-version.mjs` 时以该脚本输出为准），按 `/_assets/<版本>/` 作为 `--base` 执行 Vite 构建，再用 esbuild 打包服务端。随后把 `__trae_deploy_assets__/assets` 复制到 `dist/assets`，并复制 `manifest.json`、`config.json`、`data/sector-map.json`、`run.sh`，最后运行 `scripts/scan-secret.ts` 扫描产物中的密钥。
- `asset.ts` 依次查找 `manifest.json` 与 `__trae_deploy_assets__/.vite/manifest.json`，分别对应生产构建与开发构建。
- `run.sh` 内容为 `exec node server.mjs`。
- `scripts/make-deploy-config.ts` 从本机环境变量生成 `deploy/execution-config.json`。两个 `runtime_key` 为 `nodejs20`，`runtime.port` 为 8000。
