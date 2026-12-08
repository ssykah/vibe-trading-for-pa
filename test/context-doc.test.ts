import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CONTEXT_DEBOUNCE_MS,
  context_block_summary,
  context_carrier_text,
  context_doc_reduce,
  create_debounce,
} from "../src/client/state/context-doc.js";
import { mockApi } from "../src/client/mock.js";
import { fixtureGraph } from "../src/client/fixture.js";
import { asNodeId, DEFAULT_CONTENT, type ContextSelection, type RenderedContext } from "../src/shared/model.js";

const MARKDOWN = "# 上下文\n\n[[sector:A股半导体]]";
const DOC: RenderedContext = {
  markdown: MARKDOWN,
  digest: {
    nodeId: [asNodeId("sector:A股半导体")],
    count: { sector: 1 },
    char: MARKDOWN.length,
    charByKind: { sector: MARKDOWN.length },
    degraded: { batch: 0, over: false },
  },
};
const DOC_NEXT: RenderedContext = {
  markdown: "# 上下文 v2",
  digest: { nodeId: [], count: {}, char: "# 上下文 v2".length, charByKind: {}, degraded: { batch: 0, over: false } },
};

describe("context_doc_reduce", () => {
  it("空闲收到请求进入加载，尚无文档", () => {
    expect(context_doc_reduce({ phase: "idle" }, { type: "request" })).toEqual({ phase: "loading", doc: null });
  });

  it("加载成功后进入就绪", () => {
    const state = context_doc_reduce({ phase: "loading", doc: null }, { type: "success", doc: DOC });
    expect(state).toEqual({ phase: "ready", doc: DOC });
  });

  it("就绪后再次请求保留旧文档", () => {
    const state = context_doc_reduce({ phase: "ready", doc: DOC }, { type: "request" });
    expect(state).toEqual({ phase: "loading", doc: DOC });
  });

  it("失败记录错误消息并保留旧文档", () => {
    const state = context_doc_reduce({ phase: "ready", doc: DOC }, { type: "failure", message: "快照版本不存在" });
    expect(state).toEqual({ phase: "error", doc: DOC, message: "快照版本不存在" });
  });

  it("失败后成功切换到新文档", () => {
    const state = context_doc_reduce(
      { phase: "error", doc: DOC, message: "网络中断" },
      { type: "success", doc: DOC_NEXT },
    );
    expect(state).toEqual({ phase: "ready", doc: DOC_NEXT });
  });

  it("重置回到空闲并丢弃文档", () => {
    expect(context_doc_reduce({ phase: "ready", doc: DOC }, { type: "reset" })).toEqual({ phase: "idle" });
    expect(context_doc_reduce({ phase: "error", doc: DOC, message: "x" }, { type: "reset" })).toEqual({ phase: "idle" });
  });
});

describe("context_carrier_text", () => {
  it("有文档时输出 Markdown 原文", () => {
    expect(context_carrier_text({ phase: "ready", doc: DOC })).toBe(MARKDOWN);
    expect(context_carrier_text({ phase: "loading", doc: DOC })).toBe(MARKDOWN);
    expect(context_carrier_text({ phase: "error", doc: DOC, message: "x" })).toBe(MARKDOWN);
  });

  it("尚无文档时输出空字符串", () => {
    expect(context_carrier_text({ phase: "idle" })).toBe("");
    expect(context_carrier_text({ phase: "loading", doc: null })).toBe("");
    expect(context_carrier_text({ phase: "error", doc: null, message: "x" })).toBe("");
  });
});

describe("context_block_summary", () => {
  it("就绪时展示真实节点数与字符数", () => {
    expect(context_block_summary({ phase: "ready", doc: DOC })).toBe(`1 个节点 · ${(MARKDOWN.length / 10000).toFixed(1)} 万字`);
  });

  it("加载、失败、空闲如实呈现", () => {
    expect(context_block_summary({ phase: "idle" })).toBe("准备中");
    expect(context_block_summary({ phase: "loading", doc: null })).toBe("计算中");
    expect(context_block_summary({ phase: "loading", doc: DOC })).toBe("1 个节点 · 计算中");
    expect(context_block_summary({ phase: "error", doc: null, message: "x" })).toBe("获取失败");
  });
});

