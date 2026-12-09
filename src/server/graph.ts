import { asNodeId, type GraphEdge, type GraphNode, type KnowledgeGraph, type NodeId, type SectorName, type Snapshot } from "../shared/model.js";
import { boardQuoteText, systemContextOf } from "./analysis.js";

type GraphPiece = { node: GraphNode[]; edge: GraphEdge[] };
type GraphSource = (snapshot: Snapshot) => GraphPiece;

const cache = new WeakMap<Snapshot, { char: number; graph: KnowledgeGraph; json: string }>();

function nodeId(kind: string, ref: string): NodeId {
  return asNodeId(`${kind}:${ref}`);
}

function boardQuote(snapshot: Snapshot, name: SectorName): string {
  const current = snapshot.boardQuote.get(name);
  if (current !== undefined) {
    return current;
  }
  const board = snapshot.board?.get(name);
  return board ? boardQuoteText(board) : "";
}

function sectorSource(snapshot: Snapshot): GraphPiece {
  const node: GraphNode[] = [];
  for (const brief of snapshot.brief.values()) {
    node.push({
      id: nodeId("sector", brief.sector.name),
      label: brief.sector.name.replace(/^A股/, ""),
      weight: 14,
      body: {
        kind: "sector",
        name: brief.sector.name,
        description: [
          brief.sector.description,
          ...brief.searchIntent.map((item) => `搜索意图 ${item.query}：${item.where}`),
        ].filter((item) => item !== "").join("\n"),
        alias: brief.sector.alias,
        quote: boardQuote(snapshot, brief.sector.name),
      },
    });
  }
  return { node, edge: [] };
}

function swSource(snapshot: Snapshot): GraphPiece {
  const node: GraphNode[] = [];
  const edge: GraphEdge[] = [];
  const seen = new Set<string>();
  for (const [code, sectorList] of snapshot.swToSector) {
    const industry = snapshot.sw.get(code);
    if (!industry || seen.has(code)) {
      continue;
    }
    seen.add(code);
    node.push({
      id: nodeId("sw", code),
      label: industry.name,
      weight: 9,
      body: { kind: "sw", code, level: industry.level, metric: snapshot.swMetric?.get(code) ?? "" },
    });
    for (const sector of sectorList) {
      edge.push({
        id: `${code}|map|${sector}`,
        source: nodeId("sw", code),
        target: nodeId("sector", sector),
        kind: "map",
        note: { kind: "none" },
      });
    }
  }
  return { node, edge };
}

function knowledgeSource(snapshot: Snapshot): GraphPiece {
  const node: GraphNode[] = [];
  const edge: GraphEdge[] = [];
  const seenNews = new Set<string>();
  for (const brief of snapshot.brief.values()) {
    const sectorId = nodeId("sector", brief.sector.name);
    const evidenceByNews = new Map(brief.evidence.map((item) => [item.newsId, item.summary]));
    for (const news of brief.topNews) {
      const id = nodeId("news", news.id);
      if (!seenNews.has(id)) {
        seenNews.add(id);
        node.push({
          id,
          label: news.title.slice(0, 18),
          weight: 5 + news.score / 20,
          body: {
            kind: "news",
            title: news.title,
            source: news.source,
            url: news.url,
            summary: news.summary,
            publishedAt: news.publishedAt,
            score: news.score,
            reason: news.reason,
            evidence: evidenceByNews.get(news.id) ?? "",
          },
        });
      }
      edge.push({
        id: `${sectorId}|belong|${id}`,
        source: sectorId,
        target: id,
        kind: "belong",
        note: { kind: "score", score: news.score, reason: news.reason },
      });
    }
  }
  return { node, edge };
}

function analysisSource(snapshot: Snapshot): GraphPiece {
  const node: GraphNode[] = [];
  const edge: GraphEdge[] = [];
  for (const brief of snapshot.brief.values()) {
    const sectorId = nodeId("sector", brief.sector.name);
    const id = nodeId("analysis", brief.sector.name);
    node.push({
      id,
      label: "影响分析",
      weight: 10,
      body: { kind: "analysis", sector: brief.sector.name, markdown: brief.analysis },
    });
    edge.push({
      id: `${sectorId}|analyze|${id}`,
      source: sectorId,
      target: id,
      kind: "analyze",
      note: { kind: "none" },
    });
    for (const news of brief.topNews) {
      const target = nodeId("news", news.id);
      edge.push({
        id: `${id}|cite|${target}`,
        source: id,
        target,
        kind: "cite",
        note: { kind: "none" },
      });
    }
  }
  return { node, edge };
}

