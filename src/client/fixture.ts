import { capture_within_hop, WATCH_CAPTURE_HOP } from "../shared/context.js";
import {
  asNodeId,
  asSectorName,
  asStockCode,
  asSwCode,
  type Candle,
  type Capture,
  type GraphEdge,
  type GraphNode,
  type KnowledgeGraph,
  type MarketAnalysisData,
  type Stock,
  type StockDetail,
  type StockFlowDay,
} from "../shared/model.js";

function node(id: string, label: string, weight: number, body: GraphNode["body"]): GraphNode {
  return { id: asNodeId(id), label, weight, body };
}

function edge(source: string, target: string, kind: GraphEdge["kind"], note: GraphEdge["note"] = { kind: "none" }): GraphEdge {
  return { id: `${source}|${kind}|${target}`, source: asNodeId(source), target: asNodeId(target), kind, note };
}

const semiconductor = "sector:A股半导体";
const power = "sector:A股电力设备";

const fixtureFlowDaily: StockFlowDay[] = [
  { date: "2026-11-23", close: 10.75, changePct: -1.1, turnoverRate: 0.24, inflow: 391000000, outflow: 452000000, netAmount: -6095300, turnoverAmount: 843000000 },
  { date: "2026-11-24", close: 10.69, changePct: -0.56, turnoverRate: 0.22, inflow: 381000000, outflow: 390000000, netAmount: -9133600, turnoverAmount: 772000000 },
  { date: "2026-11-25", close: 10.67, changePct: -0.19, turnoverRate: 0.22, inflow: 456000000, outflow: 306000000, netAmount: 149000000, turnoverAmount: 762000000 },
  { date: "2026-11-26", close: 10.72, changePct: 0.47, turnoverRate: 0.16, inflow: 288000000, outflow: 273000000, netAmount: 14857400, turnoverAmount: 560000000 },
  { date: "2026-11-27", close: 10.55, changePct: -1.59, turnoverRate: 0.24, inflow: 404000000, outflow: 440000000, netAmount: -35933400, turnoverAmount: 844000000 },
  { date: "2026-11-30", close: 10.23, changePct: -3.03, turnoverRate: 0.41, inflow: 596000000, outflow: 727000000, netAmount: -131000000, turnoverAmount: 1393000000 },
  { date: "2026-12-01", close: 10.26, changePct: 0.29, turnoverRate: 0.22, inflow: 402000000, outflow: 343000000, netAmount: 58948800, turnoverAmount: 744000000 },
  { date: "2026-12-02", close: 10.26, changePct: 0, turnoverRate: 0.22, inflow: 366000000, outflow: 384000000, netAmount: -18389300, turnoverAmount: 749000000 },
  { date: "2026-12-03", close: 10.35, changePct: 0.88, turnoverRate: 0.16, inflow: 306000000, outflow: 241000000, netAmount: 64792200, turnoverAmount: 547000000 },
  { date: "2026-12-04", close: 10.41, changePct: 0.58, turnoverRate: 0.23, inflow: 415000000, outflow: 390000000, netAmount: 24959400, turnoverAmount: 805000000 },
];

const fixtureMarketAnalysis: MarketAnalysisData = {
  state: "市场状态：成交额 12500.00 亿元；上涨家数占比 58.4%。",
  rotation: "风格轮动：1 日大盘减小盘 0.35 个百分点。",
  emotion: "涨停情绪：涨停 68 家；跌停 4 家；炸板率 22.7%。",
  industryStrength: "行业当日强弱：领涨行业 电子、电力设备。",
  industryQuadrant: "行业趋势与估值象限：电子趋势走强，估值分位 62%。",
  limitTheme: "涨停主线：半导体 18 家，关联板块 A股半导体。",
  unlock: "解禁压力：第 1 周解禁市值 8600000000，重点行业 电子。",
  calendar: "当前时间 2026-12-06 09:30（北京时间），星期日，非交易日，上一交易日 2026-12-04。当前数据对应交易日 2026-12-04，当前数据的上一交易日 2026-12-03，下一交易日 2026-12-07。本月交易日：2026-12-01、2026-12-02、2026-12-03、2026-12-04、2026-12-07、2026-12-08、2026-12-09、2026-12-10、2026-12-11。",
  review: "### 上一交易日复盘\n成交额放大，电子与电力设备领涨。下一交易日观察量能能否延续。",
  asOf: "2026-12-04，15:30 刷新",
  today: "2026-12-06",
  todayIsTradingDay: false,
  currentTradeDate: "2026-12-04",
  previousTradeDate: "2026-12-03",
  nextTradeDate: "2026-12-07",
  monthTradeDays: [
    "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04",
    "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11",
  ],
};

