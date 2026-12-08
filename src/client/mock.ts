import type { ClientApi } from "./api.js";
import { candleOf, fixtureCapture, fixtureDetail, fixtureGraph, fixtureStock } from "./fixture.js";
import { capturedMap, litOf, mergeCapture } from "../shared/context.js";
import { renderContext } from "../server/render.js";
import { asNodeId, type ContextSelection, type NodeKind } from "../shared/model.js";
import type { WebSource, WireProps } from "../shared/answer-catalog.js";

function sse_event(event: string, data: string): string {
  return `event: ${event}\ndata: ${data}\n\n`;
}

function sse_text(text: string): string {
  return `data: ${text}\n\n`;
}

function sse_card(surface_id: string, component: string, props: object): string {
  return sse_event("a2ui", JSON.stringify({
    version: "1.0",
    createSurface: {
      surfaceId: surface_id,
      components: [{ id: "root", component, ...props }],
    },
  }));
}

/**
 * 构造演示模式使用的客户端接口
 *
 * 数据来自 fixture，问答返回包含文本、卡片、拒绝原因、联网资料与原始输出的 SSE 事件流。
 *
 * :return: 与 liveApi 形状一致的客户端接口。
 */
export function mockApi(): ClientApi {
  return {
    graph: async () => fixtureGraph,
    capture: async (_generation, holding) => fixtureCapture(holding),
    stock: async (code) => fixtureDetail(code),
    indexCandle: async (code) => candleOf(code),
    searchStock: async (query) => fixtureStock.filter((item) => item.code.includes(query) || item.name.includes(query)),
    status: async () => ({
      running: false,
      latestGeneration: 1,
      generatedAt: fixtureGraph.generatedAt,
      stale: false,
      error: null,
    }),
    refresh: async () => undefined,
    chat: async (body) => {
      const capture = fixtureCapture(body.selection.watch.join("\n"));
      const merged = mergeCapture(fixtureGraph, { ...capture, quote: [] });
      const selection: ContextSelection = {
        watch: body.selection.watch,
        kind: body.selection.kind as NodeKind[],
        include: body.selection.include.map(asNodeId),
        exclude: body.selection.exclude.map(asNodeId),
        all: body.selection.all,
        section: body.selection.section ?? [],
      };
      const lit = litOf(merged.node, capturedMap({ ...capture, quote: [] }), selection);
      const count: Record<string, number> = {};
      for (const item of merged.node) {
        if (lit.has(item.id)) {
          count[item.body.kind] = (count[item.body.kind] ?? 0) + 1;
        }
      }

      // 卡片数据直接使用 fixture 中的名称与数字，不经过服务端 hydrate。
      const semi_rows = candleOf("688981.SH").slice(-20);
      const catl_rows = candleOf("300750.SZ").slice(-20);
      const semi_last = semi_rows.at(-1)!;
      const catl_last = catl_rows.at(-1)!;
      const semi_first = semi_rows[0]!;
      const catl_first = catl_rows[0]!;
      const semi_change = semi_last.changePct === null || semi_last.changePct === -100
        ? null
        : Number((semi_last.close - semi_last.close / (1 + semi_last.changePct / 100)).toFixed(2));

      const mover_board: WireProps["MoverBoard"] = {
        title: "自选与相关股涨跌",
        asOf: "2026-12-04 15:00 北京时间",
        strong: [
          { id: "stock:600000.SH", name: "浦发银行", code: "600000.SH", price: 10, changePct: 9.95, limit: "up" },
          { id: "stock:688012.SH", name: "中微公司", code: "688012.SH", price: 186.4, changePct: 6.8, limit: null },
        ],
        notable: [
          { id: "sector:A股半导体", name: "半导体", code: "", price: 4862.18, changePct: 2.36, limit: null },
        ],
        calm: [
          { id: "stock:688981.SH", name: "中芯国际", code: "688981.SH", price: semi_last.close, changePct: semi_last.changePct ?? 0, limit: null },
          { id: "stock:300750.SZ", name: "宁德时代", code: "300750.SZ", price: catl_last.close, changePct: catl_last.changePct ?? 0, limit: null },
          { id: "index:000001.SH", name: "上证指数", code: "000001.SH", price: 3920.18, changePct: 0.62, limit: null },
          { id: "index:399001.SZ", name: "深证成指", code: "399001.SZ", price: 13108.42, changePct: 0.88, limit: null },
        ],
        calmBound: 2,
        missing: [{ id: "stock:002371.SZ", name: "北方华创" }],
      };
      const stat_group: WireProps["StatGroup"] = {
        asOf: "2026-12-04 15:00 北京时间",
        items: [
          { key: "breadthUp", label: "上涨", value: "3048 家", tone: "positive" },
          { key: "breadthFlat", label: "平盘", value: "184 家", tone: "default" },
          { key: "breadthDown", label: "下跌", value: "1986 家", tone: "negative" },
          { key: "turnover", label: "两市成交额", value: "12500.00 亿元", tone: "default" },
          { key: "limitUp", label: "涨停", value: "68 家", tone: "default" },
          { key: "limitDown", label: "跌停", value: "4 家", tone: "default" },
          { key: "mainNet", label: "主力净流入", value: "186.0 亿元", tone: "positive" },
        ],
      };
      const stock_ticker: WireProps["StockTicker"] = {
        nodeId: "stock:688981.SH",
        symbol: "688981.SH",
        name: "中芯国际",
        price: semi_last.close,
        change: semi_change,
        changePct: semi_last.changePct,
        priceUnit: "元",
        asOf: `${semi_last.time}T15:00:00+08:00`,
        series: semi_rows.map((row) => row.close),
        stats: [
          { label: "PE(TTM)", value: "62.40 倍" },
          { label: "换手率", value: "2.10%" },
          { label: "MA20", value: `${(semi_last.close * 0.96).toFixed(2)} 元` },
          { label: "RSI", value: "61.20" },
        ],
        note: "放量突破 MA20，关注 [[stock:688981.SH]] 后续量能。",
      };
      const data_table: WireProps["DataTable"] = {
        title: "半导体与电力设备对比",
        columns: [
          { key: "name", label: "名称", format: "text" },
          { key: "change", label: "涨跌幅", format: "pct" },
          { key: "amount", label: "成交额（亿元）", format: "num" },
        ],
        rows: [
          { name: "中芯国际 [[stock:688981.SH]]", change: semi_last.changePct ?? 0, amount: 186 },
          { name: "宁德时代 [[stock:300750.SZ]]", change: catl_last.changePct ?? 0, amount: 152 },
          { name: "半导体 [[sector:A股半导体]]", change: 2.36, amount: 1860 },
          { name: "电力设备 [[sector:A股电力设备]]", change: 1.08, amount: 1520 },
          { name: "上证指数 [[index:000001.SH]]", change: 0.62, amount: 0 },
          { name: "深证成指 [[index:399001.SZ]]", change: 0.88, amount: 0 },
          { name: "创业板指 [[index:399006.SZ]]", change: 1.12, amount: 0 },
        ],
      };
      const line_chart: WireProps["LineChart"] = {
        title: "近 20 日走势",
        subtitle: "20 个交易日",
        height: 220,
        format: "percent",
        unit: "%",
        curve: true,
        data: [
          ...semi_rows.map((row) => ({
            x: row.time,
            y: Math.round((row.close / semi_first.close - 1) * 10000) / 100,
            series: "中芯国际",
          })),
          ...catl_rows.map((row) => ({
            x: row.time,
            y: Math.round((row.close / catl_first.close - 1) * 10000) / 100,
            series: "宁德时代",
          })),
        ],
      };
      const insight_major: WireProps["InsightCard"] = {
        level: "major",
        title: "电子与电力设备领涨",
        text: "成交额放大，半导体涨 2.36%，设备订单上修 [[sector:A股半导体]]。",
      };
      const insight_minor: WireProps["InsightCard"] = {
        level: "minor",
        title: "北向成交额与前一日持平",
      };
      const follow_up: WireProps["FollowUp"] = {
        items: ["中芯国际能否守住 MA20", "宁德时代跌破布林下轨后怎么看"],
      };
      const web_sources: WebSource[] = [
        { id: "web:1", title: "半导体设备订单上修，资本开支回暖", source: "模拟来源", url: "https://example.test/web-1", publishedAt: "2026-12-05", summary: "设备交付周期缩短，资本开支上修。" },
        { id: "web:2", title: "储能招标量超预期", source: "模拟来源", url: "https://example.test/web-2", publishedAt: "2026-12-05", summary: "电网侧储能项目开工计划公布。" },
      ];

      const intro = body.expand
        ? "联网资料显示设备订单上修 [[web:1]]，储能招标放量 [[web:2]]。以下按 12 月 4 日收盘数据。"
        : "以下按 12 月 4 日收盘数据。";
      const expand_choice: WireProps["ExpandChoice"] = {
        intro: "我将从下面几个方向展开分析，请选择一个",
        options: [
          { label: "设备订单变化", query: "半导体设备 订单 2026" },
          { label: "储能招标进度", query: "储能 招标 2026" },
        ],
      };
      const raw_text = intro;

      const events: string[] = [];
      events.push(sse_event("context", JSON.stringify({ nodeId: [...lit.keys()], count, char: 120, charByKind: count })));
      if (body.expand) {
        events.push(sse_event("web", JSON.stringify(web_sources)));
      }
      // 按约 12 个字符分段发送文本，让演示页面呈现真实增量过程。
      const push_text = (text: string): void => {
        const characters = Array.from(text);
        for (let offset = 0; offset < characters.length; offset += 12) {
          events.push(sse_text(characters.slice(offset, offset + 12).join("")));
        }
      };
      push_text(intro);
      // 结论先于部分论据到达，用来检查前端按区域排版
      events.push(sse_card("a1", "InsightCard", insight_minor));
      events.push(sse_card("a2", "MoverBoard", mover_board));
      events.push(sse_card("a3", "StatGroup", stat_group));
      events.push(sse_card("a4", "StockTicker", stock_ticker));
      events.push(sse_card("a5", "DataTable", data_table));
      events.push(sse_card("a6", "LineChart", line_chart));
      events.push(sse_card("a7", "InsightCard", insight_major));
      events.push(sse_event("reject", JSON.stringify({ surfaceId: "a8", reason: "编号不在本轮上下文: stock:999999" })));
      if (!body.expand) {
        events.push(sse_card("a9", "ExpandChoice", expand_choice));
      }
      events.push(sse_card("a10", "FollowUp", follow_up));
      events.push(sse_event("raw", raw_text));
      events.push(sse_event("done", ""));

      const encoder = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          for (const event of events) {
            controller.enqueue(encoder.encode(event));
            await new Promise<void>((resolve) => setTimeout(resolve, 80));
          }
          controller.close();
        },
      });
      return new Response(stream, { status: 200 });
    },
    /**
     * 用 fixture 数据走真实 renderContext 计算演示用上下文文档
     *
     * :param _generation: 快照版本号，演示模式固定使用 fixtureGraph。
     * :param selection: 上下文选择，形状与 ChatBody 的 selection 相同。
     * :return: {markdown, digest}，与服务端接口形状一致。
     */
    context: async (_generation, selection) => {
      const capture = fixtureCapture(selection.watch.join("\n"));
      const merged = mergeCapture(fixtureGraph, { ...capture, quote: [] });
      const lit = litOf(merged.node, capturedMap({ ...capture, quote: [] }), {
        watch: selection.watch,
        kind: selection.kind as NodeKind[],
        include: selection.include.map(asNodeId),
        exclude: selection.exclude.map(asNodeId),
        all: selection.all,
        section: selection.section ?? [],
      });
      // 与服务端 contextOf 相同：为点亮的股票取最近两天日 K
      const candle = merged.node.flatMap((item) => {
        if (!lit.has(item.id) || item.body.kind !== "stock") {
          return [];
        }
        return candleOf(item.body.code).slice(-2);
      });
      return renderContext(merged, lit, candle, undefined, selection.section ?? []);
    },
  };
}
