# 卡片化回答开发文档

需求见 `.trae/specs/render-answer-card/spec.md`，设计见 `docs/answer-card.md`。本文按阶段列出改动文件与检验方法，每个阶段结束时 `npm run typecheck` 与 `npm test` 通过。

## 阶段一：依赖与组件目录

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `package.json`、`package-lock.json` | 增加 `@a2ui/agent@0.3.0`、`@a2ui/web_core@0.17.0`，用 `npm install` 写入锁文件 |
| `src/shared/answer-catalog.ts` | 新文件。`AnswerComponent`、`AnswerZone`、`TurnMode`、`ComponentSpec`、`ANSWER_CATALOG`、`ZONE_LIMIT`、`WireCard`、`AnswerPart`、`WebSource`、`layoutOf`，以及 `MOVER_BOUND`（三类节点的分档阈值）与 `limitPctOf`（涨跌停幅度推算） |
| `src/client/theme.css` | 增加 `--alert` |

`ANSWER_CATALOG` 中每个组件的 `model` schema 按 `docs/answer-card.md` 组件目录的参数顺序定义字段，字段顺序就是 Express 位置参数顺序。`description` 写入组件用途与字数限制，提示词从这里生成。

目录转为 A2UI catalog 文档的函数 `catalogDocOf()` 放在同一文件：用 zod 4 的 `z.toJSONSchema` 生成每个组件的 JSON Schema，在 `properties` 前加 `component: {const: 名称}`，`catalogId` 为 `https://ft-pa-sub.local/catalogs/answer/v1/catalog.json`，`protocolVersion` 为 `1.0`。

### 检验

1. `test/answer-catalog.test.ts`：用 `catalogDocOf()` 构造 `A2uiGenerator`，对九个组件各编译一段 Express 示例，断言产出的 `createSurface` 根组件属性与示例一致。这一步同时确认 zod 4 生成的 JSON Schema 能被 `@a2ui/agent` 读取。
2. `layoutOf` 用例：卡片先结论后论据、第一个卡片之前的文本、卡片之间的文本、结论区三个等级的稳定排序、拒绝部件不进入任何区域。
3. `limitPctOf` 用例：ST、`688`、`300`、`301`、北交所、主板各一例。

## 阶段二：上下文携带填充数据与联网资料

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/server/app.tsx` | `contextOf` 的入参增加 `web: WebSource[]`，返回值增加 `source: AnswerSource`，`source.node` 为最终一档渲染所点亮的节点，`source.candle` 包装现有 `quote.candle` |
| `src/server/render.ts` | 新增 `renderWebSection(web)`，生成「# 联网资料」一节，每条带标题、来源、发布时间、摘要与 `[[web:序号]]`；`contextOf` 把它接在退化渲染结果之后，字符数计入 `digest.char` |
| `src/server/app.tsx` | `AppDeps` 增加 `doubao: DoubaoClient`；新增 `searchExpand(doubao, expand, chatConfig)`：`Promise.all` 搜索 `origin` 与 `query`，按 `url` 去重，保留前 `webSearchCount` 条并编号 |
| `src/server/main.ts` | 把已有的 `doubao` 实例传给 `createApp` |
| `src/server/config.ts`、`config.json` | `chat` 增加 `webSearchCount`（整数，1 到 20，默认 8）与 `webTimeRange`（默认 `OneWeek`） |

`webTimeRange` 取豆包搜索的 `TimeRange` 枚举 `OneDay`、`OneWeek`、`OneMonth`、`OneYear`，或 `YYYY-MM-DD..YYYY-MM-DD` 区间。`/api/context` 不附带联网资料。

### 检验

1. `test/route.test.ts`：展开请求时 `contextOf` 的 markdown 以「# 联网资料」结尾，编号从 `web:1` 连续；同一链接只出现一次；`digest.char` 包含该节。
2. `test/config.test.ts`：缺少新配置项时 `loadConfig` 失败。
3. 联网搜索使用本地 HTTP 服务作为豆包上游，记录两次请求的 `Query` 与 `TimeRange`。

## 阶段三：编译、校验与填充

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/server/hydrate.ts` | 新文件。`HydrateReject` 与 `HYDRATE` 九项。数据型组件按 `docs/answer-card.md` 的填充规则读取 `AnswerSource`；编号不在 `source.node` 中时抛出 `HydrateReject`；InsightCard、DataTable、ExpandChoice、FollowUp 只做字数与结构校验后原样返回 |
| `src/server/answer.ts` | 新文件。`AnswerStream`：内部持有 `processor.openStream({afterRejectedBlock: "continue"})`；文本部件直接产出 `message` 事件；`a2ui` 部件取出根组件，先按 `ZONE_LIMIT[mode]` 计数校验，再执行 `HYDRATE`，成功后替换根组件属性并产出 `a2ui` 事件；`ErrorPart`、规则违反与 `HydrateReject` 产出 `reject` 事件并 `console.warn`；`raw` 累积全部输入 |

