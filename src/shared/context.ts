import {
  DEGRADE_STEP,
  LIMIT_FULL,
  type Capture,
  type ContextSelection,
  type ContextSize,
  type GraphEdge,
  type GraphNode,
  type KnowledgeGraph,
  type LitReason,
  type NodeId,
  type NodeKind,
  type RenderedContext,
  type RenderLimit,
  type StockCode,
} from "./model.js";

/**
 * 把自选捕获的节点和边并入全量线索墙
 *
 * 节点按编号去重，边按 source、kind、target 去重。不修改入参。
 *
 * :param graph: 全量线索墙。
 * :param capture: 自选捕获结果。
 * :return: 合并后的新线索墙，generation 与 maxContextChar 沿用全量线索墙。
 */
export function mergeCapture(graph: KnowledgeGraph, capture: Capture): KnowledgeGraph {
  const node = new Map<NodeId, GraphNode>();
  for (const item of graph.node) {
    node.set(item.id, item);
  }
  for (const item of capture.node) {
    if (!node.has(item.id)) {
      node.set(item.id, item);
    }
  }
  const edge = new Map<string, GraphEdge>();
  for (const item of [...graph.edge, ...capture.edge]) {
    const key = `${item.source}|${item.kind}|${item.target}`;
    if (!edge.has(key)) {
      edge.set(key, item);
    }
  }
  return {
    generation: graph.generation,
    generatedAt: graph.generatedAt,
    systemContext: graph.systemContext,
    node: [...node.values()],
    edge: [...edge.values()],
    maxContextChar: graph.maxContextChar,
  };
}

/**
 * 把捕获列表转成节点到股票代码的映射
 *
 * :param capture: 自选捕获结果。
 * :return: 键为节点编号，值为捕获它的股票代码。
 */
export function capturedMap(capture: Capture): Map<NodeId, StockCode[]> {
  const map = new Map<NodeId, StockCode[]>();
  for (const entry of capture.captured) {
    map.set(entry.id, entry.stock);
  }
  return map;
}

export const WATCH_CAPTURE_HOP = 3;

/**
 * 计算若干根节点在指定跳数内捕获的节点
 *
 * 普通边按无向边处理并计一跳，attach 只允许从宿主到附属节点且计零跳。
 * 根节点自身也进入结果。返回值为每个捕获节点对应的根节点集合，
 * 多只股票的捕获来源因此可以保留在同一份结果里。
 *
 * :param node: 合并后的全部节点。
 * :param edge: 合并后的全部边。
 * :param root: 作为遍历起点的节点编号数组。
 * :param max_hop: 允许遍历的最大边数，必须为非负整数。
 * :return: 键为捕获节点编号，值为捕获它的根节点编号集合。
 */
export function capture_within_hop(
  node: GraphNode[],
  edge: GraphEdge[],
  root: NodeId[],
  max_hop: number,
): Map<NodeId, Set<NodeId>> {
  const present = new Set(node.map((item) => item.id));
  const adjacency = new Map<NodeId, { id: NodeId; cost: 0 | 1 }[]>();
  const connect = (source: NodeId, target: NodeId, cost: 0 | 1) => {
    const list = adjacency.get(source) ?? [];
    list.push({ id: target, cost });
    adjacency.set(source, list);
  };
  for (const item of edge) {
    if (!present.has(item.source) || !present.has(item.target)) {
      continue;
    }
    if (item.kind === "attach") {
      connect(item.source, item.target, 0);
      continue;
    }
    connect(item.source, item.target, 1);
    connect(item.target, item.source, 1);
  }

  const result = new Map<NodeId, Set<NodeId>>();
  for (const root_id of new Set(root)) {
    if (!present.has(root_id)) {
      continue;
    }
    const distance = new Map<NodeId, number>([[root_id, 0]]);
    const queue = [root_id];
    let index = 0;
    while (index < queue.length) {
      const current = queue[index]!;
      index += 1;
      const current_distance = distance.get(current)!;
      const source = result.get(current) ?? new Set<NodeId>();
      source.add(root_id);
      result.set(current, source);
      for (const neighbor of adjacency.get(current) ?? []) {
        const next_distance = current_distance + neighbor.cost;
        if (next_distance > max_hop || next_distance >= (distance.get(neighbor.id) ?? Number.POSITIVE_INFINITY)) {
          continue;
        }
        distance.set(neighbor.id, next_distance);
        if (neighbor.cost === 0) {
          queue.splice(index, 0, neighbor.id);
        } else {
          queue.push(neighbor.id);
        }
      }
    }
  }
  return result;
}

/**
 * 计算某一节点类型全亮或熄灭后的上下文选择
 *
 * 全亮使用分类点亮并清除该类的手动排除。熄灭把该类当前全部节点写入手动排除，
 * 因而可以覆盖自选捕获、分类点亮、手动加入和全部点亮。重复调用得到相同选择。
 *
 * :param node: 当前线索墙的全部节点。
 * :param selection: 调用前的上下文选择。
 * :param kind: 要批量调整的节点类型。
 * :param on: true 表示全亮，false 表示熄灭。
 * :return: 新的上下文选择，不修改入参。
 */
