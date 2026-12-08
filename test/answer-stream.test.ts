import { describe, expect, it } from "vitest";
import { A2uiGenerator, Catalog, CatalogConfig } from "@a2ui/agent";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import {
  ANSWER_CATALOG_ID,
  BASIC_CATALOG_ID,
  catalogDocOf,
  type WireCard,
} from "../src/shared/answer-catalog.js";
import { AnswerStream, type AnswerEvent, type AnswerSource } from "../src/server/answer.js";
import {
  asNodeId,
  asSectorName,
  asStockCode,
  asSwCode,
  type Candle,
  type GraphNode,
  type Snapshot,
} from "../src/shared/model.js";

function candle(code: string, time: string, close: number, changePct: number): Candle {
  return {
    symbol: asStockCode(code),
    time,
    open: close,
    high: close,
    low: close,
    close,
    changePct,
    amount: 1000,
    turnoverRate: 0.02,
  };
}

function node(id: string, label: string, body: GraphNode["body"]): GraphNode {
  return { id: asNodeId(id), label, weight: 1, body };
}

function snapshot(): Snapshot {
  return {
    generation: 7,
    generatedAt: "2026-12-04T07:00:00.000Z",
    brief: new Map(),
    stock: new Map(),
    stockByName: new Map(),
    swToSector: new Map(),
    sw: new Map([[asSwCode("801081.SI"), { code: asSwCode("801081.SI"), name: "半导体", level: 2 }]]),
    market: {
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
        xlargeNet: null,
        largeNet: null,
        midNet: null,
        smallNet: null,
        northAmount: "980.00 亿元",
      },
      hot: [],
      analysis: null,
    },
    index: [],
    indexCandles: new Map([["000001.SH", [
      candle("000001.SH", "2026-12-03", 3900, 0.1),
      candle("000001.SH", "2026-12-04", 3920.18, 0.62),
    ]]]),
    swMetric: new Map(),
    boardQuote: new Map(),
    board: new Map([["半导体", { time: "2026-12-04", open: 100, high: 105, low: 99, close: 104, amount: 1000, changePct: 3.2 }]]),
    calendar: ["2026-12-03", "2026-12-04", "2026-12-07"],
  };
}

function source(web: AnswerSource["web"] = []): AnswerSource {
  const nodes = new Map([
    [asNodeId("market:CN"), node("market:CN", "市场", {
      kind: "market",
      snapshot: snapshot().market!.snapshot,
      flow: snapshot().market!.flow,
      emotion: null,
      hotList: [],
      analysis: null,
      unlock: null,
      calendar: null,
    })],
    [asNodeId("stock:688981"), node("stock:688981", "中芯国际", {
      kind: "stock",
      code: asStockCode("688981"),
      name: "中芯国际",
      quote: {
        asOf: "2026-12-04",
        price: 129.25,
        changePct: -0.58,
        amplitude: 2.1,
        turnoverRate: 1.2,
        volumeRatio: 0.9,
        marketCap: 1e12,
        peTtm: 82.86,
        change5: 1.2,
        change20: 3.4,
        st: false,
        missing: false,
      },
      factor: { ma20: 120.5, ma60: 113.96, bollUpper: 139.43, bollMid: 120.5, bollLower: 101.57, atr: 6.68, rsi: 56.42, kdjK: 64, kdjD: 70, kdjJ: 50, pattern: null, asOf: "2026-12-04" },
      flow: null,
    })],
    [asNodeId("stock:300750"), node("stock:300750", "宁德时代", {
      kind: "stock",
      code: asStockCode("300750"),
      name: "宁德时代",
      quote: {
        asOf: "2026-12-04",
        price: 260,
        changePct: 6.2,
        amplitude: 7,
        turnoverRate: 2,
        volumeRatio: 1.4,
        marketCap: 1e12,
        peTtm: 30,
        change5: 4,
        change20: 8,
        st: false,
        missing: false,
      },
      factor: null,
      flow: null,
    })],
    [asNodeId("stock:600000"), node("stock:600000", "浦发银行", {
      kind: "stock",
      code: asStockCode("600000"),
      name: "浦发银行",
      quote: {
        asOf: "2026-12-04",
        price: 10,
        changePct: 9.95,
        amplitude: 10,
        turnoverRate: 1,
        volumeRatio: 1,
        marketCap: 1e11,
        peTtm: 5,
        change5: 1,
        change20: 2,
        st: false,
        missing: false,
      },
      factor: null,
      flow: null,
    })],
    [asNodeId("stock:000001"), node("stock:000001", "平安银行", {
      kind: "stock",
      code: asStockCode("000001"),
      name: "平安银行",
      quote: {
        asOf: "2026-12-04",
        price: 11,
        changePct: -1.2,
        amplitude: 2,
        turnoverRate: 1,
        volumeRatio: 1,
        marketCap: 1e11,
        peTtm: 5,
        change5: 1,
        change20: 2,
        st: false,
        missing: false,
      },
      factor: null,
      flow: null,
    })],
    [asNodeId("index:000001.SH"), node("index:000001.SH", "上证指数", {
      kind: "index",
      code: "000001.SH",
      name: "上证指数",
      candles: [candle("000001.SH", "2026-12-03", 3900, 0.1), candle("000001.SH", "2026-12-04", 3920.18, 0.62)],
    })],
    [asNodeId("sector:A股半导体"), node("sector:A股半导体", "A股半导体", {
      kind: "sector",
      name: asSectorName("A股半导体"),
      description: "半导体制造",
      alias: [],
      quote: "",
    })],
    [asNodeId("news:1"), node("news:1", "报价上调", {
      kind: "news",
      title: "报价上调",
      source: "来源",
      url: "https://example.test/n",
      summary: "中芯国际报价上调",
      publishedAt: "2026-12-01",
      score: 86,
      reason: "直接影响",
      evidence: "",
    })],
  ]);
  return {
    node: nodes,
    snapshot: snapshot(),
    candle: async (codes, day) => {
      const result = new Map();
      for (const code of codes) {
        result.set(code, [
          candle(code, "2026-12-03", 100, 0.1),
          candle(code, "2026-12-04", 101, 1),
        ].slice(-day));
      }
      return result;
    },
    web,
  };
}