部件按到达顺序串行处理：前一个部件的填充完成之前，后一个部件不产出事件，保证文本与卡片的相对顺序。

`HydrateReject` 之外的异常，例如日 K 上游请求失败，直接向上抛出，回答以错误结束。

### 检验

`test/answer-stream.test.ts` 用内存快照与真实 `AnswerSource` 驱动 `AnswerStream`，按任意切分点把一段模型输出喂入：

1. 九个组件各一块，断言事件顺序、线路参数通过 `wire` schema 解析。
2. MoverBoard 分档：strong、notable、calm、missing 各至少一只，三类节点各一组，涨停判定。
3. LineChart 一条线为价格，多条线为起点为 0 的累计涨跌幅，线路参数使用扁平日期数据。
4. 编号不在点亮集合、提问轮第 4 个论据模块、第 3 张 major、展开轮的 ExpandChoice，各产出一个 `reject`，其余块不受影响。
5. Express 语法错误的块产出 `reject`，后续块照常产出。
6. `raw` 与输入全文一致。

## 阶段四：提示词与问答路由

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/server/prompt/answer.ts` | 新文件。`answerPrompt(mode, snippet, webCount)` 拼接固定文本、`snippet` 与本轮模式说明，数量上限从 `ZONE_LIMIT` 读取。固定文本与示例见 `docs/answer-card.md` 的「提示词设计」 |
| `src/server/llm.ts` | `streamAnswer(system, context, question, history)` 增加 `system` 参数，删除内置的系统提示词 |
| `src/server/app.tsx` | `chatSchema` 增加 `expand: {origin: string, query: string}` 可选字段；启动时用 `catalogDocOf()` 构造一次 `A2uiGenerator`；问答路由按「调用方视角」的流程发送 `context`、`web`、`message`、`a2ui`、`reject`、`raw`、`done`；`/llms.txt` 说明新事件与 `expand` |

### 检验

1. `test/chat-reasoning.test.ts`：本地上游收到的系统消息包含回答范式固定文本与九个组件签名；展开轮包含展开说明。
2. `test/route.test.ts`：本地 HTTP 服务作为模型上游，返回一段含引言、三个块与一个错误块的流，断言 SSE 事件序列为 `context`、`message`、`a2ui`、`a2ui`、`reject`、`a2ui`、`raw`、`done`。
3. 展开请求的 SSE 在 `context` 之后、第一个回答事件之前出现 `web`。

## 阶段五：前端渲染

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `src/client/api.ts` | `ChatBody` 增加 `expand`；`read_chat_stream` 改为 `read_answer_stream(response, handler)`，`handler` 含 `text`、`card`、`reject`、`web`、`raw` 五个回调；`a2ui` 事件的数据在这里按 `ANSWER_CATALOG[component].wire` 解析为 `WireCard`，解析失败直接抛出 |
| `src/client/answer/card-view.tsx` | 新文件。`CARD_VIEW` 九项渲染器，每项接收 `props`、`active`、`web`、`on_follow_up`、`on_expand`，外观与交互见 `docs/answer-card.md` 组件目录 |
| `src/client/answer/answer-view.tsx` | 新文件。`AnswerView` 调用 `layoutOf` 按四个区域渲染；文本部件与卡片内文本使用现有 `render_answer`，线索胶囊扩展支持 `web:` 编号 |
| `src/client/panel/panels.tsx` | `ChatMessage` 增加 `parts`、`raw`、`web`；`send` 改用 `read_answer_stream`；新增 `expand(origin, option)`；`history` 中助手消息取 `raw`；只有最后一条已完成回答的引导按钮可用；`render_answer` 移到 `answer-view.tsx` |
| `src/client/mock.ts` | `chat` 返回包含九个组件与一个 `reject` 的事件流，展开请求额外返回 `web` |
| `src/client/theme.css` | 卡片、区域、折叠、表格堆叠布局、趋势图样式 |

`render_answer` 中线索胶囊的 `clue` 扩展遇到 `web:序号` 时从当前消息的 `web` 列表取标题，渲染为 `<a class="pill web" href target="_blank" rel="noopener">`，DOMPurify 的允许属性增加 `target`。

### 检验

`test/answer-view.test.ts` 使用 happy-dom 渲染真实组件：

1. MoverBoard 的 calm 档位于未展开的 `details` 中，摘要文字包含条数与阈值。
2. DataTable 超过 6 行时出现「显示全部」按钮，点击后 `aria-expanded` 为 true 且全部行可见；容器带 `role="region"` 与 `tabindex="0"`。
3. 结论区 major 在 normal 之前，minor 只有标题。
4. 模型先输出结论时，论据区仍在结论区之上。
5. FollowUp 点击后发出的请求体 `question` 为按钮文字；ExpandChoice 选择后点击「开始分析」，请求体带 `expand`，用户气泡为「展开：方向」。
6. 发送下一轮后，上一条回答的引导按钮为 `disabled`。
7. `[[web:1]]` 渲染为外链胶囊，`[[stock:688981]]` 仍为线索胶囊且点击后打开节点。

`test/chat-stream.test.ts` 改为覆盖 `read_answer_stream`：跨块 UTF-8、`a2ui` 解析、线路参数不合法时抛出、缺少 `done` 时抛出。

## 阶段六：回归检查脚本与真实验证

### 改动文件

| 文件 | 改动 |
| --- | --- |
| `scripts/answer-eval.ts` | 新文件。读取 `scripts/answer-eval-question.json`，对 `http://localhost:<端口>` 的 `/api/chat` 逐题提问；资料不足型用例在拿到 ExpandChoice 后自动选择第一个方向发起展开请求；结果写入 `.scratch/answer-eval/<时间>.json` 并打印中位数表格 |
| `scripts/answer-eval-question.json` | 新文件。探针的 10 个问题，加 3 个上下文无法回答的问题与 2 个事实型问题 |

