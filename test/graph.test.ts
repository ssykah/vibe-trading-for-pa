import { describe, expect, it } from "vitest";
import { graphOf } from "../src/server/graph.js";
import { captureOf } from "../src/server/match.js";
import {
  asSectorName,
  asStockCode,
  asSwCode,
  type MarketAnalysisData,
  type SectorBrief,
  type Snapshot,
  type Stock,
} from "../src/shared/model.js";

function stock(code: string, name: string): Stock {
  return {
    code: asStockCode(code),
    name,
    swLevel1Code: asSwCode("801080.SI"),
    swLevel2Code: asSwCode("801081.SI"),
    swLevel3Code: null,
  };
}

function brief(): SectorBrief {
  return {
    sector: {
      name: asSectorName("A股半导体"),
      description: "半导体设计与制造",
      sectorType: "industry",
      market: "CN",
      alias: [],
    },
    searchIntent: [{ query: "晶圆代工产能与报价变化", where: "晶圆厂产能利用率、代工报价和订单交付证据" }],
    fact: [{
      id: "fact-1",
      sector: asSectorName("A股半导体"),
      title: "产能利用率回升",
      summary: "中芯国际产能利用率回升",
      publishedAt: "2026-12-01",
      influence: 80,
    }],
    insight: [],
    topNews: [{
      id: "news-1",
      title: "代工报价上调",
      source: "测试来源",
      url: "https://example.test/news",
      summary: "中芯国际报价上调",
      publishedAt: "2026-12-01",
      authority: "高",
      origin: "ftshare",
      score: 80,
      reason: "直接涉及报价",
    }],
    evidence: [{ newsId: "news-1", summary: "fact:fact-1#提到中芯国际产能利用率回升。" }],
    analysis: "产能紧张，中芯国际受益。",
  };
}

function snapshot(): Snapshot {
  const smic = stock("688981.SH", "中芯国际");
  return {
    generation: 1,
    generatedAt: "2026-12-01T00:00:00.000Z",
    brief: new Map([[asSectorName("A股半导体"), brief()]]),
    stock: new Map([[smic.code, smic]]),
    stockByName: new Map([["中芯国际", smic.code]]),
    swToSector: new Map([[asSwCode("801081.SI"), [asSectorName("A股半导体")]]]),
    sw: new Map([
      [asSwCode("801080.SI"), { code: asSwCode("801080.SI"), name: "电子", level: 1 }],
      [asSwCode("801081.SI"), { code: asSwCode("801081.SI"), name: "半导体", level: 2 }],
    ]),
    market: null,
    index: [],
    swMetric: new Map(),
    boardQuote: new Map(),
    calendar: ["2026-11-27", "2026-11-30", "2026-12-01", "2026-12-02"],
  };
}

