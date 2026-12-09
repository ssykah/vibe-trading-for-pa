import { describe, expect, it } from "vitest";
import { graphOf } from "../src/server/graph.js";
import { captureOf } from "../src/server/match.js";
import { renderContext } from "../src/server/render.js";
import { resolve_select } from "../src/server/resolve.js";
import { capturedMap, litOf, mergeCapture } from "../src/shared/context.js";
import { asNodeId, asSectorName, asStockCode, type KnowledgeGraph, type MarketAnalysisData, type SectorBrief, type Snapshot } from "../src/shared/model.js";

function brief(name: string, newsId: string): SectorBrief {
  return {
    sector: { name: asSectorName(name), description: `${name}描述`, sectorType: "industry", market: "CN", alias: [] },
    searchIntent: [],
    fact: [],
    insight: [],
    topNews: [{
      id: newsId,
      title: "共同新闻",
      source: "来源",
      url: "https://example.test/a",
      summary: "摘要",
      publishedAt: "2026-12-01",
      authority: "高",
      origin: "ftshare",
      score: 70,
      reason: "重要",
    }],
    evidence: [{ newsId, summary: `fact:${newsId}-fact#提到共同新闻的原始证据。` }],
    analysis: "",
  };
}

function snapshot(): Snapshot {
  return {
    generation: 3,
    generatedAt: "2026-12-02T02:00:00.000Z",
    brief: new Map([
      [asSectorName("A股半导体"), brief("A股半导体", "shared")],
      [asSectorName("A股电子"), brief("A股电子", "shared")],
    ]),
    stock: new Map(),
    stockByName: new Map(),
    swToSector: new Map(),
    sw: new Map(),
    market: null,
    index: [],
    swMetric: new Map(),
    boardQuote: new Map(),
    calendar: ["2026-12-01", "2026-12-02", "2026-12-03"],
  };
}

