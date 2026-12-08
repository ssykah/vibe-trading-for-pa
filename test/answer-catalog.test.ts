import { describe, expect, it } from "vitest";
import { A2uiGenerator, Catalog, CatalogConfig } from "@a2ui/agent";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import {
  ANSWER_CATALOG_ID,
  BASIC_CATALOG_ID,
  LineChartWire,
  catalogDocOf,
  layoutOf,
  limitPctOf,
  type AnswerPart,
  type WireCard,
} from "../src/shared/answer-catalog.js";

function generator(): A2uiGenerator {
  return new A2uiGenerator([
    new CatalogConfig(basicCatalog),
    new CatalogConfig(Catalog.fromJson(catalogDocOf())),
  ]);
}

function compile(input: string): { surfaceId: string; component: string; props: Record<string, unknown> }[] {
  const processor = generator().createProcessor({
    "1.0": { supportedCatalogIds: [ANSWER_CATALOG_ID, BASIC_CATALOG_ID] },
  });
  const stream = processor.openStream({ afterRejectedBlock: "continue" });
  const parts = [...stream.feed(input), ...stream.close()];
  const surfaces = new Map<string, Map<string, Record<string, unknown>>>();
  for (const part of parts) {
    if (part.type === "error") {
      throw part.error;
    }
    if (part.type !== "a2ui") {
      continue;
    }
    for (const message of part.a2ui) {
      const record = message as Record<string, unknown>;
      if ("createSurface" in record) {
        const body = record.createSurface as { surfaceId: string; components: Record<string, unknown>[] };
        surfaces.set(body.surfaceId, new Map(body.components.map((item) => [String(item.id), item])));
      } else if ("updateComponents" in record) {
        const body = record.updateComponents as { surfaceId: string; components: Record<string, unknown>[] };
        const target = surfaces.get(body.surfaceId);
        for (const item of body.components) {
          target?.set(String(item.id), item);
        }
      }
    }
  }
  return [...surfaces].map(([surfaceId, components]) => {
    const root = components.get("root")!;
    const { id: _id, component, "@catalogId": _catalog, ...props } = root;
    return { surfaceId, component: String(component), props };
  });
}

describe("回答组件目录", () => {
  it("九个组件都能编译成 createSurface", () => {
    const result = compile(`<a2ui>
surface("a1")
root = MoverBoard("自选涨跌", ["stock:688981", "stock:300750"])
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
root = ExpandChoice("我将从下面几个方向展开分析", [{label: "验证进度", query: "光刻胶 验证 进展"}, {label: "订单变化", query: "光刻胶 订单"}])
</a2ui>
<a2ui>
surface("a9")
root = FollowUp(["中芯国际能否守住 MA20"])
</a2ui>`);
    expect(result.map((item) => item.component)).toEqual([
      "MoverBoard", "StockTicker", "StatGroup", "DataTable", "LineChart",
      "NewsList", "InsightCard", "ExpandChoice", "FollowUp",
    ]);
    expect(result[0]?.props).toEqual({ title: "自选涨跌", ids: ["stock:688981", "stock:300750"] });
    expect(result[1]?.props).toEqual({ nodeId: "stock:688981", note: "关注 MA20" });
    expect(result[6]?.props).toEqual({ level: "major", title: "小盘普跌延续", text: "上涨家数占比仅 8.24% [[market:CN]]" });
  });

  it.each([
    { name: "QuoteCard", call: 'QuoteCard("stock:688981", _)' },
    { name: "StatStrip", call: 'StatStrip(["breadth", "turnover"])' },
    { name: "TrendChart", call: 'TrendChart("近 20 日", ["stock:688981"], 20)' },
  ])("拒绝旧组件名 $name", ({ name, call }) => {
    expect(() => compile(`<a2ui>
surface("a1")
root = ${call}
</a2ui>`)).toThrow(`Component '${name}' is not defined in the catalog`);
  });

  it("LineChart 线路参数使用扁平日期点与可选的字符串高亮", () => {
    const wire = {
      title: "走势对比",
      subtitle: "20 个交易日",
      height: 220,
      format: "percent",
      unit: "%",
      curve: true,
      data: [{ x: "2026-12-04", y: 6.2, series: "宁德时代" }],
    };
    expect(LineChartWire.parse(wire)).toEqual(wire);
    expect(LineChartWire.parse({ ...wire, highlight: "宁德时代" }).highlight).toBe("宁德时代");
    expect(LineChartWire.safeParse({ ...wire, highlight: null }).success).toBe(false);
    expect(LineChartWire.safeParse({ ...wire, data: [{ x: "12-04", y: 6.2, series: "宁德时代" }] }).success).toBe(false);
  });

  it("提示词包含组件说明与 Express 语法", () => {
    const processor = generator().createProcessor({
      "1.0": { supportedCatalogIds: [ANSWER_CATALOG_ID, BASIC_CATALOG_ID] },
    });
    expect(processor.promptSnippet).toContain("MoverBoard");
    expect(processor.promptSnippet).toContain("StockTicker");
    expect(processor.promptSnippet).toContain("StatGroup");
    expect(processor.promptSnippet).toContain("LineChart");
    expect(processor.promptSnippet).toContain("线索墙回答组件");
    expect(processor.promptSnippet).toContain("<a2ui>");
  });
});