### 检验

1. 本地启动服务，等待首次刷新完成，运行 `npx tsx scripts/answer-eval.ts`。
2. 对照 `docs/answer-card.md` 的验收指标：原始输出字数中位数、首个模块耗时中位数、拒绝块数、块之外正文字数。
3. 浏览器打开页面，宽屏与 390×844 窄屏各检查一次：四个区域的顺序、论据区多列布局、折叠展开、表格堆叠、趋势图读数、追问与展开按钮、线索胶囊定位、外链胶囊。
4. `bash build.sh` 通过，`node dist/server.mjs` 启动后完成一次问答，确认 esbuild 打包后的 `@a2ui/agent` 可以正常编译。

## 测试清单

| 文件 | 覆盖内容 |
| --- | --- |
| `test/answer-catalog.test.ts` | 目录转 catalog、九个组件编译、`layoutOf`、`limitPctOf` |
| `test/answer-stream.test.ts` | 编译、规则校验、填充、拒绝、事件顺序、`raw` |
| `test/route.test.ts` | 问答 SSE 事件序列、展开轮联网资料、配置项 |
| `test/chat-reasoning.test.ts` | 系统提示词内容 |
| `test/chat-stream.test.ts` | `read_answer_stream` |
| `test/answer-view.test.ts` | 前端区域排版、折叠、表格、引导按钮、胶囊 |

## 文档更新义务

| 文件 | 更新内容 |
| --- | --- |
| `docs/architecture.md` | 「上下文与问答」一节改写 SSE 事件与多轮历史；配置项表增加 `chat.webSearchCount`、`chat.webTimeRange`；模块表增加新文件 |
| `docs/development.md` | 测试文件说明、`scripts/answer-eval.ts` 用法 |
| `docs/guide/README.md` | 「提问与追问」一节说明卡片区域、展开方向与追问推荐 |
| `docs/llms.txt` 与 `/llms.txt` | 问答 SSE 新事件、`expand` 字段 |
| `docs/ui-development.md` | 「问答」一节的系统提示词改为指向 `docs/answer-card.md` |
