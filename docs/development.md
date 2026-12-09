# 开发说明

## 环境要求

- Node.js 20，且低于 21。`package.json` 的 `engines.node` 为 `>=20 <21`。
- npm。依赖从 `https://registry.npmjs.org/` 安装。

## 安装依赖

```sh
npm install
```

远程构建使用 `npm ci --registry=https://registry.npmjs.org/`。

## 本地配置

复制 `.env.example` 为 `.env`，填写三个变量：

- `FTSHARE_API_KEY`
- `DOUBAO_SEARCH_API_KEY`
- `ARK_API_KEY`

`.env` 不提交。密钥不要写入其他文件。

非密钥配置在 `config.json`。字段和默认值见 [架构说明](architecture.md) 的配置项表。启动时用 zod 校验，缺少任一密钥时进程打印变量名后退出。

`PORT` 默认 8000。

## 本地启动

```sh
set -a
source .env
set +a
npm run dev
```

`npm run dev` 先执行一次 `vite build` 生成前端产物，再用 `tsx watch` 运行 `src/server/main.ts`。服务端从 `__trae_deploy_assets__` 读取 manifest 并托管 `/_assets/` 下的静态文件。进程先监听，再做第一次刷新。第一次刷新失败时进程退出。没有密钥时不要启动服务。

## 运行测试

```sh
npm test
```

`npm test` 执行 `vitest run`，测试文件为 `test/*.test.ts`。当前测试文件按覆盖内容分为：

- `graph.test.ts`、`context.test.ts`、`render.test.ts` 覆盖图构建、自选捕获、点亮、退化和上下文渲染。
- `pipeline.test.ts`、`news-supplement.test.ts` 覆盖新闻时间窗口、跨板块归并排序和补充语料收集。
- `news-analysis.test.ts`、`chat-reasoning.test.ts` 通过本地 HTTP 服务覆盖结构化输出、重试、问答思考参数、系统提示词和流式回答。
- `chat-stream.test.ts` 覆盖 SSE 字节分块、事件过滤、结束标记和错误响应。
- `answer-catalog.test.ts` 覆盖组件目录转 catalog、九个组件编译、区域排版与涨跌停幅度推算。
- `answer-stream.test.ts` 覆盖卡片编译、区域数量校验、数据填充、拒绝与 `raw` 累积。
- `route.test.ts` 用内存快照走真实 Hono 路由，覆盖图、自选捕获、股票详情、上下文、问答、展开轮联网资料、退化和 `llms.txt`。
- `refresher.test.ts` 覆盖请求刷新、固定时刻刷新和模型失败时的快照发布。
- `source-timeout.test.ts` 用本地上游覆盖超时、错误状态码和空数据响应。
- `context-doc.test.ts` 覆盖上下文文档状态、防抖、fixture 渲染和客户端拉取接线。
- `codes.test.ts`、`knowledge-id.test.ts` 分别覆盖六位代码提取和知识编号解析。
- `candle-layout.test.ts`、`dock.test.ts` 分别覆盖日 K 布局和面板停靠状态。
- `config.test.ts` 用子进程检查缺少 `ARK_API_KEY` 时进程退出，且输出不含密钥值。

这些测试使用内存数据、本地 HTTP 服务或进程内替身，不访问真实 FTShare、豆包搜索和方舟。真实上游探测由 `.design/probe/probe.sh` 单独执行。

## 回答回归检查

`scripts/answer-eval.ts` 对运行中的服务逐题提问，统计原始输出字数、首个卡片耗时、块外正文字数与拒绝块数。问题集在 `scripts/answer-eval-question.json`，其中标记 `expand` 的资料不足问题会在拿到展开方向卡后自动选择第一个方向发起展开请求。

```sh
npx tsx scripts/answer-eval.ts --base http://localhost:8000
```

结果写入 `.scratch/answer-eval/<时间>.json`，并在终端打印中位数。验收指标见 `docs/answer-card.md`。

## 真实搜索验证

`scripts/news-search-eval.ts` 使用真实 FTShare、豆包搜索和方舟调用验证 `A股半导体`、`A股电力设备`、`A股医药生物` 三个板块。每个板块收集最近 10 条 fact、10 条 insight、高影响力 fact 和 insight 各 5 条及豆包语料，配合真实交易日历生成的时间文本生成 8 条搜索意图；每条意图请求 50 条新闻，复用 `filter_recent_news`、`merge_sector_candidate` 与两阶段标题打分，输出各板块前 3 条和全局结果。