function card(component: WireCard["component"], props: unknown): AnswerPart {
  return { type: "card", surfaceId: "a1", card: { component, props } as WireCard };
}

describe("区域排版", () => {
  it("结论先到也排在论据之后", () => {
    const parts: AnswerPart[] = [
      card("InsightCard", { level: "major", title: "结论", text: "依据 [[market:CN]]" }),
      card("MoverBoard", { title: "涨跌", asOf: "", strong: [], notable: [], calm: [], calmBound: 2, missing: [] }),
    ];
    const zones = layoutOf(parts);
    expect(zones.evidence.map((item) => item.type === "card" ? item.card.component : "")).toEqual(["MoverBoard"]);
    expect(zones.conclusion.map((item) => item.type === "card" ? item.card.component : "")).toEqual(["InsightCard"]);
  });

  it("第一个卡片之前的文本进入引言，卡片之后的文本跟随该卡片区域", () => {
    const parts: AnswerPart[] = [
      { type: "text", text: "以下按收盘数据。" },
      card("MoverBoard", { title: "涨跌", asOf: "", strong: [], notable: [], calm: [], calmBound: 2, missing: [] }),
      { type: "text", text: "补充说明。" },
      card("InsightCard", { level: "normal", title: "结论", text: "依据 [[market:CN]]" }),
    ];
    const zones = layoutOf(parts);
    expect(zones.lead).toHaveLength(1);
    expect(zones.evidence).toHaveLength(2);
    expect(zones.conclusion).toHaveLength(1);
  });

  it("结论区按 major、normal、minor 稳定排序", () => {
    const parts: AnswerPart[] = [
      card("InsightCard", { level: "minor", title: "补充" }),
      card("InsightCard", { level: "normal", title: "一般", text: "依据 [[market:CN]]" }),
      card("InsightCard", { level: "major", title: "重要", text: "依据 [[market:CN]]" }),
      card("InsightCard", { level: "normal", title: "一般二", text: "依据 [[market:CN]]" }),
    ];
    const zones = layoutOf(parts);
    expect(zones.conclusion.map((item) => item.type === "card" && item.card.component === "InsightCard" ? item.card.props.title : "")).toEqual([
      "重要", "一般", "一般二", "补充",
    ]);
  });

  it("拒绝部件不进入任何区域", () => {
    const zones = layoutOf([{ type: "reject", reason: "编号不在上下文" }]);
    expect(zones.lead).toHaveLength(0);
    expect(zones.evidence).toHaveLength(0);
    expect(zones.conclusion).toHaveLength(0);
    expect(zones.guide).toHaveLength(0);
  });
});

describe("涨跌停幅度推算", () => {
  it("按板块与 ST 标记返回限制", () => {
    expect(limitPctOf("600000.SH", false)).toBe(10);
    expect(limitPctOf("600000.SH", true)).toBe(5);
    expect(limitPctOf("688981.SH", false)).toBe(20);
    expect(limitPctOf("300750.SZ", false)).toBe(20);
    expect(limitPctOf("301569.SZ", false)).toBe(20);
    expect(limitPctOf("430047.BJ", false)).toBe(30);
    expect(limitPctOf("830799.BJ", false)).toBe(30);
    expect(limitPctOf("871981.BJ", false)).toBe(30);
    expect(limitPctOf("920001.BJ", false)).toBe(30);
  });
});