describe("create_debounce", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("间隔内连续调用只执行最后一次", () => {
    const calls: number[] = [];
    const fn = create_debounce((value: number) => {
      calls.push(value);
    }, 300);
    fn(1);
    fn(2);
    vi.advanceTimersByTime(299);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual([2]);
  });

  it("cancel 撤销尚未执行的调用", () => {
    const calls: number[] = [];
    const fn = create_debounce((value: number) => {
      calls.push(value);
    }, 300);
    fn(1);
    fn.cancel();
    vi.advanceTimersByTime(600);
    expect(calls).toEqual([]);
  });

  it("执行后可以再次调度", () => {
    const calls: number[] = [];
    const fn = create_debounce((value: number) => {
      calls.push(value);
    }, 300);
    fn(1);
    vi.advanceTimersByTime(300);
    fn(2);
    vi.advanceTimersByTime(300);
    expect(calls).toEqual([1, 2]);
  });
});

describe("演示模式上下文接口", () => {
  it("用 fixture 走真实 renderContext 计算文档", async () => {
    const api = mockApi();
    const doc = await api.context(1, { watch: ["688981"], kind: [], include: [], exclude: [], all: false });
    expect(doc.markdown).toContain("中芯国际");
    expect(doc.markdown).toContain("[[stock:688981.SH]]");
    expect(doc.digest.char).toBe(doc.markdown.length);
    expect(doc.digest.nodeId).toContain("stock:688981.SH");
  });

  it("空选择返回零节点文档", async () => {
    const api = mockApi();
    const doc = await api.context(1, { watch: [], kind: [], include: [], exclude: [], all: false });
    expect(doc.digest.nodeId).toHaveLength(0);
    expect(doc.markdown).toContain("# 上下文");
    expect(doc.markdown).toContain(fixtureGraph.systemContext);
    expect(doc.markdown).toContain("当前时间 2026-12-06 09:30");
    expect(doc.digest.char).toBe(doc.markdown.length);
  });

  it("默认选择渲染市场七项、排行和自选事件，手动点亮后补充解禁", async () => {
    const api = mockApi();
    const doc = await api.context(1, { watch: ["688981"], kind: DEFAULT_CONTENT, include: [], exclude: [], all: false });
    expect(doc.markdown).toContain("市场状态：成交额 12500.00 亿元");
    expect(doc.markdown).not.toContain("解禁压力：第 1 周");
    expect(doc.markdown).toContain("本月交易日：");
    expect(doc.digest.count.unlock).toBeUndefined();
    expect(fixtureGraph.node.some((item) => item.id === "calendar:CN")).toBe(false);
    expect(doc.markdown).toContain("半导体排行 涨幅前 中芯国际 4.28%、中微公司 3.76%");
    expect(doc.markdown).toContain("千股千评截至 2026-12-07 评分 78 分 关注 86 分 意愿 72 分 机构参与度 64");
    expect(doc.markdown).toContain("MA20");
    expect(doc.markdown).toContain("[[valuation:688981.SH]]");
    expect(doc.markdown).toContain("PE(TTM) 62.4 倍");
    expect(doc.markdown).toContain("总市值 7680.00 亿元");
    expect(doc.markdown).toContain("总股本 79.50 亿股");
    expect(doc.digest.count.valuation).toBe(1);
    expect(doc.digest.count.index).toBe(7);
    expect(doc.digest.count.rank).toBe(2);
    expect(doc.digest.char).toBe(doc.markdown.length);
    expect(doc.digest.char).toBeLessThan(400000);

    const withUnlock = await api.context(1, {
      watch: ["688981"],
      kind: DEFAULT_CONTENT,
      include: [asNodeId("unlock:CN")],
      exclude: [],
      all: false,
    });
    expect(withUnlock.markdown).toContain("解禁压力：第 1 周解禁市值 8600000000");
    expect(withUnlock.markdown).toContain("本月交易日：2026-12-01");
    expect(withUnlock.markdown).toContain("[[unlock:CN]]");
    expect(withUnlock.markdown).toContain(fixtureGraph.systemContext);

    const capture = await api.capture(1, "688981");
    const stock = capture.node.find((item) => item.id === "stock:688981.SH");
    const event = capture.node.find((item) => item.id === "event:688981.SH");
    const valuation = capture.node.find((item) => item.id === "valuation:688981.SH");
    expect(stock?.body).toMatchObject({ kind: "stock", quote: { missing: false }, factor: { pattern: "放量突破" } });
    expect(event?.body).toMatchObject({ kind: "event", comment: { score: 78 }, limitAttribution: "行业景气度改善，订单预期上修。" });
    expect(valuation?.body).toMatchObject({ kind: "valuation", valuation: { peTtm: 62.4 } });
    expect(capture.edge.some((item) => item.kind === "attach" && item.source === "stock:688981.SH" && item.target === "event:688981.SH")).toBe(true);
    expect(capture.edge.some((item) => item.kind === "attach" && item.source === "stock:688981.SH" && item.target === "valuation:688981.SH")).toBe(true);
  });
});