describe("graphOf", () => {
  it("生成板块、新闻、分析，搜索意图以完整语句合并到板块", () => {
    const graph = graphOf(snapshot(), 400000);
    const kinds = graph.node.map((item) => item.body.kind);
    expect(kinds).toContain("sector");
    expect(kinds).not.toContain("searchIntent");
    expect(kinds).toContain("news");
    expect(kinds).not.toContain("evidence");
    expect(kinds).toContain("analysis");
    expect(kinds).not.toContain("fact");
    expect(kinds).not.toContain("insight");
    expect(kinds).not.toContain("stock");
    expect(graph.edge.every((item) => !item.source.startsWith("searchIntent:") && !item.target.startsWith("searchIntent:"))).toBe(true);
    expect(graph.node.find((item) => item.id === "sector:A股半导体")?.body).toMatchObject({
      kind: "sector",
      description: "半导体设计与制造\n搜索意图 晶圆代工产能与报价变化：晶圆厂产能利用率、代工报价和订单交付证据",
    });
    expect(graphOf(snapshot(), 400000)).not.toBe(graph);
  });

  it("同一快照两次调用返回同一对象", () => {
    const current = snapshot();
    expect(graphOf(current, 400000)).toBe(graphOf(current, 400000));
  });

  it("生成市场、七个指数、解禁子节点、attach 边和有成员的成份排行", () => {
    const current = snapshot();
    const analysis: MarketAnalysisData = {
      state: "市场状态：上涨家数占比 60%。",
      rotation: "风格轮动：大盘占优。",
      emotion: "涨停情绪：涨停 60 家。",
      industryStrength: "行业当日强弱：电子领涨。",
      industryQuadrant: "行业趋势与估值象限：电子趋势走强。",
      limitTheme: "涨停主线：半导体。",
      unlock: "解禁压力：未来一周较低。",
      calendar: "当前时间 2026-12-06 09:30（北京时间），时区 Asia/Shanghai，星期日，是否交易日：否，交易时段：非交易日。数据口径：使用最近交易日 2026-12-04 的收盘数据。当前数据对应交易日 2026-12-04，当前数据的上一交易日 2026-12-03，下一交易日 2026-12-07。本月交易日：2026-12-03、2026-12-04、2026-12-07。",
      review: "### 上一交易日复盘\n放量上涨。",
      asOf: "2026-12-04，15:30 刷新",
      today: "2026-12-06",
      todayIsTradingDay: false,
      currentTradeDate: "2026-12-04",
      previousTradeDate: "2026-12-03",
      nextTradeDate: "2026-12-07",
      monthTradeDays: ["2026-12-03", "2026-12-04", "2026-12-07"],
    };
    current.market = {
      snapshot: null,
      flow: null,
      hot: [],
      analysis,
      emotion: analysis.emotion,
      unlock: analysis.unlock,
      calendar: analysis.calendar,
    };
    current.index = [
      ["000001.SH", "上证指数"],
      ["399001.SZ", "深证成指"],
      ["399006.SZ", "创业板指"],
      ["000688.SH", "科创 50"],
      ["000300.SH", "沪深 300"],
      ["000852.SH", "中证 1000"],
      ["932000.CSI", "中证 2000"],
    ].map(([code, name]) => ({ code, name, close: 1000, changePct: 1, closed: true, asOf: "2026-12-04" }));
    current.rank = new Map([[asSwCode("801081.SI"), [{
      code: asStockCode("688981.SH"),
      name: "中芯国际",
      changePct: 4.2,
      amount: 18600000000,
    }]]]);

    current.generatedAt = "2026-12-06T01:30:00.000Z";
    current.calendar = analysis.monthTradeDays;
    const graph = graphOf(current, 400000);
    const market = graph.node.find((item) => item.id === "market:CN");
    expect(market?.body).toMatchObject({ kind: "market", analysis: { currentTradeDate: "2026-12-04" } });
    expect(graph.systemContext).toBe(analysis.calendar);
    expect(graph.node.find((item) => item.id === "unlock:CN")?.body).toEqual({ kind: "unlock", text: analysis.unlock });
    expect(graph.node.some((item) => item.id === "calendar:CN")).toBe(false);
    const index = graph.node.filter((item) => item.body.kind === "index");
    expect(index).toHaveLength(7);
    const marketAttach = graph.edge.filter((item) => item.kind === "attach" && item.source === "market:CN");
    const indexAttach = marketAttach.filter((item) => item.target.startsWith("index:"));
    expect(indexAttach).toHaveLength(7);
    expect(indexAttach.map((item) => item.target).sort()).toEqual(index.map((item) => item.id).sort());
    expect(marketAttach.filter((item) => item.target === "unlock:CN")).toHaveLength(1);
    expect(marketAttach.some((item) => item.target === "calendar:CN")).toBe(false);
    const rank = graph.node.find((item) => item.id === "rank:801081.SI");
    expect(rank?.body).toMatchObject({
      kind: "rank",
      members: [{ code: "688981.SH", name: "中芯国际", changePct: 4.2, amount: 18600000000 }],
    });
    expect(graph.edge.some((item) => item.kind === "attach" && item.source === "sw:801081.SI" && item.target === "rank:801081.SI")).toBe(true);
  });
});

describe("captureOf", () => {
  it("成份与文本提及共同捕获无向三跳内节点", () => {
    const current = snapshot();
    const graph = graphOf(current, 400000);
    const capture = captureOf(current, graph, ["688981"]);
    const ids = capture.captured.map((item) => item.id);
    expect(ids).toContain("sector:A股半导体");
    expect(ids).toContain("news:news-1");
    expect(ids).not.toContain("searchIntent:A股半导体:晶圆代工产能与报价变化");
    expect(ids).toContain("analysis:A股半导体");
    expect(ids).not.toContain("fact:fact-1");
    expect(ids).toContain("stock:688981.SH");
    expect(capture.node.map((item) => item.id)).toContain("valuation:688981.SH");
    expect(capture.edge.some((item) => item.kind === "attach" && item.source === "stock:688981.SH" && item.target === "valuation:688981.SH")).toBe(true);
    expect(capture.edge.some((item) => item.kind === "mention" && item.note.kind === "snippet")).toBe(true);
  });

  it("捕获只生成自选股票与事件", () => {
    const current = snapshot();
    const related = stock("300750.SZ", "宁德时代");
    current.stock.set(related.code, related);
    current.stockByName.set(related.name, related.code);
    const capture = captureOf(current, graphOf(current, 400000), ["688981"]);
    expect(capture.node.map((item) => item.id)).toEqual(expect.arrayContaining([
      "event:688981.SH",
      "stock:688981.SH",
    ]));
    expect(capture.node.map((item) => item.id)).not.toContain("stock:300750.SZ");
    expect(capture.edge.some((item) => item.kind === "attach" && item.source === "stock:688981.SH" && item.target === "event:688981.SH")).toBe(true);
    expect(capture.edge.some((item) => item.id.includes("|correlate|"))).toBe(false);
    expect(capture).not.toHaveProperty("correlate");
  });

  it("未识别输入不产生节点", () => {
    const current = snapshot();
    const capture = captureOf(current, graphOf(current, 400000), ["不存在的公司"]);
    expect(capture.holding[0]?.recognized).toBe(false);
    expect(capture.node).toHaveLength(0);
  });
});
