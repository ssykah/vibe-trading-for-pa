import { captureOf } from "./match.js";
import { mergeCapture } from "../shared/context.js";
import {
  DEFAULT_CONTENT,
  asNodeId,
  type ContentId,
  type ContextSelection,
  type GraphEdge,
  type GraphNode,
  type Holding,
  type KnowledgeGraph,
  type NodeId,
  type NodeKind,
  type SectorName,
  type Snapshot,
  type SwCode,
} from "../shared/model.js";

/** 代理可以声明的全部内容编号，包含节点类型、市场子节点别名和股票段落开关 */
export const CONTENT_IDS = [
  "stock", "sw", "sector", "news", "analysis",
  "market", "unlock", "index", "event", "valuation", "rank",
  "market.unlock", "stock.pattern", "stock.momentum",
] as const satisfies readonly ContentId[];

const NODE_KIND_TEXT: readonly string[] = CONTENT_IDS.filter((item) => !item.includes("."));

const KIND_OF_CONTENT: Partial<Record<ContentId, NodeKind>> = {
  "market.unlock": "unlock",
};

const SECTION_OF_CONTENT: Partial<Record<ContentId, string>> = {
  "stock.pattern": "pattern",
  "stock.momentum": "momentum",
};

/** 代理提交的声明式选择，每个字段都可以省略 */
export interface AgentSelect {
  watch: string[];
  scope?: {
    index?: "default" | "none" | string[];
    sector?: "related" | "all" | "none" | string[];
  };
  content?: ContentId[];
  include?: NodeId[];
  exclude?: NodeId[];
}

/** 补全缺省值之后的实际选择，响应原样回显这一份 */
export interface ResolvedSelect {
  watch: string[];
  scope: {
    index: "default" | "none" | string[];
    sector: "related" | "all" | "none" | string[];
  };
  content: ContentId[];
  include: NodeId[];
  exclude: NodeId[];
}

/**
 * 补全代理选择的缺省值
 *
 * scope.index 缺省 default，scope.sector 缺省 related，
 * content 缺省 DEFAULT_CONTENT，include 与 exclude 缺省空数组。重复调用得到相同结果。
 *
 * :param select: 代理提交的声明式选择，字段可以省略。
 * :return: 每个字段都有值的实际选择。
 */
export function complete_select(select: AgentSelect): ResolvedSelect {
  return {
    watch: [...select.watch],
    scope: {
      index: select.scope?.index ?? "default",
      sector: select.scope?.sector ?? "related",
    },
    content: [...(select.content ?? DEFAULT_CONTENT)],
    include: [...(select.include ?? [])],
    exclude: [...(select.exclude ?? [])],
  };
}

/**
 * 把代理的声明式选择解析成渲染用的上下文选择
 *
 * 先由 scope 确定主体范围，再由 content 限定点亮的节点类型，范围之外与类型之外的节点
 * 逐个写入手动排除。手动加入的节点优先于这两项排除，手动排除的节点优先于所有入口。
 * 节点类型仍然写进 selection.kind，用于点亮范围内没有被自选捕获命中的节点。
 *
 * :param select: 代理提交的声明式选择，或已经补全缺省值的实际选择。
 * :param snapshot: 当前快照，用于识别自选股票与申万归属。
 * :param graph: 同一快照的全量线索墙。
 * :param merged: 合并自选节点与实时节点之后的完整线索墙，缺省时由 graph 与自选捕获合并得到。
 * :return: 可直接交给 litOf 与 renderContext 的上下文选择。
 */
export function resolve_select(
  select: AgentSelect,
  snapshot: Snapshot,
  graph: KnowledgeGraph,
  merged: KnowledgeGraph = mergeCapture(graph, { ...captureOf(snapshot, graph, select.watch), quote: [] }),
): ContextSelection {
  const resolved = complete_select(select);
  const holding = captureOf(snapshot, graph, resolved.watch).holding;
  const scope = scope_of(resolved, snapshot, merged, holding);
  const kind = content_kind_list(resolved.content);
  const kind_set = new Set<NodeKind>(kind);
  const include = [...new Set(resolved.include)];
  const include_set = new Set(include);
  const off = merged.node
    .filter((item) => !scope.has(item.id) || !kind_set.has(item.body.kind))
    .map((item) => item.id)
    .filter((id) => !include_set.has(id));
  return {
    watch: [...resolved.watch],
    kind,
    include,
    exclude: [...new Set([...resolved.exclude, ...off])],
    all: false,
    section: content_section_list(resolved.content),
  };
}

/**
 * 计算主体范围内的节点编号
 *
 * 自选股票与它的事件、估值节点始终在范围内。
 * 市场节点始终在范围内，指数节点由 scope.index 决定。板块节点、板块附属的知识节点、
 * 申万行业节点与行业排行节点由 scope.sector 决定。
 *
 * :param select: 补全缺省值之后的实际选择。
 * :param snapshot: 当前快照，用于读取申万代码到板块名的映射。
 * :param merged: 合并自选节点与实时节点之后的完整线索墙。
 * :param holding: 自选识别结果。
 * :return: 范围内的节点编号集合。
 */