function marketSource(snapshot: Snapshot): GraphPiece {
  if (!snapshot.market) {
    return { node: [], edge: [] };
  }
  const market = snapshot.market;
  const analysis = market.analysis ?? snapshot.analysisData ?? null;
  const node: GraphNode[] = [{
    id: nodeId("market", "CN"),
    label: "市场",
    weight: 16,
    body: {
      kind: "market",
      snapshot: market.snapshot,
      flow: market.flow,
      emotion: market.emotion ?? analysis?.emotion ?? null,
      hotList: market.hotList ?? market.hot,
      analysis,
      unlock: market.unlock ?? analysis?.unlock ?? null,
      calendar: market.calendar ?? analysis?.calendar ?? null,
    },
  }];
  const edge: GraphEdge[] = [];
  const unlock = market.unlock ?? analysis?.unlock ?? null;
  if (unlock) {
    const id = nodeId("unlock", "CN");
    node.push({ id, label: "解禁压力", weight: 7, body: { kind: "unlock", text: unlock } });
    edge.push({ id: `market:CN|attach|${id}`, source: nodeId("market", "CN"), target: id, kind: "attach", note: { kind: "none" } });
  }
  return { node, edge };
}

function indexSource(snapshot: Snapshot): GraphPiece {
  const byCode = new Map<string, GraphNode>();
  for (const point of snapshot.index) {
    byCode.set(point.code, {
      id: nodeId("index", point.code),
      label: point.name,
      weight: 11,
      body: { kind: "index", code: point.code, name: point.name, point },
    });
  }
  for (const [code, candles] of snapshot.indexCandles ?? []) {
    const name = snapshot.index.find((item) => item.code === code)?.name ?? code;
    byCode.set(code, {
      id: nodeId("index", code),
      label: name,
      weight: 11,
      body: { kind: "index", code, name, candles },
    });
  }
  const node = [...byCode.values()];
  const edge = snapshot.market
    ? node.map((item) => ({
      id: `market:CN|attach|${item.id}`,
      source: nodeId("market", "CN"),
      target: item.id,
      kind: "attach" as const,
      note: { kind: "none" as const },
    }))
    : [];
  return { node, edge };
}

function rankSource(snapshot: Snapshot): GraphPiece {
  const node: GraphNode[] = [];
  const edge: GraphEdge[] = [];
  for (const [code] of snapshot.swToSector) {
    const industry = snapshot.sw.get(code);
    if (!industry) {
      continue;
    }
    const id = nodeId("rank", code);
    node.push({
      id,
      label: `${industry.name}排行`,
      weight: 8,
      body: { kind: "rank", swCode: code, members: snapshot.rank?.get(code) ?? [] },
    });
    edge.push({
      id: `sw:${code}|attach|${id}`,
      source: nodeId("sw", code),
      target: id,
      kind: "attach",
      note: { kind: "none" },
    });
  }
  return { node, edge };
}

const GRAPH_SOURCE: GraphSource[] = [
  sectorSource,
  swSource,
  knowledgeSource,
  analysisSource,
  marketSource,
  indexSource,
  rankSource,
];

/**
 * 按快照构建全量线索墙
 *
 * 同一快照且上限相同只构建一次。全量线索墙不含股票节点。
 *
 * :param snapshot: 不可变快照。
 * :param maxContextChar: 问答上下文字符上限，写入线索墙供前端读取。
 * :return: 节点、边与上限。
 */
export function graphOf(snapshot: Snapshot, maxContextChar: number): KnowledgeGraph {
  const cached = cache.get(snapshot);
  if (cached && cached.char === maxContextChar) {
    return cached.graph;
  }
  const node = new Map<NodeId, GraphNode>();
  const edge = new Map<string, GraphEdge>();
  for (const source of GRAPH_SOURCE) {
    const piece = source(snapshot);
    for (const item of piece.node) {
      if (!node.has(item.id)) {
        node.set(item.id, item);
      }
    }
    for (const item of piece.edge) {
      const key = `${item.source}|${item.kind}|${item.target}`;
      if (!edge.has(key)) {
        edge.set(key, { ...item, id: key });
      }
    }
  }
  const graph: KnowledgeGraph = {
    generation: snapshot.generation,
    generatedAt: snapshot.generatedAt,
    systemContext: systemContextOf(snapshot.calendar ?? [], new Date(snapshot.generatedAt)),
    node: [...node.values()],
    edge: [...edge.values()],
    maxContextChar,
  };
  cache.set(snapshot, { char: maxContextChar, graph, json: JSON.stringify(graph) });
  return graph;
}

/**
 * 返回已缓存的线索墙 JSON
 *
 * :param snapshot: 不可变快照。
 * :param maxContextChar: 问答上下文字符上限。
 * :return: 与 graphOf 同一份序列化结果。
 */
export function graphJson(snapshot: Snapshot, maxContextChar: number): string {
  graphOf(snapshot, maxContextChar);
  const cached = cache.get(snapshot);
  if (!cached) {
    throw new Error("线索墙缓存缺失");
  }
  return cached.json;
}
