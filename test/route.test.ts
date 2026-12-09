import { afterEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/server/app.js";
import { loadConfig } from "../src/server/config.js";
import type { LlmClient } from "../src/server/llm.js";
import { RefreshRunner } from "../src/server/refresher.js";
import { SnapshotStore } from "../src/server/snapshot.js";
import type { FtshareClient } from "../src/server/source/ftshare.js";
import type { DoubaoClient } from "../src/server/source/doubao.js";
import { QuoteCache } from "../src/server/quote.js";
import {
  asSectorName,
  asStockCode,
  asSwCode,
  type Candle,
  type RenderedContext,
  type SectorBrief,
  type Snapshot,
} from "../src/shared/model.js";

afterEach(() => {
  vi.useRealTimers();
});

function snapshot(): Snapshot {
  const brief: SectorBrief = {
    sector: { name: asSectorName("A股半导体"), description: "半导体制造", sectorType: "industry", market: "CN", alias: [] },
    searchIntent: [{ query: "晶圆代工产能与报价变化", where: "产能" }],
    fact: [],
    insight: [],
    topNews: [{
      id: "n1",
      title: "报价上调",
      source: "来源",
      url: "https://example.test/n",
      summary: "中芯国际报价上调",
      publishedAt: "2026-12-01",
      authority: "高",
      origin: "ftshare",
      score: 80,
      reason: "直接影响",
    }],
    evidence: [{ newsId: "n1", summary: "fact:fact-1#提到中芯国际报价上调。" }],
    analysis: "产能紧张。",
  };
  return {
    generation: 7,
    generatedAt: new Date().toISOString(),
    brief: new Map([[brief.sector.name, brief]]),
    stock: new Map([[asStockCode("688981.SH"), {
      code: asStockCode("688981.SH"),
      name: "中芯国际",
      swLevel1Code: asSwCode("801080.SI"),
      swLevel2Code: asSwCode("801081.SI"),
      swLevel3Code: null,
    }]]),
    stockByName: new Map([["中芯国际", asStockCode("688981.SH")]]),
    swToSector: new Map([[asSwCode("801081.SI"), [asSectorName("A股半导体")]]]),
    sw: new Map([[asSwCode("801081.SI"), { code: asSwCode("801081.SI"), name: "半导体", level: 2 }]]),
    market: null,
    index: [],
    swMetric: new Map(),
    boardQuote: new Map(),
    calendar: ["2026-12-03", "2026-12-04", "2026-12-07"],
  };
}

function candle(code: Candle["symbol"]): Candle[] {
  return [{
    symbol: code,
    time: "2026-12-01",
    open: 100,
    high: 110,
    low: 99,
    close: 108,
    changePct: 1.2,
    amount: 1000,
    turnoverRate: 0.02,
  }];
}

/**
 * 构造个股实时快照记录
 *
 * :param code: 带市场后缀的股票代码。
 * :return: 与上游 daec 股票快照字段一致的记录。
 */
function stockSnapshot(code: string): Record<string, unknown> {
  return {
    symbol: code,
    symbol_id: code.split(".")[0],
    close: "108",
    change_rate: 0.012,
    amplitude: 0.02,
    turnover_rate: 0.02,
    market_cap: "1000000000",
    pe_ttm: 20,
    change_rate_day5: 0.01,
    change_rate_day20: 0.02,
    st: false,
    ts_millis: Date.parse("2026-12-06T01:30:00.000Z"),
  };
}

/**
 * 构造个股估值记录
 *
 * :return: 与上游 eastmoney-stock-valuation 字段一致的字符串记录。
 */
function stockValuation(): Record<string, unknown> {
  return {
    stock_code: "688981",
    stock_name: "中芯国际",
    trade_date: "2026-12-04",
    pe_ttm: "62.4",
    pe_lar: "65.1",
    pb_mrq: "4.2",
    pcf_ocf_ttm: "30.1",
    ps_ttm: "8.2",
    peg_car: "1.2",
    total_market_cap: "768000000000",
    notlimited_marketcap_a: "520000000000",
    total_shares: "7950000000",
    free_shares_a: "5380000000",
    close_price: "96.5",
    change_rate: "0.24",
  };
}

describe("线索墙路由联动", () => {
  it("内存快照可以完成捕获、股票详情和问答", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T01:30:00.000Z"));
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const config = loadConfig();
    const store = new SnapshotStore(config.retainMinute);
    store.replace(snapshot());
    const correlation = vi.fn(async () => [{ trade_code: "300750.SZ", corr: 0.9 }]);
    const ftshare = {
      correlation,
      listCandle: async (codes: string[]) => codes.flatMap((code) => candle(asStockCode(code))),
      getStockSnapshots: async (codes: string[]) => codes.map(stockSnapshot),
      stockFactor: async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return { close_qfq: 108, ma_qfq_20: 100 };
      },
      getStockValuation: async () => stockValuation(),
      getLimitBriefs: async () => [{ security_code: "688981.SH", brief_text: "缩量涨停" }],
      getLimitAttribution: async () => "涨停归因报告",
      stockUnlock: async () => [{ unlockDate: "2026-12-18", liftMarketCap: "260000", totalRatio: "0.018" }],
      getStockComment: async (_symbol: string, type: string) => [
        type === "score" ? { total_score: "71.13" }
          : type === "focus" ? { market_focus: "92" }
            : type === "desire" ? { participation_wish: "49.87" }
              : { org_participate: "0.52" },
      ],
    } as unknown as FtshareClient;
    let receivedContext = "";
    const llm = {
      streamAnswer: async function* (_system: string, context: string) {
        receivedContext = context;
        yield { choices: [{ delta: { content: "依据 [[sector:A股半导体]]" } }] };
      },
    } as unknown as LlmClient;
    const runner = new RefreshRunner(config, store, { ftshare, doubao: {} as never, llm });
    const app = createApp({
      config,
      store,
      runner,
      ftshare,
      llm,
      doubao: { searchWeb: async () => [] } as unknown as DoubaoClient,
      quote: new QuoteCache(ftshare, config),
      asset: () => ({ scriptSrc: "/_assets/local/main.js", styleSrc: null, root: "." }),
    });

    const graph = await app.request("/api/graph");
    expect(graph.status).toBe(200);
    expect(graph.headers.get("etag")).toBe('"g7"');
    const graphBody = await graph.json() as { node: { body: { kind: string; evidence?: string } }[] };
    expect(graphBody.node.some((item) => item.body.kind === "stock")).toBe(false);
    expect(graphBody.node.some((item) => item.body.kind === "fact" || item.body.kind === "insight")).toBe(false);
    expect(graphBody.node.some((item) => item.body.kind === "evidence")).toBe(false);
    expect(graphBody.node.some((item) => item.body.kind === "news" && item.body.evidence === "fact:fact-1#提到中芯国际报价上调。")).toBe(true);

    const capture = await app.request("/api/capture?generation=7&holding=688981");
    expect(capture.status).toBe(200);
    const captureBody = await capture.json() as {
      captured: { id: string }[];
      quote: { close: number }[];
      loading: boolean;
      node: {
        id: string;
        body: {
          kind: string;
          quote?: { price: number | null } | null;
          factor?: { ma20: number | null } | null;
          valuation?: { peTtm: number | null } | null;
          unlock?: { marketCap: number | null; ratio: number | null }[] | null;
          comment?: { score: number | null } | null;
          limitBrief?: string | null;
          limitAttribution?: string | null;
        };
      }[];
    };
    expect(correlation).not.toHaveBeenCalled();
    expect(captureBody).not.toHaveProperty("correlate");
    expect(captureBody.node.some((item) => item.id === "stock:300750.SZ")).toBe(false);
    expect(captureBody.captured.some((item) => item.id === "sector:A股半导体")).toBe(true);
    expect(captureBody.captured.some((item) => item.id === "news:n1")).toBe(true);
    expect(captureBody.captured.some((item) => item.id === "analysis:A股半导体")).toBe(true);
    expect(captureBody.captured.some((item) => item.id === "searchIntent:A股半导体:晶圆代工产能与报价变化")).toBe(false);
    expect(captureBody.captured.some((item) => item.id === "stock:688981.SH")).toBe(true);
    expect(captureBody.captured.some((item) => item.id === "event:688981.SH")).toBe(true);
    expect(captureBody.captured.some((item) => item.id === "valuation:688981.SH")).toBe(true);
    expect(captureBody.quote[0]?.close).toBe(108);
    expect(captureBody.loading).toBe(false);
    const capturedStock = captureBody.node.find((item) => item.id === "stock:688981.SH");
    expect(capturedStock?.body.quote?.price).toBe(108);
    expect(capturedStock?.body.factor?.ma20).toBe(100);
    const capturedValuation = captureBody.node.find((item) => item.id === "valuation:688981.SH");
    expect(capturedValuation?.body.valuation?.peTtm).toBe(62.4);
    const capturedEvent = captureBody.node.find((item) => item.id === "event:688981.SH");
    expect(capturedEvent?.body.unlock?.[0]).toMatchObject({ marketCap: 2600000000, ratio: 0.018 });
    expect(capturedEvent?.body.comment?.score).toBe(71.13);
    expect(capturedEvent?.body.limitBrief).toBe("缩量涨停");
    expect(capturedEvent?.body.limitAttribution).toBe("涨停归因报告");

    const context = await app.request("/api/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generation: 7,
        selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] },
      }),
    });
    expect(context.status).toBe(200);
    const contextBody = await context.json() as RenderedContext;
    expect(contextBody.markdown).toContain("总市值 7680.00 亿元");
    expect(contextBody.markdown).toContain("总股本 79.50 亿股");
    expect(contextBody.markdown).toContain("涨跌幅 0.24%");
    expect(contextBody.markdown).toContain("解禁 2026-12-18 市值 26.00 亿元 比例 1.8%");
    expect(contextBody.markdown).toContain("千股千评截至 未知日期 评分 71.13 分 关注 92 分 意愿 49.87 分 机构参与度 0.52");
    expect(contextBody.markdown).toContain("缩量涨停");
    expect(contextBody.markdown).toContain("涨停归因报告");

    const stock = await app.request("/api/stock/688981.SH?generation=7");
    expect(stock.status).toBe(200);
    const stockBody = await stock.json() as { candle: Candle[]; swPath: { name: string }[] };
    expect(stockBody.candle).toHaveLength(1);
    expect(stockBody.swPath[0]?.name).toBe("半导体");

    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generation: 7,
        selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] },
        question: "报价怎么样",
        history: [],
      }),
    });
    expect(chat.status).toBe(200);
    const text = await chat.text();
    expect(text).toContain("event: context");
    expect(text).toContain("sector:A股半导体");
    expect(receivedContext).toContain("fact:fact-1#提到中芯国际报价上调");
    expect(receivedContext).toContain("MA20 100");
  });
});

