import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import type { ChatMessage } from "../src/client/answer/answer-view.js";
import type { AnswerPart, WireCard, WireProps } from "../src/shared/answer-catalog.js";

let browser: Window;
let container: HTMLElement;
let AnswerView: typeof import("../src/client/answer/answer-view.js").AnswerView;

beforeEach(async () => {
  vi.resetModules();
  browser = new Window({ url: "http://127.0.0.1:4173/?mock=1" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", browser.document);
  vi.stubGlobal("navigator", browser.navigator);
  vi.stubGlobal("localStorage", browser.localStorage);
  vi.stubGlobal("Element", browser.Element);
  vi.stubGlobal("HTMLElement", browser.HTMLElement);
  vi.stubGlobal("Node", browser.Node);
  vi.stubGlobal("Event", browser.Event);
  const host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  container = host as unknown as HTMLElement;
  // 全局 DOM 就绪后再导入，store 初始化时会读取 localStorage
  AnswerView = (await import("../src/client/answer/answer-view.js")).AnswerView;
});

afterEach(async () => {
  await act(() => {
    render(null, container);
  });
  await browser.happyDOM.close();
  vi.unstubAllGlobals();
});

interface Calls {
  follow: string[];
  expand: { origin: string; query: string }[];
}

function card(surfaceId: string, value: WireCard): AnswerPart {
  return { type: "card", surfaceId, card: value };
}

function message(parts: AnswerPart[], web: ChatMessage["web"] = []): ChatMessage {
  return { id: 2, role: "assistant", content: "", state: "done", elapsed_ms: 1000, error: "", parts, raw: "", web };
}

async function mount(view: ChatMessage, active = true, calls: Calls = { follow: [], expand: [] }): Promise<HTMLElement> {
  await act(() => {
    render(h(AnswerView, {
      message: view,
      active,
      origin: "光刻胶国产化进展如何",
      on_follow_up: (question: string) => calls.follow.push(question),
      on_expand: (origin: string, option: { label: string; query: string }) => calls.expand.push({ origin, query: option.query }),
    }), container);
  });
  return container;
}

async function click(element: Element | null): Promise<void> {
  await act(() => {
    (element as HTMLElement).click();
  });
}

const mover: WireProps["MoverBoard"] = {
  title: "自选涨跌",
  asOf: "2026-12-04",
  strong: [{ id: "stock:600000", name: "浦发银行", code: "600000", price: 10, changePct: 9.95, limit: "up" }],
  notable: [{ id: "stock:300750", name: "宁德时代", code: "300750", price: 260, changePct: 3.1, limit: null }],
  calm: [
    { id: "stock:000001", name: "平安银行", code: "000001", price: 11, changePct: -1.2, limit: null },
    { id: "stock:688981", name: "中芯国际", code: "688981", price: 129.25, changePct: -0.58, limit: null },
  ],
  calmBound: 2,
  missing: [],
};

describe("卡片化回答渲染", () => {
  it("StockTicker 显示价格、绝对涨跌、方向、Sparkline 与点评引用", async () => {
    const store = await import("../src/client/state/store.js");
    const { fixtureGraph } = await import("../src/client/fixture.js");
    store.graph.value = fixtureGraph;
    const root = await mount(message([card("a1", {
      component: "StockTicker",
      props: {
        nodeId: "stock:688981.SH",
        symbol: "688981.SH",
        name: "中芯国际",
        price: 129.25,
        change: -0.75,
        changePct: -0.58,
        priceUnit: "元",
        asOf: "2026-12-04 15:00",
        series: [120, 121, 129.25],
        stats: [{ label: "PE(TTM)", value: "82.86 倍" }, { label: "RSI", value: "56.42" }],
        note: "关注 [[sector:A股半导体]] 后续量能。",
      },
    })]));
    expect(root.querySelector(".stock-symbol")?.textContent).toBe("688981.SH");
    expect(root.querySelector(".stock-price .price")?.textContent).toBe("129.25 元");
    const change = root.querySelector(".stock-change");
    expect(change?.classList.contains("down")).toBe(true);
    expect(change?.textContent).toContain("↓");
    expect(change?.textContent).toContain("-0.75 元");
    expect(change?.textContent).toContain("-0.58%");
    const sparkline = root.querySelector("svg.sparkline");
    expect(sparkline?.getAttribute("viewBox")).toBe("0 0 320 72");
    expect(sparkline?.classList.contains("down")).toBe(true);
    expect(sparkline?.querySelectorAll("path")).toHaveLength(2);
    expect(sparkline?.querySelector(".sparkline-baseline")).not.toBeNull();
    expect(sparkline?.outerHTML).not.toContain("NaN");
    expect(root.querySelectorAll(".stock-stats .stat-item")).toHaveLength(2);
    expect(root.querySelector(".stock-note .pill")?.getAttribute("data-node")).toBe("sector:A股半导体");
  });

  it("StatGroup 的涨跌平三栏使用不同颜色", async () => {
    const root = await mount(message([card("a1", {
      component: "StatGroup",
      props: {
        asOf: "2026-12-04 15:00",
        items: [
          { key: "breadthUp", label: "上涨", value: "3048 家", tone: "positive" },
          { key: "breadthFlat", label: "平盘", value: "184 家", tone: "default" },
          { key: "breadthDown", label: "下跌", value: "1986 家", tone: "negative" },
          { key: "mainNet", label: "主力净流入", value: "-18.6 亿元", tone: "negative", delta: "流出", trend: "down" },
          { key: "turnover", label: "两市成交额", value: "12500.00 亿元", tone: "default" },
        ],
      },
    })]));
    const breadth = root.querySelectorAll(".stat-breadth .stat-item");
    expect(breadth).toHaveLength(3);
    expect(breadth[0]?.querySelector(".stat-value")?.classList.contains("up")).toBe(true);
    expect(breadth[1]?.querySelector(".stat-value")?.classList.contains("flat")).toBe(true);
    expect(breadth[2]?.querySelector(".stat-value")?.classList.contains("down")).toBe(true);
    const values = root.querySelectorAll(".stat-group .stat-value");
    expect(values[0]?.classList.contains("down")).toBe(true);
    expect(values[1]?.classList.contains("up")).toBe(false);
    expect(values[1]?.classList.contains("down")).toBe(false);
    expect(root.querySelector(".stat-delta.down")?.textContent).toContain("↓");
  });

  it("单条 LineChart 使用价格单位、涨跌色、面积和端点", async () => {
    const root = await mount(message([card("a1", {
      component: "LineChart",
      props: {
        title: "中芯国际近 20 日",
        subtitle: "20 个交易日",
        height: 220,
        format: "number",
        unit: "元",
        curve: true,
        data: [
          { x: "2026-12-03", y: 100, series: "中芯国际" },
          { x: "2026-12-04", y: 106.2, series: "中芯国际" },
        ],
      },
    })]));
    const svg = root.querySelector(".line-chart-svg");
    expect(svg?.classList.contains("single")).toBe(true);
    expect(svg?.classList.contains("up")).toBe(true);
    expect(svg?.getAttribute("style")).toContain("220px");
    expect(svg?.getAttribute("role")).toBe("img");
    expect(svg?.getAttribute("aria-label")).toContain("区间涨跌 +6.20%");
    expect(root.querySelector(".line-read")?.textContent).toContain("中芯国际 106.20 元");
    expect(root.querySelector(".line-area")?.getAttribute("d")).not.toContain("NaN");
    expect(root.querySelector(".line-stroke")?.getAttribute("d")).not.toContain("NaN");
    expect(root.querySelector(".line-end")).not.toBeNull();
    expect(root.querySelectorAll(".line-grid").length).toBeGreaterThan(0);
    expect(root.querySelectorAll(".line-x-tick").length).toBeGreaterThan(0);
  });

  it("多条 LineChart 按日期读数并把 6.2 显示为 6.20%", async () => {
    const root = await mount(message([card("a1", {
      component: "LineChart",
      props: {
        title: "走势对比",
        subtitle: "20 个交易日",
        height: 220,
        format: "percent",
        unit: "%",
        curve: true,
        highlight: "不存在的系列",
        data: [
          { x: "2026-12-03", y: 0, series: "中芯国际" },
          { x: "2026-12-04", y: 6.2, series: "宁德时代" },
          { x: "2026-12-03", y: 0, series: "宁德时代" },
          { x: "2026-12-04", y: 2.1, series: "中芯国际" },
        ],
      },
    })]));
    const values = Array.from(root.querySelectorAll(".line-read-item")).map((item) => item.textContent);
    expect(values).toEqual(["中芯国际 +2.10%", "宁德时代 +6.20%"]);
    expect(root.querySelector(".line-chart-svg")?.classList.contains("multiple")).toBe(true);
    expect(root.querySelector(".line-chart-svg")?.getAttribute("data-has-highlight")).toBe("false");
    expect(root.querySelector(".line-area")).toBeNull();
    expect(root.querySelectorAll(".line-stroke")).toHaveLength(2);
    expect(root.querySelector('.line-stroke[data-index="1"]')).not.toBeNull();
    expect(root.querySelector(".line-chart-svg")?.outerHTML).not.toContain("NaN");
  });

  it.each([
    { name: "空数据", data: [] },
    { name: "单点", data: [{ x: "2026-12-04", y: 100, series: "中芯国际" }] },
    {
      name: "相同数值",
      data: [
        { x: "2026-12-03", y: 100, series: "中芯国际" },
        { x: "2026-12-04", y: 100, series: "中芯国际" },
      ],
    },
  ])("StockTicker 与 LineChart 的$name和零宽指针事件不产生 NaN", async ({ data }) => {
    const root = await mount(message([
      card("a1", {
        component: "StockTicker",
        props: {
          nodeId: "stock:688981.SH",
          symbol: "688981.SH",
          name: "中芯国际",
          price: null,
          change: null,
          changePct: null,
          priceUnit: "元",
          asOf: "",
          series: data.map((item) => item.y),
          stats: [],
        },
      }),
      card("a2", {
        component: "LineChart",
        props: { title: "边界数据", height: 220, format: "number", unit: "元", curve: true, data },
      }),
    ]));
    const svg = root.querySelector(".line-chart-svg");
    if (svg === null) {
      throw new Error("LineChart SVG 没有渲染");
    }
    await act(() => {
      svg.dispatchEvent(new Event("pointermove", { bubbles: true }));
    });
    expect(root.innerHTML).not.toContain("NaN");
  });

  it("常规档放在默认收起的折叠区，摘要写明条数与阈值", async () => {
    const root = await mount(message([card("a1", { component: "MoverBoard", props: mover })]));
    const fold = root.querySelector("details.fold") as HTMLDetailsElement;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")?.textContent).toBe("其余 2 只，涨跌幅在 ±2% 以内");
    expect(root.querySelector(".mover-big")?.textContent).toContain("涨停");
  });

  it("MoverBoard 指数价格不带股票单位，跌停标签使用下跌色", async () => {
    const root = await mount(message([card("a1", {
      component: "MoverBoard",
      props: {
        title: "指数与跌停",
        asOf: "2026-12-04",
        strong: [
          { id: "index:000001.SH", name: "上证指数", code: "000001.SH", price: 3920.18, changePct: 2.1, limit: null },
          { id: "stock:600000", name: "浦发银行", code: "600000", price: 10, changePct: -9.95, limit: "down" },
        ],
        notable: [],
        calm: [],
        calmBound: 2,
        missing: [],
      },
    })]));
    expect(root.querySelector(".mover-price")?.textContent).toBe("3920.18");
    expect(root.querySelector(".tag.down")?.textContent).toBe("跌停");
  });

  it("表格超过 6 行时出现展开按钮，点击后显示全部行", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => ({ name: `股票${index}`, pct: index - 3 }));
    const root = await mount(message([card("a1", {
      component: "DataTable",
      props: { title: "涨跌", columns: [{ key: "name", label: "名称", format: "text" }, { key: "pct", label: "涨跌幅", format: "pct" }], rows },
    })]));
    const region = root.querySelector(".table-wrap") as HTMLElement;
    expect(region.getAttribute("role")).toBe("region");
    expect(region.getAttribute("tabindex")).toBe("0");
    expect(root.querySelectorAll("tbody tr")).toHaveLength(6);
    expect(root.querySelector(".table-more")?.getAttribute("aria-expanded")).toBe("false");
    await click(root.querySelector(".table-more"));
    expect(root.querySelectorAll("tbody tr")).toHaveLength(8);
    expect(root.querySelector(".table-more")?.getAttribute("aria-expanded")).toBe("true");
  });

  it("模型先写结论时，论据区仍在结论区之上，结论按重要程度排序", async () => {
    const root = await mount(message([
      card("a1", { component: "InsightCard", props: { level: "minor", title: "补充信息" } }),
      card("a2", { component: "MoverBoard", props: mover }),
      card("a3", { component: "InsightCard", props: { level: "major", title: "重要结论", text: "依据 [[market:CN]]" } }),
    ]));
    const zones = Array.from(root.querySelectorAll(".answer-zone")).map((item) => item.getAttribute("data-zone"));
    expect(zones).toEqual(["evidence", "conclusion"]);
    const titles = Array.from(root.querySelectorAll(".insight-title")).map((item) => item.textContent);
    expect(titles).toEqual(["重要重要结论", "补充信息"]);
    expect(root.querySelector(".insight.minor .insight-text")).toBeNull();
  });

  it("追问按钮点击后发送问题，展开方向选择后带原问题与搜索词", async () => {
    const calls: Calls = { follow: [], expand: [] };
    const root = await mount(message([
      card("a1", { component: "ExpandChoice", props: { intro: "我将从下面几个方向展开分析", options: [{ label: "验证进度", query: "光刻胶 验证" }, { label: "订单变化", query: "光刻胶 订单" }] } }),
      card("a2", { component: "FollowUp", props: { items: ["中芯国际能否守住 MA20"] } }),
    ]), true, calls);
    await click(root.querySelector(".follow-pill"));
    expect(calls.follow).toEqual(["中芯国际能否守住 MA20"]);
    expect(root.querySelector(".expand-start")).toBeNull();
    await click(root.querySelectorAll("input[type=radio]")[1] ?? null);
    await click(root.querySelector(".expand-start"));
    expect(calls.expand).toEqual([{ origin: "光刻胶国产化进展如何", query: "光刻胶 订单" }]);
  });

  it("非最后一条回答的引导按钮不可用", async () => {
    const root = await mount(message([
      card("a1", { component: "FollowUp", props: { items: ["问题"] } }),
    ]), false);
    expect((root.querySelector(".follow-pill") as HTMLButtonElement).disabled).toBe(true);
  });

  it("节点编号渲染为线索胶囊，新闻标题带 data-node", async () => {
    const store = await import("../src/client/state/store.js");
    const { fixtureGraph } = await import("../src/client/fixture.js");
    store.graph.value = fixtureGraph;
    const root = await mount(message([
      { type: "text", text: "半导体行情 [[sector:A股半导体]] 与未知 [[stock:999999]]" },
      card("a1", {
        component: "NewsList",
        props: {
          title: "相关新闻",
          items: [{ id: "news:1", title: "报价上调", source: "来源", publishedAt: "2026-12-01", score: 86, url: "https://example.test/n", take: "影响有限" }],
        },
      }),
    ]));
    const pill = root.querySelector(".pill[data-node]") as HTMLButtonElement;
    expect(pill.getAttribute("data-node")).toBe("sector:A股半导体");
    expect(pill.textContent).toContain("半导体");
    expect(root.textContent).toContain("[[stock:999999]]");
    const news = root.querySelector(".news-title") as HTMLButtonElement;
    expect(news.getAttribute("data-node")).toBe("news:1");
  });

  it("web 编号渲染为外链胶囊，找不到的编号保留原文", async () => {
    const root = await mount(message([{ type: "text", text: "资料 [[web:1]] 与 [[web:9]]" }], [
      { id: "web:1", title: "光刻胶验证推进", source: "媒体", url: "https://example.test/a", publishedAt: "2026-12-05", summary: "" },
    ]));
    const link = root.querySelector("a.pill.web") as HTMLAnchorElement;
    expect(link.getAttribute("href")).toBe("https://example.test/a");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(root.textContent).toContain("[[web:9]]");
  });
});