describe("renderContext", () => {
  it("跨板块新闻只出现一次并注明另属", () => {
    const current = snapshot();
    const graph = graphOf(current, 400000);
    const lit = litOf(graph.node, new Map(), { watch: [], kind: ["news", "sector"], include: [], exclude: [], all: false, section: [] });
    const { markdown, digest } = renderContext(graph, lit, []);
    expect(markdown.match(/\[\[news:shared\]\]/g)).toHaveLength(1);
    expect(markdown).toContain("另属：");
    expect(digest.char).toBe(markdown.length);
    expect(digest.nodeId).toContain("news:shared");
  });

  it("语料摘要并入新闻行并保留来源编号", () => {
    const current = snapshot();
    const graph = graphOf(current, 400000);
    const lit = litOf(graph.node, new Map(), { watch: [], kind: ["news"], include: [], exclude: [], all: false, section: [] });
    const { markdown, digest } = renderContext(graph, lit, []);
    expect(markdown).toContain("fact:shared-fact#提到共同新闻的原始证据");
    expect(markdown).toContain("[[news:shared]]");
    expect(digest.nodeId).toContain("news:shared");
  });

  it("只输出亮起节点", () => {
    const current = snapshot();
    const graph = graphOf(current, 400000);
    const capture = captureOf(current, graph, []);
    const merged = mergeCapture(graph, { ...capture, quote: [] });
    const lit = litOf(merged.node, capturedMap({ ...capture, quote: [] }), {
      watch: [],
      kind: [],
      include: [],
      exclude: [],
      all: false,
      section: [],
    });
    const { markdown } = renderContext(merged, lit, []);
    expect(markdown).not.toContain("[[news:shared]]");
  });

  it("市场七项默认进入上下文，systemContext 始终存在，点亮解禁后补齐九项分析", () => {
    const current = snapshot();
    const analysis: MarketAnalysisData = {
      state: "市场状态：成交额 12000 亿。",
      rotation: "风格轮动：小盘占优。",
      emotion: "涨停情绪：涨停 50 家。",
      industryStrength: "行业当日强弱：电子领涨。",
      industryQuadrant: "行业趋势与估值象限：电子低估值。",
      limitTheme: "涨停主线：半导体。",
      unlock: "解禁压力：第 1 周解禁市值 80 亿。",
      calendar: "当前时间 2026-12-06 09:30（北京时间），时区 Asia/Shanghai，星期日，是否交易日：否，交易时段：非交易日。数据口径：使用最近交易日 2026-12-04 的收盘数据。当前数据对应交易日 2026-12-04，当前数据的上一交易日 2026-12-03，下一交易日 2026-12-07。本月交易日：2026-12-03、2026-12-04、2026-12-07。",
      review: "### 上一交易日复盘\n观察成交额。",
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
    current.generatedAt = "2026-12-06T01:30:00.000Z";
    current.calendar = analysis.monthTradeDays;
    const graph = graphOf(current, 400000);
    expect(graph.systemContext).toBe(analysis.calendar);
    expect(graph.node.some((item) => item.id === "calendar:CN")).toBe(false);
    const defaultSelection = resolve_select({ watch: [] }, current, graph);
    expect(defaultSelection.kind).not.toContain("unlock");
    expect(defaultSelection.exclude).toContain("unlock:CN");

    const defaultLit = litOf(graph.node, new Map(), { watch: [], kind: ["market"], include: [], exclude: [], all: false, section: [] });
    const defaultDoc = renderContext(graph, defaultLit, []);
    const marketText = [
      analysis.state,
      analysis.rotation,
      analysis.emotion,
      analysis.industryStrength,
      analysis.industryQuadrant,
      analysis.limitTheme,
      analysis.review,
    ];
    for (const text of marketText) {
      expect(defaultDoc.markdown).toContain(text);
    }
    expect(defaultDoc.markdown).toContain(analysis.calendar);
    expect(defaultDoc.markdown).not.toContain(analysis.unlock);
    expect(defaultDoc.digest.nodeId).not.toContain("unlock:CN");

    const selected = resolve_select({ watch: [], content: ["market", "market.unlock"] }, current, graph);
    expect(selected.kind).toEqual(["market", "unlock"]);
    expect(selected.section).toEqual([]);
    const selectedDoc = renderContext(graph, litOf(graph.node, new Map(), selected), []);
    for (const text of [...marketText, analysis.unlock, analysis.calendar]) {
      expect(selectedDoc.markdown).toContain(text);
    }
    expect(selectedDoc.markdown).toContain("[[unlock:CN]]");
  });

  it("空选择仍渲染 systemContext，digest 不包含节点", () => {
    const graph = graphOf(snapshot(), 400000);
    const lit = litOf(graph.node, new Map(), { watch: [], kind: [], include: [], exclude: [], all: false, section: [] });
    const doc = renderContext(graph, lit, []);
    expect(doc.digest.nodeId).toHaveLength(0);
    expect(doc.markdown).toContain(graph.systemContext);
    expect(doc.markdown.indexOf(graph.systemContext)).toBeLessThan(doc.markdown.indexOf("快照版本"));
  });

  it("估值节点随股票点亮，单位与涨跌幅正确", () => {
    const graph: KnowledgeGraph = {
      generation: 1,
      generatedAt: "2026-12-06T01:30:00.000Z",
      systemContext: "当前时间 2026-12-06 09:30（北京时间）。",
      maxContextChar: 400000,
      node: [
        {
          id: asNodeId("stock:688981.SH"),
          label: "中芯国际",
          weight: 12,
          body: { kind: "stock", code: asStockCode("688981.SH"), name: "中芯国际", quote: null, factor: null, flow: null },
        },
        {
          id: asNodeId("valuation:688981.SH"),
          label: "中芯国际估值",
          weight: 8,
          body: {
            kind: "valuation",
            stock: asStockCode("688981.SH"),
            valuation: {
              asOf: "2026-12-04",
              peTtm: 62.4,
              peLyr: 65.1,
              pbMrq: 4.2,
              pcfTtm: 30.1,
              psTtm: 8.2,
              peg: 1.2,
              totalMarketCap: 768000000000,
              floatMarketCap: 520000000000,
              totalShares: 7950000000,
              floatShares: 5380000000,
              close: 96.5,
              changePct: 0.24,
            },
          },
        },
      ],
      edge: [{
        id: "stock:688981.SH|attach|valuation:688981.SH",
        source: asNodeId("stock:688981.SH"),
        target: asNodeId("valuation:688981.SH"),
        kind: "attach",
        note: { kind: "none" },
      }],
    };
    const lit = litOf(graph.node, new Map(), { watch: [], kind: ["stock", "valuation"], include: [], exclude: [], all: false, section: [] });
    const { markdown, digest } = renderContext(graph, lit, []);
    expect(markdown).toContain("[[valuation:688981.SH]]");
    expect(markdown).toContain("PE(TTM) 62.4");
    expect(markdown).toContain("总市值 7680.00 亿元");
    expect(markdown).toContain("流通市值 5200.00 亿元");
    expect(markdown).toContain("总股本 79.50 亿股");
    expect(markdown).toContain("流通股本 53.80 亿股");
    expect(markdown).toContain("涨跌幅 0.24%");
    expect(markdown).not.toContain("涨跌幅 24%");
    expect(digest.count.valuation).toBe(1);
  });

  it("指数日 K 使用点位和亿元单位", () => {
    const graph: KnowledgeGraph = {
      generation: 1,
      generatedAt: "2026-12-06T01:30:00.000Z",
      systemContext: "当前时间 2026-12-06 09:30（北京时间）。",
      maxContextChar: 400000,
      node: [{
        id: asNodeId("index:000001.SH"),
        label: "上证指数",
        weight: 11,
        body: {
          kind: "index",
          code: "000001.SH",
          name: "上证指数",
          candles: [{
            symbol: asStockCode("000001.SH"),
            time: "2026-12-04",
            open: 3900,
            high: 3920,
            low: 3890,
            close: 3910,
            changePct: 0.62,
            amount: 598819636648.45,
            turnoverRate: null,
          }],
        },
      }],
      edge: [],
    };
    const lit = litOf(graph.node, new Map(), { watch: [], kind: ["index"], include: [], exclude: [], all: false, section: [] });
    const { markdown } = renderContext(graph, lit, []);
    expect(markdown).toContain("3910 点 收盘点位，涨跌幅 0.62%");
    expect(markdown).toContain("开盘（点）");
    expect(markdown).toContain("5988.20");
    expect(markdown).not.toContain("开盘（元）");
  });
});