/**
 * 构造内存快照应用，记录每次大模型调用收到的上下文
 *
 * :param max_context_char: 可选的上下文字符上限，传入时覆盖配置值。
 * :return: app 为可请求的 Hono 应用，llm_calls 为大模型收到的上下文列表。
 */
function build_app(max_context_char?: number, doubao?: DoubaoClient, script?: string) {
  process.env.FTSHARE_API_KEY = "test-ft";
  process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
  process.env.ARK_API_KEY = "test-ark";
  const config = loadConfig();
  if (max_context_char !== undefined) {
    config.llm.maxContextChar = max_context_char;
  }
  const store = new SnapshotStore(config.retainMinute);
  store.replace(snapshot());
  const ftshare = {
    listCandle: async (codes: string[]) => codes.flatMap((code) => candle(asStockCode(code))),
    getStockSnapshots: async (codes: string[]) => codes.map(stockSnapshot),
    stockFactor: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return { close_qfq: 108, ma_qfq_20: 100 };
    },
    getStockValuation: async () => stockValuation(),
    getLimitBriefs: async () => [],
  } as unknown as FtshareClient;
  const llm_calls: string[] = [];
  const llm_systems: string[] = [];
  const llm = {
    streamAnswer: async function* (system: string, context: string) {
      llm_systems.push(system);
      llm_calls.push(context);
      if (script !== undefined) {
        yield { choices: [{ delta: { content: script } }] };
        return;
      }
      yield { choices: [{ delta: { content: "依据 [[sector:A股半导体]]" } }] };
    },
  } as unknown as LlmClient;
  const runner = new RefreshRunner(config, store, { ftshare, doubao: {} as never, llm });
  const app = createApp({
    config,
    store,
    runner,
    ftshare,
    llm,
    doubao: doubao ?? { searchWeb: async () => [] } as unknown as DoubaoClient,
    quote: new QuoteCache(ftshare, config),
    asset: () => ({ scriptSrc: "/_assets/local/main.js", styleSrc: null, root: "." }),
  });
  return { app, llm_calls, llm_systems };
}