const fixtureIndex = [
  { code: "000001.SH", name: "上证指数", close: 3920.18, changePct: 0.62 },
  { code: "399001.SZ", name: "深证成指", close: 13108.42, changePct: 0.88 },
  { code: "399006.SZ", name: "创业板指", close: 2788.16, changePct: 1.12 },
  { code: "000688.SH", name: "科创 50", close: 1362.45, changePct: 1.36 },
  { code: "000300.SH", name: "沪深 300", close: 4620.37, changePct: 0.71 },
  { code: "000852.SH", name: "中证 1000", close: 7482.65, changePct: 0.26 },
  { code: "932000.CSI", name: "中证 2000", close: 2986.34, changePct: -0.18 },
] as const;

export const fixtureGraph: KnowledgeGraph = {
  generation: 1,
  generatedAt: "2026-12-02T02:00:00.000Z",
  systemContext: fixtureMarketAnalysis.calendar,
  maxContextChar: 400000,
  node: [
    node("market:CN", "市场", 16, {
      kind: "market",
      snapshot: {
        asOf: "2026-12-04 15:00 北京时间",
        up: 3048,
        down: 1986,
        flat: 184,
        turnover: "12500.00 亿元",
        limitUp: 68,
        limitDown: 4,
        limitBreak: 20,
      },
      flow: {
        asOf: "2026-12-04",
        mainNet: 18600000000,
        xlargeNet: 12200000000,
        largeNet: 6400000000,
        midNet: -3800000000,
        smallNet: -14800000000,
        northAmount: "1680.00 亿元",
      },
      emotion: fixtureMarketAnalysis.emotion,
      hotList: [
        { rank: 1, code: "688981.SH", name: "中芯国际", hot: 98.6, changePct: 4.28 },
        { rank: 2, code: "300750.SZ", name: "宁德时代", hot: 95.2, changePct: 2.16 },
      ],
      analysis: fixtureMarketAnalysis,
      unlock: fixtureMarketAnalysis.unlock,
      calendar: fixtureMarketAnalysis.calendar,
    }),
    node("unlock:CN", "解禁压力", 7, { kind: "unlock", text: fixtureMarketAnalysis.unlock }),
    ...fixtureIndex.map((item) => node(`index:${item.code}`, item.name, 11, {
      kind: "index",
      code: item.code,
      name: item.name,
      point: { code: item.code, name: item.name, close: item.close, changePct: item.changePct, closed: true, asOf: "2026-12-04" },
    })),
    node("rank:801081.SI", "半导体排行", 8, {
      kind: "rank",
      swCode: asSwCode("801081.SI"),
      members: [
        { code: asStockCode("688981.SH"), name: "中芯国际", changePct: 4.28, amount: 18600000000 },
        { code: asStockCode("688012.SH"), name: "中微公司", changePct: 3.76, amount: 8200000000 },
        { code: asStockCode("603501.SH"), name: "豪威集团", changePct: -1.24, amount: 5600000000 },
      ],
    }),
    node("rank:801730.SI", "电力设备排行", 8, {
      kind: "rank",
      swCode: asSwCode("801730.SI"),
      members: [
        { code: asStockCode("300750.SZ"), name: "宁德时代", changePct: 2.16, amount: 15200000000 },
        { code: asStockCode("300274.SZ"), name: "阳光电源", changePct: 3.08, amount: 9800000000 },
        { code: asStockCode("002129.SZ"), name: "TCL 中环", changePct: -2.12, amount: 4200000000 },
      ],
    }),
    node(semiconductor, "半导体", 14, { kind: "sector", name: asSectorName("A股半导体"), description: "覆盖芯片设计、制造、设备与材料。\n搜索意图 国产替代：设备订单\n搜索意图 产能利用率：晶圆厂", alias: ["芯片"], quote: "2026-12-04 收盘 4862.18，成交额 186000000000，涨跌幅 2.36%" }),
    node(power, "电力设备", 14, { kind: "sector", name: asSectorName("A股电力设备"), description: "覆盖储能、电池与电网设备。\n搜索意图 储能招标：电网", alias: [], quote: "2026-12-04 收盘 6820.37，成交额 152000000000，涨跌幅 1.08%" }),
    node("sw:801081.SI", "半导体", 9, { kind: "sw", code: asSwCode("801081.SI"), level: 2, metric: "TTM PE 48.6，PE 分位 62%，当日涨跌幅 2.36%" }),
    node("sw:801730.SI", "电力设备", 9, { kind: "sw", code: asSwCode("801730.SI"), level: 2, metric: "TTM PE 28.4，PE 分位 46%，当日涨跌幅 1.08%" }),
    node("news:semi", "半导体设备订单上修", 9, { kind: "news", title: "半导体设备订单上修", source: "模拟来源", url: "https://example.test/semi", summary: "设备交付周期缩短，资本开支上修。", publishedAt: "2026-12-01", score: 86, reason: "直接改变盈利预期", evidence: "fact:semi-fact#提到中芯国际产能利用率回升，设备厂排产拉长；insight:semi-insight#提到订单能见度改善，市场仍按短期利润定价。" }),
    node("news:power", "储能招标超预期", 8, { kind: "news", title: "储能招标超预期", source: "模拟来源", url: "https://example.test/power", summary: "电网侧储能招标量上修。", publishedAt: "2026-12-01", score: 74, reason: "需求超预期", evidence: "fact:power-fact#提到电网侧储能招标量增加；web:power-web#提到多个省份公布储能项目开工计划。" }),
    node("analysis:A股半导体", "影响分析", 10, { kind: "analysis", sector: asSectorName("A股半导体"), markdown: "订单能见度提高到明年上半年。设备环节受益更直接。" }),
    node("analysis:A股电力设备", "影响分析", 10, { kind: "analysis", sector: asSectorName("A股电力设备"), markdown: "储能招标放量，电池环节利润仍受价格约束。" }),
  ],
  edge: [
    edge("market:CN", "unlock:CN", "attach"),
    ...fixtureIndex.map((item) => edge("market:CN", `index:${item.code}`, "attach")),
    edge("sw:801081.SI", "rank:801081.SI", "attach"),
    edge("sw:801730.SI", "rank:801730.SI", "attach"),
    edge("sw:801081.SI", semiconductor, "map"),
    edge("sw:801730.SI", power, "map"),
    edge(semiconductor, "news:semi", "belong", { kind: "score", score: 86, reason: "直接改变盈利预期" }),
    edge(power, "news:power", "belong", { kind: "score", score: 74, reason: "需求超预期" }),
    edge(semiconductor, "analysis:A股半导体", "analyze"),
    edge(power, "analysis:A股电力设备", "analyze"),
    edge("analysis:A股半导体", "news:semi", "cite"),
  ],
};

