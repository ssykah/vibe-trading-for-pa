import { capture_within_hop, WATCH_CAPTURE_HOP } from "../shared/context.js";
import {
  asNodeId,
  type Capture,
  type CaptureEntry,
  type GraphEdge,
  type GraphNode,
  type Holding,
  type KnowledgeGraph,
  type NodeId,
  type SectorBrief,
  type Snapshot,
  type Stock,
  type StockCode,
  type SwCode,
} from "../shared/model.js";

const SPLIT = /[\n,，、\s]+/;

export function parseHolding(input: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of input.split(SPLIT)) {
    const item = part.trim();
    if (item === "" || seen.has(item)) {
      continue;
    }
    seen.add(item);
    result.push(item);
  }
  return result;
}

function findStock(snapshot: Snapshot, token: string): Stock | null {
  const byCode = snapshot.stock.get(token as Stock["code"]);
  if (byCode && (token.length === 6 || token.includes("."))) {
    if (token.length === 6) {
      for (const stock of snapshot.stock.values()) {
        if (stock.code.startsWith(`${token}.`) || stock.code === token) {
          return stock;
        }
      }
    }
    return byCode;
  }
  if (/^\d{6}$/.test(token)) {
    for (const stock of snapshot.stock.values()) {
      if (stock.code === token || stock.code.startsWith(`${token}.`)) {
        return stock;
      }
    }
  }
  const code = snapshot.stockByName.get(token);
  if (!code) {
    return null;
  }
  return snapshot.stock.get(code) ?? null;
}

function snippetOf(text: string, needle: string): { text: string; start: number; end: number } | null {
  const index = text.indexOf(needle);
  if (index < 0) {
    return null;
  }
  const from = Math.max(0, index - 40);
  const to = Math.min(text.length, index + needle.length + 40);
  return {
    text: text.slice(from, to),
    start: index - from,
    end: index - from + needle.length,
  };
}

function mentionRows(brief: SectorBrief): { kind: "news"; id: string; text: string }[] {
  return brief.topNews.map((news) => ({
    kind: "news" as const,
    id: news.id,
    text: `${news.title}\n${news.summary}`,
  }));
}

/**
 * 计算自选股票捕获的节点、边和范围
 *
 * 合并股票、申万行业和文本提及形成的节点与边，再按无向边捕获每只股票三跳内的全部节点。
 *
 * :param snapshot: 当前快照。
 * :param graph: 同一快照的全量线索墙。
 * :param watch: 用户输入的自选文本项。
 * :return: 不含行情的捕获结果。
 */
export function captureOf(snapshot: Snapshot, graph: KnowledgeGraph, watch: string[]): Omit<Capture, "quote"> {
  const tokenList = parseHolding(watch.join("\n"));
  const holding: Holding[] = tokenList.map((token) => {
    const stock = findStock(snapshot, token);
    return { input: token, stock, recognized: stock !== null };
  });
  const node = new Map<NodeId, GraphNode>();
  const edge: GraphEdge[] = [];
  const stock_by_id = new Map<NodeId, StockCode>();
  const graphNode = new Set(graph.node.map((item) => item.id));

  for (const item of holding) {
    if (!item.stock) {
      continue;
    }
    const stock = item.stock;
    const stockId = asNodeId(`stock:${stock.code}`);
    node.set(stockId, {
      id: stockId,
      label: stock.name,
      weight: 12,
      body: { kind: "stock", code: stock.code, name: stock.name, quote: null, factor: null, flow: null },
    });
    stock_by_id.set(stockId, stock.code);

    const eventId = asNodeId(`event:${stock.code}`);
    node.set(eventId, {
      id: eventId,
      label: `${stock.name}事件`,
      weight: 8,
      body: { kind: "event", stock: stock.code, unlock: null, comment: null, limitBrief: null, limitAttribution: null },
    });
    edge.push({
      id: `${stockId}|attach|${eventId}`,
      source: stockId,
      target: eventId,
      kind: "attach",
      note: { kind: "none" },
    });

    const valuationId = asNodeId(`valuation:${stock.code}`);
    node.set(valuationId, {
      id: valuationId,
      label: `${stock.name}估值`,
      weight: 8,
      body: { kind: "valuation", stock: stock.code, valuation: null },
    });
    edge.push({
      id: `${stockId}|attach|${valuationId}`,
      source: stockId,
      target: valuationId,
      kind: "attach",
      note: { kind: "none" },
    });

    const codes = [stock.swLevel1Code, stock.swLevel2Code, stock.swLevel3Code].filter((code): code is SwCode => code !== null);
    for (const code of codes) {
      const swId = asNodeId(`sw:${code}`);
      if (!graphNode.has(swId)) {
        const industry = snapshot.sw.get(code);
        node.set(swId, {
          id: swId,
          label: industry?.name ?? code,
          weight: 9,
          body: { kind: "sw", code, level: industry?.level ?? 1, metric: snapshot.swMetric?.get(code) ?? "" },
        });
      }
      edge.push({
        id: `${stockId}|constituent|${swId}`,
        source: stockId,
        target: swId,
        kind: "constituent",
        note: { kind: "none" },
      });
    }
    if (stock.swLevel3Code && stock.swLevel2Code) {
      edge.push({
        id: `sw:${stock.swLevel3Code}|parent|sw:${stock.swLevel2Code}`,
        source: asNodeId(`sw:${stock.swLevel3Code}`),
        target: asNodeId(`sw:${stock.swLevel2Code}`),
        kind: "parent",
        note: { kind: "none" },
      });
    }
    if (stock.swLevel2Code && stock.swLevel1Code) {
      edge.push({
        id: `sw:${stock.swLevel2Code}|parent|sw:${stock.swLevel1Code}`,
        source: asNodeId(`sw:${stock.swLevel2Code}`),
        target: asNodeId(`sw:${stock.swLevel1Code}`),
        kind: "parent",
        note: { kind: "none" },
      });
    }

    const needle = stock.name;
    if (needle === "") {
      continue;
    }
    for (const brief of snapshot.brief.values()) {
      for (const row of mentionRows(brief)) {
        const snippet = snippetOf(row.text, needle);
        if (!snippet) {
          continue;
        }
        const target = asNodeId(`${row.kind}:${row.id}`);
        if (!graphNode.has(target)) {
          continue;
        }
        edge.push({
          id: `${stockId}|mention|${target}|${snippet.start}`,
          source: stockId,
          target,
          kind: "mention",
          note: { kind: "snippet", text: snippet.text, start: snippet.start, end: snippet.end },
        });
      }
    }
  }

  const captured = capture_within_hop(
    [...graph.node, ...node.values()],
    [...graph.edge, ...edge],
    [...stock_by_id.keys()],
    WATCH_CAPTURE_HOP,
  );
  const capturedList: CaptureEntry[] = [...captured.entries()].map(([id, root]) => ({
    id,
    stock: [...root].map((root_id) => stock_by_id.get(root_id)!),
  }));
  return {
    generation: graph.generation,
    holding,
    node: [...node.values()],
    edge,
    captured: capturedList,
  };
}