function scope_of(
  select: ResolvedSelect,
  snapshot: Snapshot,
  merged: KnowledgeGraph,
  holding: Holding[],
): Set<NodeId> {
  const scope = new Set<NodeId>();
  const node_by_id = new Map<NodeId, GraphNode>(merged.node.map((item) => [item.id, item]));
  const outgoing = new Map<NodeId, GraphEdge[]>();
  const incoming = new Map<NodeId, GraphEdge[]>();
  for (const edge of merged.edge) {
    const out = outgoing.get(edge.source) ?? [];
    out.push(edge);
    outgoing.set(edge.source, out);
    const inc = incoming.get(edge.target) ?? [];
    inc.push(edge);
    incoming.set(edge.target, inc);
  }

  // 自选股票本身与它的事件节点始终在范围内，同时记下申万归属用于板块范围。
  const watch_id = new Set<NodeId>();
  const sw_code = new Set<SwCode>();
  const related_sector = new Set<SectorName>();
  for (const item of holding) {
    const stock = item.stock;
    if (!stock) {
      continue;
    }
    const id = asNodeId(`stock:${stock.code}`);
    watch_id.add(id);
    scope.add(id);
    scope.add(asNodeId(`event:${stock.code}`));
    scope.add(asNodeId(`valuation:${stock.code}`));
    for (const code of [stock.swLevel1Code, stock.swLevel2Code, stock.swLevel3Code]) {
      if (code === null) {
        continue;
      }
      sw_code.add(code);
      for (const name of snapshot.swToSector.get(code) ?? []) {
        related_sector.add(name);
      }
    }
  }

  // 自选股直接提到的新闻独立进入主体范围。
  for (const id of watch_id) {
    for (const edge of outgoing.get(id) ?? []) {
      if (edge.kind !== "mention" || node_by_id.get(edge.target)?.body.kind !== "news") {
        continue;
      }
      scope.add(edge.target);
    }
  }

  // 市场节点与解禁子节点始终在范围内，指数节点由 scope.index 决定。
  const index_scope = select.scope.index;
  for (const item of merged.node) {
    if (item.body.kind === "market") {
      scope.add(item.id);
      for (const edge of outgoing.get(item.id) ?? []) {
        const target = node_by_id.get(edge.target);
        if (edge.kind === "attach" && target?.body.kind === "unlock") {
          scope.add(edge.target);
        }
      }
      continue;
    }
    if (item.body.kind === "index" && (index_scope === "default" || (Array.isArray(index_scope) && index_scope.includes(item.body.code)))) {
      scope.add(item.id);
    }
  }

  const sector_scope = select.scope.sector;
  const sector_id = new Set<NodeId>();
  if (sector_scope !== "none") {
    for (const item of merged.node) {
      if (item.body.kind !== "sector") {
        continue;
      }
      const name = item.body.name;
      const wanted = sector_scope === "all"
        || (sector_scope === "related" ? related_sector.has(name) : sector_scope.includes(name));
      if (wanted) {
        sector_id.add(item.id);
        scope.add(item.id);
      }
    }

    // 申万行业节点来自映射到范围内板块的行业；related 与 all 同时包含自选股票自身的申万归属。
    const sw_id = new Set<NodeId>();
    if (sector_scope === "related" || sector_scope === "all") {
      for (const code of sw_code) {
        const id = asNodeId(`sw:${code}`);
        if (node_by_id.has(id)) {
          sw_id.add(id);
        }
      }
    }
    for (const id of sector_id) {
      for (const edge of incoming.get(id) ?? []) {
        if (edge.kind === "map" && node_by_id.get(edge.source)?.body.kind === "sw") {
          sw_id.add(edge.source);
        }
      }
    }
    for (const id of sw_id) {
      scope.add(id);
      for (const edge of outgoing.get(id) ?? []) {
        if (edge.kind === "attach") {
          scope.add(edge.target);
        }
      }
    }
  }

  // 板块附属的知识节点沿 belong、analyze 边进入范围。
  for (const id of sector_id) {
    for (const edge of outgoing.get(id) ?? []) {
      if (edge.kind === "belong" || edge.kind === "analyze") {
        scope.add(edge.target);
      }
    }
  }
  return scope;
}

/**
 * 取出内容清单里的节点类型
 *
 * :param content: 内容编号清单。
 * :return: 去重后的节点类型，保持首次出现顺序。
 */
function content_kind_list(content: ContentId[]): NodeKind[] {
  return [...new Set(content.flatMap((item) => {
    const kind = KIND_OF_CONTENT[item];
    if (kind !== undefined) {
      return [kind];
    }
    return NODE_KIND_TEXT.includes(item) ? [item as NodeKind] : [];
  }))];
}

/**
 * 取出内容清单里的段落开关
 *
 * :param content: 内容编号清单。
 * :return: 去重后的段落开关，保持输入顺序。
 */
function content_section_list(content: ContentId[]): string[] {
  return [...new Set(content.flatMap((item) => {
    const flag = SECTION_OF_CONTENT[item];
    return flag === undefined ? [] : [flag];
  }))];
}