describe("上下文文档拉取接线", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // node 环境补上浏览器存储接口，store 模块初始化时读取本地选择
    const storage = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("线索墙就绪与选择变化经防抖更新文档，失败如实进入错误态", async () => {
    const store = await import("../src/client/state/store.js");
    const demo_api = mockApi();
    store.api.value = demo_api;
    store.selection.value = { watch: [], kind: [], include: [], exclude: [], all: false, section: [] };
    store.watch_context_doc();
    expect(store.CONTEXT_DOC.value.phase).toBe("idle");

    // 线索墙就绪触发首次拉取
    store.graph.value = fixtureGraph;
    expect(store.CONTEXT_DOC.value.phase).toBe("loading");
    await vi.advanceTimersByTimeAsync(CONTEXT_DEBOUNCE_MS);
    const first = store.CONTEXT_DOC.value;
    expect(first.phase).toBe("ready");
    if (first.phase !== "ready") {
      throw new Error("首次拉取未就绪");
    }
    expect(first.doc.digest.nodeId).toHaveLength(0);
    expect(context_carrier_text(first)).toBe(first.doc.markdown);

    // 选择变化后防抖重算，文本与接口直接计算一致
    store.set_kind_lit("news", true);
    expect(store.CONTEXT_DOC.value.phase).toBe("loading");
    await vi.advanceTimersByTimeAsync(CONTEXT_DEBOUNCE_MS);
    const second = store.CONTEXT_DOC.value;
    expect(second.phase).toBe("ready");
    if (second.phase !== "ready") {
      throw new Error("选择变化后未就绪");
    }
    expect(second.doc.digest.nodeId.length).toBeGreaterThan(0);
    const direct = await demo_api.context(fixtureGraph.generation, store.selection.value);
    expect(second.doc.markdown).toBe(direct.markdown);

    // 接口失败进入错误态并保留旧文档
    store.api.value = {
      ...demo_api,
      context: async () => {
        throw new Error("网络中断");
      },
    };
    store.set_kind_lit("news", false);
    await vi.advanceTimersByTimeAsync(CONTEXT_DEBOUNCE_MS);
    const failed = store.CONTEXT_DOC.value;
    expect(failed.phase).toBe("error");
    if (failed.phase !== "error") {
      throw new Error("失败后未进入错误态");
    }
    expect(failed.message).toBe("网络中断");
    expect(failed.doc?.markdown).toBe(second.doc.markdown);
  });
});

describe("默认选择恢复", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("本地 kind 合并默认类型并保留排除，重置恢复默认点亮", async () => {
    vi.resetModules();
    const storage = new Map<string, string>();
    storage.set("ftpa.selection", JSON.stringify({
      watch: ["688981"],
      kind: ["market", "market", "unknown"],
      include: [],
      exclude: ["index:000001.SH"],
      all: false,
      section: [],
    }));
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    });

    const store = await import("../src/client/state/store.js");
    expect(store.selection.value.kind).toEqual(store.DEFAULT_KIND);
    expect(store.selection.value.exclude).toEqual([asNodeId("index:000001.SH")]);

    store.selection.value = {
      ...store.selection.value,
      kind: [],
      include: [asNodeId("market:CN")],
      exclude: [asNodeId("index:000001.SH")],
      all: true,
    };
    store.reset_selection();
    expect(store.selection.value).toMatchObject({
      watch: ["688981"],
      kind: store.DEFAULT_KIND,
      include: [],
      exclude: [],
      all: false,
    });
    const saved = JSON.parse(storage.get("ftpa.selection") ?? "{}") as ContextSelection;
    expect(saved.kind).toEqual(store.DEFAULT_KIND);
  });
});