```sh
set -a
source .env
set +a
npm run news-eval
```

环境变量要求与本地启动相同：`FTSHARE_API_KEY`、`DOUBAO_SEARCH_API_KEY`、`ARK_API_KEY`。脚本本身不解析 `.env`，需要 shell 先导出。FTShare 请求节流由 `config.json` 的 `ftshare.minIntervalMs` 处理。运行耗时数分钟。

数量结果口径：

- 每条意图输出原始返回数量、`filter_recent_news` 筛选后数量（时间窗口、有效链接、标题补全与去重在同一方法内完成）、最终保留数量（最多 5 条）和请求失败数量。时间窗口为北京时间 09:00 前过去 8 小时、09:00 起过去 3 小时，基准时刻固定为脚本启动时刻，输出中标注当前北京时间和窗口小时数。
- `FtshareClient.searchNews` 内部把最终失败降级为空数组并打印固定格式告警。脚本串行执行各条意图，在告警出口计数，据此区分请求失败与真实空结果；打分批次最终失败同样按告警计数。
- 测试目标为每条意图至少 5 条有效新闻。数量不足时如实标记「未达测试目标」，保留实际结果，不扩大时间窗口，也不补充旧新闻。
- 结果写入 `temp/news-search-eval/<时间>.json`，`temp/` 被 Git 忽略。

## 模拟界面

不启动真实刷新，用内置的两个板块和两只股票看界面：

```sh
npx vite build --base /_assets/local/
npx tsx scripts/mock-server.ts
```

浏览器打开 `http://127.0.0.1:8123/?mock=1`。这个地址不会请求 FTShare、豆包搜索和方舟。

类型检查：

```sh
npx tsc --noEmit
```

## 生成映射表

```sh
npm run sector-map
```

脚本读取 `FTSHARE_API_KEY`，拉取板块列表和申万一到三级行业，把名称切成两个字片段，排除停用片段后写出 `data/sector-map.candidate.json`。人工确认后写入 `data/sector-map.json`，结构为 `{ "<申万代码>": ["<板块名>"] }`。

当前提交的映射表只有 `801081.SI -> A股半导体`。申万二级半导体代码按公开分类记为 `801081.SI`。若运行时 overview 返回的代码不同，刷新会因映射表板块名缺失或代码对不上而失败。

## 接口探测

真实探测使用 `.design/probe/probe.sh`。该脚本会读取 `.env` 并请求 FTShare、豆包搜索和方舟。没有确认密钥可用时不要运行。探测得到的板块数需要回填到架构说明的费用说明。

## 构建与部署

```sh
bash build.sh
```

构建步骤：

1. `npm ci --registry=https://registry.npmjs.org/`
2. `vite build --base /_assets/<version_id>/`，产物在 `__trae_deploy_assets__/`
3. esbuild 把服务端打包为 `dist/server.mjs`
4. 复制 `assets/`、`manifest.json`、`config.json`、`data/sector-map.json`、`run.sh` 到 `dist/`
5. 扫描 `dist/` 与 `__trae_deploy_assets__/`。三个密钥的环境变量非空且出现在产物中时，构建失败

本地运行构建产物：

```sh
PORT=8000 sh dist/run.sh
```

生成本机部署执行配置：

```sh
npm run deploy-config
```

输出 `deploy/execution-config.json`。`runtime.environment` 是对象，包含 `PORT` 和三个密钥。`build.runtime_key` 与 `runtime.runtime_key` 都是 `nodejs20`，`runtime.port` 为 8000。`deploy/` 被 Git 忽略。

## 编码规范

- TypeScript 使用 camelCase。规格中的函数名保持 `listSector`、`runQuery`、`generateSearchIntent`。
- 注释使用中文。不写文件级 docstring，不写 shebang。
- 出错就抛异常。上游 `code` 不为 200、HTTP 非 2xx、zod 解析失败时直接失败。板块语料、搜索意图新闻和豆包搜索超时时按空数组继续，避免单个板块中断整次刷新。
- 三个密钥只在各自唯一模块读取。`src/client/` 禁止 `process.env` 和 `import.meta.env`。
- 不使用 MiniSearch，不使用 Agent 框架编排工作流。
