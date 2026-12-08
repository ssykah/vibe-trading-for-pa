import { describe, expect, it } from "vitest";
import { capture_within_hop, capturedMap, contextSize, degrade_of, litOf, mergeCapture, selection_with_kind } from "../src/shared/context.js";
import { asNodeId, asSectorName, asStockCode, type Capture, type GraphEdge, type GraphNode, type KnowledgeGraph } from "../src/shared/model.js";

function news(id: string, label: string): GraphNode {
  return {
    id: asNodeId(id),
    label,
    weight: 4,
    body: { kind: "news", title: label, source: "", url: "", summary: "摘要", publishedAt: "", score: 1, reason: "", evidence: "" },
  };
}

function sector(id: string, name: string): GraphNode {
  return {
    id: asNodeId(id),
    label: name,
    weight: 14,
    body: { kind: "sector", name: asSectorName(name), description: "描述", alias: [], quote: "" },
  };
}

function link(source: string, target: string): GraphEdge {
  return { id: `${source}|${target}`, source: asNodeId(source), target: asNodeId(target), kind: "belong", note: { kind: "none" } };
}

function graph(): KnowledgeGraph {
  return {
    generation: 1,
    generatedAt: "2026-12-02T00:00:00.000Z",
    systemContext: "当前时间 2026-12-02 08:00（北京时间），星期三，交易日。",
    node: [sector("sector:半导体", "半导体"), news("news:1", "新闻")],
    edge: [],
    maxContextChar: 400000,
  };
}

function capture(): Capture {
  const stock: GraphNode = {
    id: asNodeId("stock:688981.SH"),
    label: "中芯国际",
    weight: 12,
    body: { kind: "stock", code: asStockCode("688981.SH"), name: "中芯国际", quote: null, factor: null, flow: null },
  };
  return {
    generation: 1,
    holding: [],
    node: [stock],
    edge: [{ id: "e", source: stock.id, target: asNodeId("sector:半导体"), kind: "constituent", note: { kind: "none" } }],
    captured: [{ id: asNodeId("sector:半导体"), stock: [asStockCode("688981.SH")] }],
    quote: [],
  };
}

describe("mergeCapture", () => {
  it("合并节点且不修改入参", () => {
    const base = graph();
    const extra = capture();
    const merged = mergeCapture(base, extra);
    expect(merged.node).toHaveLength(3);
    expect(base.node).toHaveLength(2);
    expect(merged.edge).toHaveLength(1);
    expect(merged.systemContext).toBe(base.systemContext);
  });
});

describe("litOf", () => {
  it("排除优先于全部点亮", () => {
    const nodes = graph().node;
    const lit = litOf(nodes, new Map(), {
      watch: [],
      kind: [],
      include: [],
      exclude: [asNodeId("news:1")],
      all: true,
      section: [],
    });
    expect(lit.has(asNodeId("news:1"))).toBe(false);
    expect(lit.get(asNodeId("sector:半导体"))?.[0]?.kind).toBe("all");
  });

  it("同时记录捕获和分类", () => {
    const nodes = graph().node;
    const lit = litOf(nodes, capturedMap(capture()), {
      watch: [],
      kind: ["sector"],
      include: [],
      exclude: [],
      all: false,
      section: [],
    });
    const reason = lit.get(asNodeId("sector:半导体")) ?? [];
    expect(reason.map((item) => item.kind).sort()).toEqual(["capture", "kind"]);
  });

  it("忽略不存在的编号", () => {
    const lit = litOf(graph().node, new Map(), {
      watch: [],
      kind: [],
      include: [asNodeId("missing")],
      exclude: [],
      all: false,
      section: [],
    });
    expect(lit.size).toBe(0);
  });
});

describe("capture_within_hop", () => {
  it("按无向边包含根节点并严格排除四跳节点", () => {
    const node_list = [1, 2, 3, 4, 5].map((index) => news(`news:${index}`, `新闻 ${index}`));
    const edge_list = [
      link("news:2", "news:1"),
      link("news:2", "news:3"),
      link("news:3", "news:4"),
      link("news:4", "news:5"),
    ];
    const captured = capture_within_hop(node_list, edge_list, [asNodeId("news:1")], 3);
    expect([...captured.keys()].sort()).toEqual(["news:1", "news:2", "news:3", "news:4"]);
    expect(captured.has(asNodeId("news:5"))).toBe(false);
  });

  it("保留多个根节点对同一节点的捕获来源", () => {
    const node_list = [1, 2, 3].map((index) => news(`news:${index}`, `新闻 ${index}`));
    const captured = capture_within_hop(
      node_list,
      [link("news:1", "news:2"), link("news:2", "news:3")],
      [asNodeId("news:1"), asNodeId("news:3")],
      3,
    );
    expect([...captured.get(asNodeId("news:2")) ?? []].sort()).toEqual(["news:1", "news:3"]);
  });
});

describe("selection_with_kind", () => {
  it("熄灭覆盖捕获和全部点亮，全亮清除该类排除", () => {
    const current = graph();
    const initial = {
      watch: [],
      kind: ["sector" as const],
      include: [asNodeId("sector:半导体")],
      exclude: [],
      all: true,
      section: [],
    };
    const off = selection_with_kind(current.node, initial, "sector", false);
    const off_lit = litOf(current.node, capturedMap(capture()), off);
    expect(off_lit.has(asNodeId("sector:半导体"))).toBe(false);
    expect(off_lit.has(asNodeId("news:1"))).toBe(true);
    expect(off.include).not.toContain("sector:半导体");

    const on = selection_with_kind(current.node, off, "sector", true);
    const on_lit = litOf(current.node, capturedMap(capture()), on);
    expect(on_lit.has(asNodeId("sector:半导体"))).toBe(true);
    expect(on.exclude).not.toContain("sector:半导体");
    expect(on.kind).toContain("sector");
    expect(on.all).toBe(true);
  });
});

describe("degrade_of", () => {
  it("首档未超限时不退化", () => {
    const result = degrade_of(() => ({
      markdown: "短",
      digest: { nodeId: [], count: {}, char: 1, charByKind: {}, degraded: { batch: 0, over: false } },
    }), 10);
    expect(result.batch).toBe(0);
    expect(result.over).toBe(false);
  });

  it("三档都超限时标记 over", () => {
    const result = degrade_of(() => ({
      markdown: "长",
      digest: { nodeId: [], count: {}, char: 100, charByKind: {}, degraded: { batch: 0, over: false } },
    }), 10);
    expect(result.batch).toBe(3);
    expect(result.over).toBe(true);
  });
});

describe("contextSize", () => {
  it("按类型汇总", () => {
    const nodes = graph().node;
    const lit = litOf(nodes, new Map(), { watch: [], kind: ["news"], include: [], exclude: [], all: false, section: [] });
    const size = contextSize(nodes, lit);
    expect(size.charByKind.news).toBeGreaterThan(0);
    expect(size.charByKind.sector).toBeUndefined();
  });

  it("把解禁正文计入类型", () => {
    const nodes: GraphNode[] = [
      { id: asNodeId("unlock:CN"), label: "解禁压力", weight: 7, body: { kind: "unlock", text: "未来一周解禁" } },
    ];
    const lit = litOf(nodes, new Map(), { watch: [], kind: ["unlock"], include: [], exclude: [], all: false, section: [] });
    const size = contextSize(nodes, lit);
    expect(size.charByKind.unlock).toBeGreaterThan(0);
  });
});