export function selection_with_kind(
  node: GraphNode[],
  selection: ContextSelection,
  kind: NodeKind,
  on: boolean,
): ContextSelection {
  const kind_node = new Set(node.filter((item) => item.body.kind === kind).map((item) => item.id));
  const include = selection.include.filter((id) => !kind_node.has(id));
  const exclude = selection.exclude.filter((id) => !kind_node.has(id));
  const kind_selection = selection.kind.filter((item) => item !== kind);
  if (on) {
    return { ...selection, kind: [...kind_selection, kind], include, exclude };
  }
  return { ...selection, kind: kind_selection, include, exclude: [...new Set([...exclude, ...kind_node])] };
}

/**
 * 计算亮起节点及原因
 *
 * 自选捕获、分类点亮、手动加入、全部点亮取并集。手动排除中的节点始终熄灭。
 * 不存在于线索墙的编号被忽略。
 *
 * :param node: 合并后的全部节点。
 * :param captured: 节点到捕获它的股票代码。
 * :param selection: 用户的上下文选择。
 * :return: 只包含亮起节点，值为亮起原因列表。
 */
export function litOf(
  node: GraphNode[],
  captured: Map<NodeId, StockCode[]>,
  selection: ContextSelection,
): Map<NodeId, LitReason[]> {
  const present = new Set(node.map((item) => item.id));
  const include = new Set(selection.include.filter((id) => present.has(id)));
  const exclude = new Set(selection.exclude.filter((id) => present.has(id)));
  const kind = new Set(selection.kind);
  const result = new Map<NodeId, LitReason[]>();
  for (const item of node) {
    if (exclude.has(item.id)) {
      continue;
    }
    const reason: LitReason[] = [];
    if (selection.all) {
      reason.push({ kind: "all" });
    }
    for (const stock of captured.get(item.id) ?? []) {
      reason.push({ kind: "capture", stock });
    }
    if (kind.has(item.body.kind)) {
      reason.push({ kind: "kind" });
    }
    if (include.has(item.id)) {
      reason.push({ kind: "include" });
    }
    if (reason.length > 0) {
      result.set(item.id, reason);
    }
  }
  return result;
}

function bodyText(node: GraphNode): string {
  const body = node.body;
  switch (body.kind) {
    case "stock":
      return `${body.name} ${body.code} ${body.quote?.price ?? ""}`;
    case "sw":
      return `${node.label} ${body.code} ${body.metric}`;
    case "sector":
      return `${body.name} ${body.description} ${body.alias.join(" ")} ${body.quote}`;
    case "market":
      return `${body.analysis?.state ?? ""} ${body.analysis?.review ?? ""}`;
    case "unlock":
      return body.text;
    case "index":
      return `${body.name} ${"point" in body ? body.point?.close ?? "" : body.candles.at(-1)?.close ?? ""}`;
    case "event":
      return `${body.limitBrief ?? ""} ${body.limitAttribution ?? ""}`;
    case "valuation":
      return `${body.stock} ${body.valuation?.peTtm ?? ""} ${body.valuation?.pbMrq ?? ""} ${body.valuation?.totalMarketCap ?? ""}`;
    case "rank":
      return "members" in body ? body.members.map((item) => item.name).join(" ") : body.name;
    case "news":
      return `${body.title} ${body.source} ${body.summary} ${body.reason} ${body.evidence}`;
    case "analysis":
      return body.markdown;
  }
}

/**
 * 估算亮起节点的上下文字符数
 *
 * 每个节点累加标签与正文，再加 24 个字符的格式开销。服务端以实际 Markdown 长度为准。
 *
 * :param node: 合并后的全部节点。
 * :param lit: 亮起节点及原因。
 * :return: 总字符数和按节点类型汇总的字符数。
 */
export function contextSize(node: GraphNode[], lit: Map<NodeId, LitReason[]>): ContextSize {
  const charByKind: ContextSize["charByKind"] = {};
  let total = 0;
  for (const item of node) {
    if (!lit.has(item.id)) {
      continue;
    }
    const size = item.label.length + bodyText(item).length + 24;
    charByKind[item.body.kind] = (charByKind[item.body.kind] ?? 0) + size;
    total += size;
  }
  return { char: total, charByKind };
}

/**
 * 按上限表逐档渲染，直到字符数回到预算内
 *
 * 先用完整档，再按 DEGRADE_STEP 的三档。每档重新渲染。全部超限时返回最后一档并标记 over。
 *
 * :param render: 接收一档 RenderLimit 并返回渲染结果。
 * :param budget: 上下文字符上限。
 * :return: 采用的渲染结果、执行批次数、是否仍超限。
 */
export function degrade_of(
  render: (limit: RenderLimit) => RenderedContext,
  budget: number,
): { doc: RenderedContext; batch: number; over: boolean } {
  const steps = [LIMIT_FULL, ...DEGRADE_STEP];
  let last = render(steps[0]!);
  for (let index = 0; index < steps.length; index += 1) {
    const doc = index === 0 ? last : render(steps[index]!);
    last = doc;
    if (doc.digest.char <= budget) {
      return { doc, batch: index, over: false };
    }
  }
  return { doc: last, batch: steps.length - 1, over: true };
}