/**
 * 以 JSON 请求体调用 POST /api/context
 *
 * :param app: 被测 Hono 应用。
 * :param body: 任意请求体，序列化后发送。
 * :return: 路由响应。
 */
function context_request(app: ReturnType<typeof build_app>["app"], body: unknown) {
  return app.request("/api/context", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("上下文文档路由", () => {
  it("返回与问答逐字节一致的 Markdown，且不调用大模型", async () => {
    const { app, llm_calls } = build_app();
    const selection = { watch: ["688981"], kind: [], include: [], exclude: [], all: false };
    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generation: 7, selection, question: "报价怎么样", history: [] }),
    });
    expect(chat.status).toBe(200);
    await chat.text();
    expect(llm_calls).toHaveLength(1);

    const response = await context_request(app, { generation: 7, selection });
    expect(response.status).toBe(200);
    const body = await response.json() as RenderedContext;
    expect(body.markdown).toBe(llm_calls[0]);
    expect(body.markdown).toContain("fact:fact-1#提到中芯国际报价上调");
    expect(body.digest.char).toBe(body.markdown.length);
    expect(body.digest.nodeId).toContain("news:n1");
    expect(llm_calls).toHaveLength(1);
  });

  it("空选择返回零节点文档并保留请求时的 systemContext", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-06T01:30:00.000Z"));
    const { app, llm_calls } = build_app();
    const response = await context_request(app, {
      generation: 7,
      selection: { watch: [], kind: [], include: [], exclude: [], all: false },
    });
    expect(response.status).toBe(200);
    const body = await response.json() as RenderedContext;
    expect(body.digest.nodeId).toHaveLength(0);
    expect(body.markdown).toContain("# 上下文");
    expect(body.markdown).toContain("当前时间 2026-12-06 09:30（北京时间），时区 Asia/Shanghai");
    expect(body.markdown).toContain("是否交易日：否，交易时段：非交易日");
    expect(body.markdown).toContain("使用最近交易日 2026-12-04 的收盘数据");
    expect(body.markdown).toContain("下一交易日 2026-12-07");
    expect(body.digest.char).toBe(body.markdown.length);
    expect(llm_calls).toHaveLength(0);
  });

  it("请求体不合法返回 400", async () => {
    const { app } = build_app();
    const response = await context_request(app, { generation: "七" });
    expect(response.status).toBe(400);
  });

  it("快照版本不存在返回 410", async () => {
    const { app } = build_app();
    const response = await context_request(app, {
      generation: 99,
      selection: { watch: [], kind: [], include: [], exclude: [], all: false },
    });
    expect(response.status).toBe(410);
  });

  it("超出上限时退化后仍返回 200", async () => {
    const { app } = build_app(10);
    const selection = { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] };
    const response = await context_request(app, { generation: 7, selection });
    expect(response.status).toBe(200);
    const body = await response.json() as RenderedContext;
    expect(body.digest.char).toBeGreaterThan(10);
    expect(body.digest.degraded.over).toBe(true);
    expect(body.markdown).toContain("当前时间");

    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generation: 7, selection, question: "报价怎么样", history: [] }),
    });
    expect(chat.status).toBe(200);
  });

  it("当日数据缺失时回退到最近交易日并标注日期", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T01:30:00.000Z"));
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const config = loadConfig();
    const store = new SnapshotStore(config.retainMinute);
    store.replace(snapshot());
    const factor_dates: string[] = [];
    const ftshare = {
      listCandle: async (codes: string[]) => codes.flatMap((code) => candle(asStockCode(code))),
      getStockSnapshots: async (codes: string[]) => codes.map((code) => ({
        ...stockSnapshot(code),
        open: null,
        high: null,
        low: null,
        change_rate: 0,
        ts_millis: Date.parse("2026-12-08T01:30:00.000Z"),
      })),
      stockFactorLatest: async (_code: string, dates: string[]) => {
        factor_dates.push(...dates);
        return { values: { ma_qfq_20: 100, rsi_qfq_6: 55 }, tradeDate: "20261204" };
      },
      stockDailyFlow: async () => [{
        trade_date: "2026-12-07",
        close_price: 108,
        change_pct: 1.2,
        turnover_pct: 2,
        inflow: 1.5,
        outflow: 1.2,
        net_amount: 0.3,
        turnover_amount: 10,
      }],
      stockMinuteFlow: async () => [],
      getStockValuation: async () => stockValuation(),
      getLimitBriefs: async () => [],
      getStockComment: async () => [{ diagnose_date: "2026-12-07", total_score: "71.13" }],
    } as unknown as FtshareClient;
    const app = createApp({
      config,
      store,
      runner: new RefreshRunner(config, store, { ftshare, doubao: {} as never, llm: {} as never }),
      ftshare,
      llm: {} as never,
      doubao: { searchWeb: async () => [] } as unknown as DoubaoClient,
      quote: new QuoteCache(ftshare, config),
      asset: () => ({ scriptSrc: "/_assets/local/main.js", styleSrc: null, root: "." }),
    });

    const response = await context_request(app, {
      generation: 7,
      selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false },
    });
    expect(response.status).toBe(200);
    const body = await response.json() as RenderedContext;
    expect(factor_dates[0]).toBe("20261208");
    expect(factor_dates).toContain("20261207");
    expect(factor_dates).toContain("20261204");
    expect(body.markdown).toContain("技术因子截至 2026-12-04");
    expect(body.markdown).toContain("当日分钟资金流尚未产生，以下为 2026-12-07 日度收盘资金流");
    expect(body.markdown).toContain("净额 0.30 亿元");
    expect(body.markdown).toContain("千股千评截至 2026-12-07");
    expect(body.markdown).toContain("2026-12-01 收盘");
    expect(body.markdown).not.toContain("涨跌幅 0%");
  });

  it("单项上游失败只留空该项并在事件节点说明", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-08T01:30:00.000Z"));
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const config = loadConfig();
    const store = new SnapshotStore(config.retainMinute);
    store.replace(snapshot());
    const ftshare = {
      listCandle: async (codes: string[]) => codes.flatMap((code) => candle(asStockCode(code))),
      getStockSnapshots: async (codes: string[]) => codes.map(stockSnapshot),
      stockFactorLatest: async () => {
        throw new Error("鉴权失败");
      },
      stockDailyFlow: async () => [{
        trade_date: "2026-12-07",
        close_price: 108,
        change_pct: 1.2,
        turnover_pct: 2,
        inflow: 1.5,
        outflow: 1.2,
        net_amount: 0.3,
        turnover_amount: 10,
      }],
      getStockValuation: async () => stockValuation(),
      getLimitBriefs: async () => [],
      getStockComment: async () => [{ diagnose_date: "2026-12-07", total_score: "71.13" }],
    } as unknown as FtshareClient;
    const app = createApp({
      config,
      store,
      runner: new RefreshRunner(config, store, { ftshare, doubao: {} as never, llm: {} as never }),
      ftshare,
      llm: {} as never,
      doubao: { searchWeb: async () => [] } as unknown as DoubaoClient,
      quote: new QuoteCache(ftshare, config),
      asset: () => ({ scriptSrc: "/_assets/local/main.js", styleSrc: null, root: "." }),
    });

    const response = await context_request(app, {
      generation: 7,
      selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false },
    });
    expect(response.status).toBe(200);
    const body = await response.json() as RenderedContext;
    expect(body.markdown).toContain("以下数据本次未能取得");
    expect(body.markdown).toContain("factor: 鉴权失败");
    expect(body.markdown).toContain("千股千评截至 2026-12-07");
    expect(body.markdown).not.toContain("技术因子截至");
  });

  it("llms.txt 说明新接口与 DOM 载体", async () => {
    const { app } = build_app();
    const response = await app.request("/llms.txt");
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("POST /api/context");
    expect(text).toContain("select");
    expect(text).toContain("market.unlock 点亮解禁压力子节点");
    expect(text).toContain("systemContext 始终附带当前时间和交易日历");
    expect(text).not.toContain("market.calendar");
    expect(text).toContain("agent-context");
  });
});