function processor() {
  const generator = new A2uiGenerator([
    new CatalogConfig(basicCatalog),
    new CatalogConfig(Catalog.fromJson(catalogDocOf())),
  ]);
  return generator.createProcessor({
    "1.0": { supportedCatalogIds: [ANSWER_CATALOG_ID, BASIC_CATALOG_ID] },
  });
}

async function run(
  input: string,
  web: AnswerSource["web"] = [],
  source_override?: AnswerSource,
): Promise<AnswerEvent[]> {
  const stream = new AnswerStream(processor(), source_override ?? source(web));
  const events: AnswerEvent[] = [];
  for (const ch of input) {
    for await (const event of stream.feed(ch)) {
      events.push(event);
    }
  }
  for await (const event of stream.close()) {
    events.push(event);
  }
  return events;
}

function cards(events: AnswerEvent[]): { surfaceId: string; card: WireCard }[] {
  return events.filter((event) => event.event === "a2ui").map((event) => {
    const message = JSON.parse(event.data) as { createSurface: { surfaceId: string; components: Record<string, unknown>[] } };
    const root = message.createSurface.components[0]!;
    const { id: _id, component, ...props } = root;
    return { surfaceId: message.createSurface.surfaceId, card: { component, props } as WireCard };
  });
}

describe("回答流", () => {
  it("展开轮六个论据模块与结论、追问按顺序填充", async () => {
    const events = await run(`以下按收盘数据。
<a2ui>
surface("a1")
root = MoverBoard("自选涨跌", ["stock:688981", "stock:300750", "stock:600000", "stock:000001"])
</a2ui>
<a2ui>
surface("a2")
root = StockTicker("stock:688981", "关注 MA20")
</a2ui>
<a2ui>
surface("a3")
root = StatGroup(["breadth", "turnover", "limitUp"])
</a2ui>
<a2ui>
surface("a4")
root = DataTable("估值对比", [{key: "name", label: "名称", format: "text"}, {key: "pe", label: "PE", format: "num"}], [{name: "中芯国际", pe: 82.86}])
</a2ui>
<a2ui>
surface("a5")
root = LineChart("近 20 日", ["stock:688981"], 20)
</a2ui>
<a2ui>
surface("a6")
root = NewsList("相关新闻", [{id: "news:1", take: "影响有限"}])
</a2ui>
<a2ui>
surface("a7")
root = InsightCard("major", "小盘普跌延续", "上涨家数占比仅 8.24% [[market:CN]]")
</a2ui>
<a2ui>
surface("a8")
root = FollowUp(["中芯国际能否守住 MA20"])
</a2ui>`);
    expect(events[0]).toEqual({ event: "message", data: "以" });
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    const list = cards(events);
    expect(list.map((item) => item.card.component)).toEqual([
      "MoverBoard", "StockTicker", "StatGroup", "DataTable", "LineChart",
      "NewsList", "InsightCard", "FollowUp",
    ]);
    expect(list[0]?.card.props).toMatchObject({
      title: "自选涨跌",
      strong: [{ name: "浦发银行", limit: "up" }, { name: "宁德时代", limit: null }],
      notable: [],
      calm: [{ name: "平安银行" }, { name: "中芯国际" }],
      calmBound: 2,
    });
    expect(list[1]?.card.props).toMatchObject({
      name: "中芯国际",
      price: 129.25,
      change: -0.75,
      priceUnit: "元",
      changePct: -0.58,
      stats: [
        { label: "PE(TTM)", value: "82.86 倍" },
        { label: "换手率", value: "1.20%" },
        { label: "MA20", value: "120.50 元" },
        { label: "RSI", value: "56.42" },
      ],
    });
    expect(list[2]?.card.props).toMatchObject({
      items: [
        { key: "breadthUp", label: "上涨", value: "3048 家", tone: "positive" },
        { key: "breadthFlat", label: "平盘", value: "184 家", tone: "default" },
        { key: "breadthDown", label: "下跌", value: "1986 家", tone: "negative" },
        { key: "turnover", tone: "default" },
        { key: "limitUp", tone: "default" },
      ],
    });
    expect(list[4]?.card.props).toMatchObject({
      format: "number",
      unit: "元",
      subtitle: "20 个交易日",
      height: 220,
      curve: true,
      data: [
        { x: "2026-12-03", y: 100, series: "中芯国际" },
        { x: "2026-12-04", y: 101, series: "中芯国际" },
      ],
    });
    expect(list[5]?.card.props).toMatchObject({ items: [{ title: "报价上调", score: 86 }] });
  });

  it("展开轮正文与观点卡可以引用联网资料编号", async () => {
    const events = await run(`资料显示订单上修 [[web:1]]。
<a2ui>
surface("a1")
root = InsightCard("major", "订单上修", "交付周期延长 [[web:1]]")
</a2ui>`, [{
      id: "web:1",
      title: "订单上修",
      source: "媒体",
      url: "https://example.test/w",
      publishedAt: "2026-12-05",
      summary: "",
    }]);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events).map((item) => item.card.component)).toEqual(["InsightCard"]);
  });

  it("提问轮的展开方向卡原样通过", async () => {
    const events = await run(`上下文缺少光刻胶进展 [[sector:A股半导体]]。
<a2ui>
surface("a1")
root = ExpandChoice("我将从下面几个方向展开分析", [{label: "验证进度", query: "光刻胶 验证 进展"}, {label: "订单变化", query: "光刻胶 订单"}])
</a2ui>`);
    expect(cards(events).map((item) => item.card.component)).toEqual(["ExpandChoice"]);
  });

  it("观点卡引用不在上下文的编号时照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = InsightCard("normal", "编造依据", "依据 [[stock:999999]]")
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events).map((item) => item.card.component)).toEqual(["InsightCard"]);
  });

  it("观点卡正文超过建议字数时照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = InsightCard("normal", "长正文", "这是一段明显超过六十个字的观点正文，用来确认服务端不再按提示词里的字数建议拒绝卡片，模型写多长就显示多长，不再因为字数被拦截 [[market:CN]]")
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events)).toHaveLength(1);
  });

  it("追问问题超过建议字数时照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = FollowUp(["中芯国际在半导体板块整体回调的背景下还能不能守住二十日均线"])
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events)).toHaveLength(1);
  });

  it("展开方向卡不按建议格式书写时照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = ExpandChoice("可以从这些方向继续", [{label: "国产光刻胶验证进度与相关公司订单变化", query: "光刻胶 验证 进展 订单 2026"}, {label: "订单变化", query: "光刻胶 订单"}])
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events).map((item) => item.card.component)).toEqual(["ExpandChoice"]);
  });

  it("折线图使用任意交易日区间", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = LineChart("近 30 日", ["stock:688981"], 30)
</a2ui>`);
    const chart = cards(events)[0]?.card;
    if (chart?.component !== "LineChart") {
      throw new Error("LineChart 没有产出");
    }
    expect(chart.props).toMatchObject({ subtitle: "30 个交易日" });
  });

  it("StockTicker 在行情空值时保留空价格与涨跌", async () => {
    const custom = source();
    const stock = custom.node.get(asNodeId("stock:688981"));
    if (stock?.body.kind !== "stock" || stock.body.quote === null) {
      throw new Error("测试上下文缺少中芯国际行情");
    }
    stock.body.quote = { ...stock.body.quote, price: null, changePct: null };
    const events = await run(`<a2ui>
surface("a1")
root = StockTicker("stock:688981", _)
</a2ui>`, [], custom);
    const ticker = cards(events)[0]?.card;
    if (ticker?.component !== "StockTicker") {
      throw new Error("StockTicker 没有产出");
    }
    expect(ticker.props).toMatchObject({ price: null, change: null, changePct: null });
  });

  it("单条指数线使用点位与扁平日期数据", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = LineChart("上证指数", ["index:000001.SH"], 20)
</a2ui>`);
    const chart = cards(events)[0]?.card;
    if (chart?.component !== "LineChart") {
      throw new Error("LineChart 没有产出");
    }
    expect(chart.props).toMatchObject({
      format: "number",
      unit: "点",
      subtitle: "20 个交易日",
      height: 220,
      curve: true,
      data: [
        { x: "2026-12-03", y: 3900, series: "上证指数" },
        { x: "2026-12-04", y: 3920.18, series: "上证指数" },
      ],
    });
  });

  it("多条线换算成起点为 0 的百分点数据", async () => {
    const custom = source();
    custom.candle = async (codes, day) => {
      const result = new Map();
      for (const code of codes) {
        result.set(code, [
          candle(code, "2026-12-03", 100, 0),
          candle(code, "2026-12-04", 106.2, 6.2),
        ].slice(-day));
      }
      return result;
    };
    const events = await run(`<a2ui>
surface("a1")
root = LineChart("对比", ["stock:688981", "index:000001.SH"], 20)
</a2ui>`, [], custom);
    const chart = cards(events)[0]?.card;
    if (chart?.component !== "LineChart") {
      throw new Error("LineChart 没有产出");
    }
    expect(chart.props).toMatchObject({ format: "percent", unit: "%", height: 220, curve: true });
    expect(chart.props.data.filter((item) => item.series === "中芯国际")).toEqual([
      { x: "2026-12-03", y: 0, series: "中芯国际" },
      { x: "2026-12-04", y: 6.2, series: "中芯国际" },
    ]);
    expect(chart.props.data.find((item) => item.series === "上证指数")?.y).toBe(0);
  });

  it("MoverBoard 三类节点按各自阈值分档", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = MoverBoard("三类", ["stock:300750", "stock:688981", "index:000001.SH", "sector:A股半导体"])
</a2ui>`);
    const list = cards(events);
    expect(list[0]?.card.props).toMatchObject({
      strong: [{ name: "宁德时代" }, { name: "A股半导体" }],
      notable: [],
      calm: [{ name: "上证指数" }, { name: "中芯国际" }],
      calmBound: 2,
    });
  });

  it("第 3 张 major 观点卡照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = InsightCard("major", "结论一", "依据一 [[market:CN]]")
</a2ui>
<a2ui>
surface("a2")
root = InsightCard("major", "结论二", "依据二 [[market:CN]]")
</a2ui>
<a2ui>
surface("a3")
root = InsightCard("major", "结论三", "依据三 [[market:CN]]")
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events)).toHaveLength(3);
  });

  it("论据模块超过建议数量时照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = MoverBoard("涨跌", ["stock:688981"])
</a2ui>
<a2ui>
surface("a2")
root = MoverBoard("涨跌", ["stock:300750"])
</a2ui>
<a2ui>
surface("a3")
root = MoverBoard("涨跌", ["stock:600000"])
</a2ui>
<a2ui>
surface("a4")
root = MoverBoard("涨跌", ["stock:000001"])
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events)).toHaveLength(4);
  });

  it("数据型卡片引用不在上下文的编号时只拒绝该块", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = MoverBoard("涨跌", ["stock:999999"])
</a2ui>
<a2ui>
surface("a2")
root = MoverBoard("涨跌", ["stock:688981"])
</a2ui>`);
    const rejects = events.filter((event) => event.event === "reject");
    expect(rejects).toHaveLength(1);
    expect(JSON.parse(rejects[0]!.data)).toMatchObject({ surfaceId: "a1", reason: "编号不在本轮上下文: stock:999999" });
    expect(cards(events)).toHaveLength(1);
  });

  it("展开轮出现展开方向卡时照常显示", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = ExpandChoice("我将从下面几个方向展开分析", [{label: "验证进度", query: "光刻胶 验证 进展"}, {label: "订单变化", query: "光刻胶 订单"}])
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(0);
    expect(cards(events)).toHaveLength(1);
  });

  it("Express 语法错误的块被拒绝，后续块照常产出", async () => {
    const events = await run(`<a2ui>
surface("a1")
root = MoverBoard("涨跌", ["stock:688981"
</a2ui>
<a2ui>
surface("a2")
root = FollowUp(["中芯国际能否守住 MA20"])
</a2ui>`);
    expect(events.filter((event) => event.event === "reject")).toHaveLength(1);
    expect(cards(events).map((item) => item.card.component)).toEqual(["FollowUp"]);
  });

  it("raw 与输入全文一致", async () => {
    const input = `以下按收盘数据。
<a2ui>
surface("a1")
root = FollowUp(["中芯国际能否守住 MA20"])
</a2ui>`;
    const stream = new AnswerStream(processor(), source());
    for (const ch of input) {
      for await (const _event of stream.feed(ch)) {
        // 只关心 raw 累积
      }
    }
    for await (const _event of stream.close()) {
      // 只关心 raw 累积
    }
    expect(stream.raw).toBe(input);
  });
});