export const fixtureStock: Stock[] = [
  { code: asStockCode("688981.SH"), name: "中芯国际", swLevel1Code: asSwCode("801080.SI"), swLevel2Code: asSwCode("801081.SI"), swLevel3Code: null },
  { code: asStockCode("300750.SZ"), name: "宁德时代", swLevel1Code: asSwCode("801730.SI"), swLevel2Code: asSwCode("801730.SI"), swLevel3Code: null },
];

export function candleOf(code: string): Candle[] {
  const rows: Candle[] = [];
  let close = code.startsWith("688") ? 96 : 210;
  for (let index = 0; index < 60; index += 1) {
    const day = new Date(Date.UTC(2026, 9, 1 + index));
    const open = close;
    close = Math.round(close * (1 + Math.sin(index / 5) * 0.012) * 100) / 100;
    rows.push({
      symbol: asStockCode(code),
      time: day.toISOString().slice(0, 10),
      open,
      high: Math.max(open, close) + 1.2,
      low: Math.min(open, close) - 1.1,
      close,
      changePct: Math.round((close - open) / open * 10000) / 100,
      amount: 8_000_000_000 + index * 10_000_000,
      turnoverRate: 0.021,
    });
  }
  return rows;
}

export function fixtureCapture(holding: string): Capture {
  const tokens = holding.split(/[\n,，、\s]+/).map((item) => item.trim()).filter((item) => item !== "");
  const found = tokens.map((token) => fixtureStock.find((item) => item.code === token || item.code.startsWith(`${token}.`) || item.name === token) ?? null);
  const extraNode: GraphNode[] = [];
  const extraEdge: GraphEdge[] = [];
  const stock_by_id = new Map<string, Stock["code"]>();
  found.forEach((item) => {
    if (!item) {
      return;
    }
    const id = `stock:${item.code}`;
    const latest = candleOf(item.code).at(-1)!;
    extraNode.push(node(id, item.name, 12, {
      kind: "stock",
      code: item.code,
      name: item.name,
      quote: {
        asOf: `${latest.time}T15:00:00+08:00`,
        price: latest.close,
        changePct: latest.changePct,
        amplitude: 3.28,
        turnoverRate: latest.turnoverRate === null ? null : latest.turnoverRate * 100,
        volumeRatio: 1.36,
        marketCap: item.code.startsWith("688") ? 768000000000 : 920000000000,
        peTtm: item.code.startsWith("688") ? 62.4 : 24.8,
        change5: 3.62,
        change20: 8.16,
        st: false,
        missing: false,
      },
      factor: {
        ma20: latest.close * 0.96,
        ma60: latest.close * 0.91,
        bollUpper: latest.close * 1.08,
        bollMid: latest.close,
        bollLower: latest.close * 0.92,
        atr: 2.36,
        rsi: 61.2,
        kdjK: 68.4,
        kdjD: 62.8,
        kdjJ: 79.6,
        pattern: "放量突破",
        asOf: latest.time,
      },
      flow: {
        minute: {
          minute: "2026-12-07 14:30",
          mainNet: item.code.startsWith("688") ? -3903382.92 : 125600000,
          xlargeNet: item.code.startsWith("688") ? -10358036 : 68000000,
          largeNet: item.code.startsWith("688") ? 6454653.08 : 57600000,
          mediumNet: item.code.startsWith("688") ? 13672649.9 : -32000000,
          smallNet: item.code.startsWith("688") ? -9760734.3 : -93600000,
          totalNet: item.code.startsWith("688") ? 8532.68 : 0,
          asOf: "2026-12-07",
          source: "intraday",
        },
        daily: fixtureFlowDaily,
      },
    }));
    const eventId = `event:${item.code}`;
    extraNode.push(node(eventId, `${item.name}事件`, 8, {
      kind: "event",
      stock: item.code,
      unlock: [{ date: "2026-12-18", marketCap: 2600000000, ratio: 0.018 }],
      comment: { score: 78, focus: 86, desire: 72, org: 64, asOf: "2026-12-07" },
      limitBrief: `${item.name}上一交易日成交活跃，换手率与量能同步上升。`,
      limitAttribution: "行业景气度改善，订单预期上修。",
    }));
    const sw = item.code.startsWith("688") ? "sw:801081.SI" : "sw:801730.SI";
    const valuationId = `valuation:${item.code}`;
    const high = item.code.startsWith("688");
    extraNode.push(node(valuationId, `${item.name}估值`, 8, {
      kind: "valuation",
      stock: item.code,
      valuation: {
        asOf: latest.time,
        peTtm: high ? 62.4 : 24.8,
        peLyr: high ? 65.1 : 26.3,
        pbMrq: high ? 4.2 : 3.1,
        pcfTtm: high ? 30.1 : 18.4,
        psTtm: high ? 8.2 : 4.6,
        peg: high ? 1.2 : 0.9,
        totalMarketCap: high ? 768000000000 : 920000000000,
        floatMarketCap: high ? 520000000000 : 780000000000,
        totalShares: high ? 7950000000 : 4400000000,
        floatShares: high ? 5380000000 : 3730000000,
        close: latest.close,
        changePct: latest.changePct,
      },
    }));
    extraEdge.push(edge(id, sw, "constituent"));
    extraEdge.push(edge(id, eventId, "attach"));
    extraEdge.push(edge(id, valuationId, "attach"));
    extraEdge.push(edge(id, item.code.startsWith("688") ? "news:semi" : "news:power", "mention", {
      kind: "snippet",
      text: `${item.name}产能利用率回升`,
      start: 0,
      end: item.name.length,
    }));
    stock_by_id.set(id, item.code);
  });
  const captured = capture_within_hop(
    [...fixtureGraph.node, ...extraNode],
    [...fixtureGraph.edge, ...extraEdge],
    [...stock_by_id.keys()].map(asNodeId),
    WATCH_CAPTURE_HOP,
  );
  return {
    generation: 1,
    holding: tokens.map((token, index) => ({ input: token, stock: found[index] ?? null, recognized: found[index] !== null })),
    node: extraNode,
    edge: extraEdge,
    captured: [...captured.entries()].map(([id, root]) => ({ id, stock: [...root].map((root_id) => stock_by_id.get(root_id)!) })),
    quote: found.flatMap((item) => {
      if (!item) {
        return [];
      }
      const last = candleOf(item.code).at(-1);
      return last ? [{ code: item.code, close: last.close, changePct: last.changePct, time: last.time }] : [];
    }),
  };
}

export function fixtureDetail(code: string): StockDetail {
  const found = fixtureStock.find((item) => item.code === code || item.code.startsWith(`${code}.`));
  if (!found) {
    throw new Error("没有这只股票");
  }
  return {
    stock: found,
    swPath: [
      { code: asSwCode("801080.SI"), name: found.code.startsWith("688") ? "电子" : "电力设备", level: 1 },
      { code: found.swLevel2Code ?? asSwCode("801081.SI"), name: found.code.startsWith("688") ? "半导体" : "电力设备", level: 2 },
    ],
    candle: candleOf(found.code),
  };
}