/**
 * 把 SSE 响应文本拆成事件列表
 *
 * :param text: 完整的 SSE 响应文本。
 * :return: 按出现顺序排列的事件名与数据。
 */
function sse_events(text: string): { event: string; data: string }[] {
  const result: { event: string; data: string }[] = [];
  for (const block of text.split("\n\n")) {
    if (block.trim() === "") {
      continue;
    }
    let event = "message";
    const data: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("event: ")) {
        event = line.slice(7);
      } else if (line.startsWith("data: ")) {
        data.push(line.slice(6));
      } else if (line === "data:") {
        data.push("");
      }
    }
    result.push({ event, data: data.join("\n") });
  }
  return result;
}

describe("卡片化回答路由", () => {
  it("含引言、三个块与一个错误块时 SSE 按完整序列发送", async () => {
    const script = `以下按收盘数据。
<a2ui>
surface("a1")
root = StockTicker("stock:688981.SH", _)
</a2ui>
<a2ui>
surface("a2")
root = InsightCard("normal", "订单景气", "产能紧张 [[sector:A股半导体]]")
</a2ui>
<a2ui>
surface("a3")
root = MoverBoard("编造依据", ["stock:999999"])
</a2ui>
<a2ui>
surface("a4")
root = FollowUp(["中芯国际能否守住 MA20"])
</a2ui>`;
    const { app } = build_app(undefined, undefined, script);
    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generation: 7,
        selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] },
        question: "报价怎么样",
        history: [],
      }),
    });
    expect(chat.status).toBe(200);
    const events = sse_events(await chat.text());
    expect(events.map((item) => item.event)).toEqual([
      "context", "message", "a2ui", "a2ui", "reject", "a2ui", "raw", "done",
    ]);
    const reject = events.find((item) => item.event === "reject");
    expect(JSON.parse(reject!.data)).toMatchObject({ surfaceId: "a3", reason: "编号不在本轮上下文: stock:999999" });
    expect(events.find((item) => item.event === "raw")?.data).toBe(script);
  });

  it("问答 SSE 依次发送 context、message、raw、done", async () => {
    const { app } = build_app();
    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generation: 7,
        selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] },
        question: "报价怎么样",
        history: [],
      }),
    });
    expect(chat.status).toBe(200);
    const events = sse_events(await chat.text());
    const names = events.map((item) => item.event);
    expect(names[0]).toBe("context");
    expect(names).toContain("message");
    expect(names.at(-2)).toBe("raw");
    expect(names.at(-1)).toBe("done");
    expect(events.find((item) => item.event === "raw")?.data).toContain("依据 [[sector:A股半导体]]");
  });

  it("展开请求先发 web 事件，上下文追加联网资料", async () => {
    const queries: string[] = [];
    const doubao = {
      searchWeb: async (query: string) => {
        queries.push(query);
        return [
          { id: "d1", title: "光刻胶进展", source: "媒体甲", url: "https://example.test/a", summary: "验证推进", publishedAt: "2026-12-05", authority: "", origin: "doubao" },
          { id: "d2", title: "重复链接", source: "媒体乙", url: "https://example.test/a", summary: "重复", publishedAt: "2026-12-05", authority: "", origin: "doubao" },
        ];
      },
    } as unknown as DoubaoClient;
    const { app, llm_calls } = build_app(undefined, doubao);
    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generation: 7,
        selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] },
        question: "国产光刻胶验证进度",
        history: [],
        expand: { origin: "光刻胶国产化进展如何", query: "光刻胶 验证 进展" },
      }),
    });
    expect(chat.status).toBe(200);
    const events = sse_events(await chat.text());
    expect(events[0]?.event).toBe("context");
    expect(events[1]?.event).toBe("web");
    expect(queries).toEqual(["光刻胶国产化进展如何", "光刻胶 验证 进展"]);
    const web = JSON.parse(events[1]!.data) as { id: string; url: string }[];
    expect(web).toHaveLength(1);
    expect(web[0]?.id).toBe("web:1");
    expect(llm_calls[0]).toContain("# 联网资料");
    expect(llm_calls[0]).toContain("[[web:1]]");
  });

  it("系统提示词包含回答范式与组件签名", async () => {
    const { app, llm_systems } = build_app();
    const chat = await app.request("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        generation: 7,
        selection: { watch: ["688981"], kind: [], include: [], exclude: [], all: false, section: [] },
        question: "报价怎么样",
        history: [],
      }),
    });
    await chat.text();
    expect(llm_systems[0]).toContain("先摆数据，再给结论");
    expect(llm_systems[0]).toContain("MoverBoard");
    expect(llm_systems[0]).toContain("ExpandChoice");
  });
});
