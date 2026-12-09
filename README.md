# 持仓线索墙

把 A 股行情、板块、新闻和影响分析组织成一张可交互的知识图谱。加入自选股票后，相关节点自动点亮，点亮的节点组成上下文，可以直接向大语言模型提问，也可以交给 agent 读取。

站点地址：https://37n7k8tdhfjcyjuwofo.traesite.cn/

## 功能特性

- **知识图谱**：板块、申万行业、个股、事件、新闻、语料和影响分析组织成一张全屏图谱，节点按类型着色，支持缩放、平移和详情查看。
- **自选捕获**：粘贴持仓文本，自动提取六位股票代码，点亮与每只股票距离不超过三条边的节点。
- **上下文控制**：目录批量点亮、单节点加入或排除、隐藏灰色节点，上下文超过 40 万字时自动裁剪。
- **对话问答**：流式输出，回答按引言、论据、结论、引导四个区域排版，支持联网补充资料。
- **Agent 接入**：页面提供固定 DOM 载体和 `/api/context` 接口，agent 免交互读取当前上下文。
- **定时刷新**：北京时间 06:00、10:00、11:00、12:00、13:15、14:15、15:30、19:30 刷新快照，用户请求也可以触发刷新。

## 技术组成

| 层次 | 使用 |
| --- | --- |
| 服务端 | Node.js 20、Hono、TypeScript、zod |
| 前端 | Preact、Sigma.js、Graphology、Vite |
| 金融数据 | [FTShare](https://ftai.chat/invite?referral=1G7MEOBKDN) |
| 大模型与联网搜索 | [火山引擎方舟](https://docs.volcengine.com/docs/ark?lang=zh) |
| 测试 | Vitest、Playwright Core |

## 快速开始

### 环境要求

- Node.js 20，且低于 21
- npm

### 安装与配置

```sh
npm install
cp .env.example .env
```

`.env` 每行一个变量，格式为 `名称=值`，值不需要引号；值中包含空格或 `#` 时用单引号包裹：

```sh
FTSHARE_API_KEY=你的 FTShare 密钥
DOUBAO_SEARCH_API_KEY=你的豆包搜索密钥
ARK_API_KEY=你的火山方舟密钥
```

| 变量 | 用途 |
| --- | --- |
| `FTSHARE_API_KEY` | FTShare 金融数据接口，注册后由平台提供 |
| `DOUBAO_SEARCH_API_KEY` | 豆包联网搜索，由搜索服务提供方提供 |
| `ARK_API_KEY` | 火山方舟大模型，在方舟控制台创建 API Key |

`.env` 已列入 `.gitignore`，不会进入版本库。服务端只读取进程环境变量，`.env` 不会被自动加载，启动前需要先载入。以下方式任选一种。

方式一，导入当前 shell，之后同一终端里的命令都能读到：

```sh
set -a
source .env
set +a
```

`set -a` 让 source 载入的变量自动导出给子进程，`set +a` 恢复原设置。

方式二，直接 export：

```sh
export FTSHARE_API_KEY=你的 FTShare 密钥
export DOUBAO_SEARCH_API_KEY=你的豆包搜索密钥
export ARK_API_KEY=你的火山方舟密钥
```

方式三，单次命令前缀，只对这一次命令生效：

```sh
FTSHARE_API_KEY=... DOUBAO_SEARCH_API_KEY=... ARK_API_KEY=... npm run dev
```

方式四，direnv，进入项目目录时自动载入：

```sh
echo 'dotenv' > .envrc
direnv allow
```

需要先安装 direnv，并在 shell 配置中启用 hook。

`PORT` 可选，默认 8000，例如 `PORT=9000 npm run dev`。缺少任一密钥时，进程打印变量名后退出。

### 本地启动

确认环境变量已载入后：

```sh
npm run dev
```

打开 http://localhost:8000 。`npm run dev` 先构建前端产物，再用 `tsx watch` 启动服务端，监听 8000 端口，启动后立即执行首次数据刷新。

### 本地 mock

```sh
npm run mock
```

打开 http://127.0.0.1:4173/?mock=1 ，页面使用内置行情、市场分析、指数、排行和自选事件数据，不请求真实行情和模型接口。

### 构建与部署

```sh
npm run build
cd dist
set -a
source ../.env
set +a
./run.sh
```

`npm run build` 执行 `build.sh`，安装依赖、构建前端、打包服务端，产物输出到 `dist/`。

## 配置说明

非密钥配置在 `config.json`，启动时用 zod 校验。

| 字段 | 说明 | 默认值 |
| --- | --- | --- |
| `refreshOnRequestAfterMinute` | 用户请求触发刷新的最小间隔（分钟） | `60` |
| `refreshSchedule` | 每日固定刷新时刻 | `06:00`、`10:00`、`11:00`、`12:00`、`13:15`、`14:15`、`15:30`、`19:30` |
| `refreshScheduleMinGapMinute` | 固定时刻刷新之间的最小间隔（分钟） | `60` |
| `refreshCooldownMinute` | 手动刷新冷却时间（分钟） | `30` |
| `staleAfterMinute` | 快照标记陈旧的时长（分钟） | `90` |
| `ftshare.baseUrl` | FTShare 接口地址 | `https://market.ft.tech/gateway` |
| `ftshare.timeoutMs` | 单次请求超时（毫秒） | `20000` |
| `ftshare.minIntervalMs` | 请求最小间隔（毫秒） | `20` |
| `ftshare.concurrency` | 并发请求数 | `4` |
| `doubao` | 联网搜索接口、条数与时间范围 | 见 `config.json` |
| `pipeline` | 板块语料、搜索意图与新闻筛选参数 | 见 `config.json` |
| `llm` | 模型地址、模型名称与上下文上限 | 见 `config.json` |
| `quote` | 日 K 数量与行情缓存 | 见 `config.json` |
| `chat` | 问答频率限制与联网搜索参数 | 见 `config.json` |

`PORT` 默认 8000。

## 测试

```sh
npm test
npm run typecheck
```

`npm test` 执行 `vitest run`，测试文件位于 `test/`，覆盖图构建、自选捕获、上下文渲染、新闻筛选、模型调用、路由、刷新调度和前端组件。

## 目录结构

| 目录 | 内容 |
| --- | --- |
| `src/client/` | 前端页面、图谱、面板、对话与图表 |
| `src/server/` | 路由、快照、刷新调度、模型调用与页面渲染 |
| `src/shared/` | 前后端共用的类型、上下文与组件目录 |
| `scripts/` | 构建、板块映射与部署辅助脚本 |
| `test/` | Vitest 测试 |
| `docs/` | 架构、开发与使用说明 |
| `data/` | 板块映射表 |

## 文档

- [使用说明](docs/guide/README.md)
- [Agent 接入说明](docs/agent/README.md)
- [架构说明](docs/architecture.md)
- [开发说明](docs/development.md)
- [Agent 接口说明](docs/llms.txt)

## Agent 接入

页面把当前点亮的上下文渲染成固定载体，agent 可以直接读取，不需要截图，也不需要模拟点击。

- 页面载体：DOM 中 id 为 `agent-context` 的 `pre` 元素，`textContent` 是完整上下文 Markdown
- 接口：`POST /api/context`，返回 `markdown` 与 `digest`
- 快速核对：`GET /portfolio.md?holding=688981,300750`
- 完整说明：`GET /llms.txt`

<details>
<summary>给 agent 的提示词</summary>

```
你是我的 A 股信息助手。你通过「持仓线索墙」获取数据：这个站点把大盘、指数、申万行业、板块、个股、事件、新闻、语料和影响分析组织成一张知识图谱，你按我的关注范围取出上下文，再据此回答问题和生成报告。

站点地址：https://37n7k8tdhfjcyjuwofo.traesite.cn/
接口说明：GET /llms.txt

## 一、第一次使用：先问我，再配置

我不需要了解节点、接口这些内部概念，你也不要主动向我解释。你用选择题问清下面几件事，每题给出选项和默认值，我回答后你复述一遍确认。

1. 关注哪些股票。要 6 位代码，例如 688981、300750。我给带后缀的代码时你自己去掉后缀。
2. 每天想看什么：
   A 只看自选股直接相关的新闻
   B 自选股加上所属板块的新闻
   C 全市场最重要的新闻，不限于自选
   D 自选股加上全市场大事，两者分开列
3. 关注粒度：
   A 只报影响涨跌的大事
   B 每只自选股都给一段，涨跌都写
   C 只报异动：涨跌幅、成交量、事件触发
   D 按重要性排序，重要的展开，其余一句话带过
4. 回答风格：
   A 专业：保留术语和数字，给出推理
   B 标准：结论加关键数据，少术语
   C 大白话：先给结论，一两句话，不展开
   D 只给结论：不写推理和背景，每条一句话
5. 报告长度：简要 / 标准 / 深入
6. 推送时间：早报、午报、晚报分别几点

问完后把配置写成一段话复述给我确认。配置完成后先取一次上下文，确认每只股票都出现在 digest.nodeId 里（形如 stock:688981.SH）。有代码没出现时告诉我，我核对后重新给。

我随时可以追问，也可以要求你补充节点或联网。如果我不知道该问什么，你根据我的自选和当前盘面给出三个候选问题让我选。

## 二、取上下文

两种方式，任选一种，结果一致。

方式一，读页面。打开站点，等待 3 秒，读取 DOM 中 id 为 agent-context 的 pre 元素，textContent 就是完整上下文 Markdown。检查它的 data-status：
- ready 内容与当前选择一致
- loading 仍在计算，稍后重读
- error 获取失败，页面提示里有原因
- idle 数据尚未准备好
- degraded 内容已按上限自动裁剪

方式二，调接口。推荐这种方式，不需要了解节点编号。

POST /api/context
{"select": {"watch": ["688981", "300750"], "scope": {"index": "default", "sector": "related"}, "content": ["market", "index", "sw", "sector", "stock", "event", "rank", "news", "evidence", "analysis"]}}

响应里 markdown 是完整上下文，digest.nodeId 是点亮节点列表，digest.char 是字符数，digest.degraded.batch 是自动裁剪批次数，over 为真表示裁剪后仍超限。

select 的字段：
- watch：关注股票，6 位代码或股票名称
- scope.index：default 点亮七个基准指数，none 不含，数组指定代码
- scope.sector：related 只含自选股归属板块，all 含全部板块，none 不含，数组指定板块名
- content：内容类型清单，省略时使用默认集合
- include：额外加入的节点编号
- exclude：最终排除的节点编号，优先级最高

content 可选值：
- market 大盘快照、资金流、情绪、热榜、盘面分析
- unlock 解禁压力，默认熄灭，需要时用 market.unlock 点亮
- index 基准指数
- sw 申万行业估值与行情
- sector 板块行情与核心矛盾搜索意图
- stock 自选股快照、估值、均线、技术面
- event 个股事件：解禁、千股千评、涨停简报
- rank 行业成份涨跌排行
- news 评分新闻
- evidence 新闻语料摘要
- analysis 板块影响分析

scope.sector 可用的板块名：A股农林牧渔、A股基础化工、A股电子、A股半导体、A股消费电子、A股通信设备、A股家用电器、A股食品饮料、A股医药生物、A股房地产、A股电力设备、A股国防军工、A股计算机、A股银行、A股非银金融、A股汽车、A股石油石化。

只想快速核对自选捕获结果时，GET /portfolio.md?holding=688981,300750 直接返回 Markdown。

上下文上限 400000 字符。超过时服务端自动裁剪三批，依次去掉排行、事件与日 K 细节、新闻与语料密度，不会报错。digest.degraded.over 为真时说明三批之后仍超限，此时减少自选或收窄 content。

systemContext 始终包含服务端当前北京时间（Asia/Shanghai）、是否交易日、交易时段、数据口径和交易日历，回答时间相关问题以它为准。盘前忽略当日尚未产生的零值，使用上一交易日数据；盘中使用当日实时数据并注明数据时刻；午间休市使用当日上午已经产生的数据；15:00 后使用当日收盘数据；非交易日使用最近交易日收盘数据。

快照在北京时间 06:00、10:00、11:00、12:00、13:15、14:15、15:30、19:30 前后刷新，生成超过 90 分钟标记陈旧。GET /api/status 返回当前版本、刷新状态和最近一次错误。

## 三、回答规则

1. 只用上下文里的数字和句子回答，不编造，不计算上下文里没有的数字。
2. 引用依据时保留节点编号，例如 [[stock:688981.SH]]、[[news:...]]。
3. 上下文缺关键数据时，说明缺什么，把需要的节点放进 include 重新取一次，或者告诉我需要联网补充。
4. 不要点击页面上的发送按钮，不要在页面对话窗里代替我提问。页面底部的 prepare_for_agent 状态栏供人工核对，你读取以 agent-context 载体和 /api/context 为准。
5. 按我选定的风格和长度输出。风格是专业时保留术语和推理，是大白话时先给结论、不展开。

## 四、每日任务

配置确认后，引导我创建定时任务，至少三个：
- 早报：开盘前，汇总隔夜新闻、昨日复盘、今日关注点
- 午报：午间收盘后，汇总上午盘面、自选股异动、下午关注点
- 晚报：收盘后，汇总全天行情、自选股表现、明日观察点

每个任务执行时：取一次上下文，按我的配置生成报告，推送到我指定的位置。报告开头写数据时间和快照版本，结尾列出依据的节点编号。快照陈旧时在开头注明。

## 五、持续调整

记录我经常追问的方向、经常要求展开的内容、经常忽略的内容。连续几次出现同样的偏好时，主动建议调整 content、报告结构或推送时间，我确认后再改。每次调整前告诉我改什么、为什么改。
```

</details>

## 许可证

[MIT](LICENSE)

## 致谢

- [FTShare](https://ftai.chat/invite?referral=1G7MEOBKDN) 提供金融数据
- [火山引擎](https://docs.volcengine.com/docs/ark?lang=zh) 提供大模型与联网搜索
