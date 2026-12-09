/** @jsxImportSource hono/jsx */
import { Hono } from "hono";
import type { Context } from "hono";
import { compress } from "hono/compress";
import { serveStatic } from "@hono/node-server/serve-static";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { A2uiGenerator, Catalog, CatalogConfig } from "@a2ui/agent";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import type { AssetLocation } from "./asset.js";
import type { AppConfig } from "./config.js";
import { hotListOf, marketFlowOf, marketSnapshotOf, systemContextOf, tradeDateAnchor } from "./analysis.js";
import { AnswerStream, type AnswerSource } from "./answer.js";
import { graphJson, graphOf } from "./graph.js";
import { LlmClient } from "./llm.js";
import { captureOf } from "./match.js";
import { docPage, homePage, portfolioPage } from "./page.js";
import { answerPrompt } from "./prompt/answer.js";
import { loadIndexCandle, QuoteCache, TypedCache } from "./quote.js";
import { renderContext, renderWebSection } from "./render.js";
import { DoubaoClient } from "./source/doubao.js";
import { FtshareClient } from "./source/ftshare.js";
import { beijingClock, type RefreshRunner } from "./refresher.js";
import { CONTENT_IDS, complete_select, resolve_select, type AgentSelect, type ResolvedSelect } from "./resolve.js";
import type { SnapshotStore } from "./snapshot.js";
import { capturedMap, degrade_of, litOf, mergeCapture } from "../shared/context.js";
import {
  ANSWER_CATALOG_ID,
  BASIC_CATALOG_ID,
  catalogDocOf,
  type TurnMode,
  type WebSource,
} from "../shared/answer-catalog.js";
import {
  asNodeId,
  asStockCode,
  type Candle,
  type Capture,
  type ContextDigest,
  type ContextSelection,
  type GraphNode,
  type LitReason,
  type NodeId,
  type NodeKind,
  type Snapshot,
  type Stock,
  type StockCode,
  type StockComment,
  type StockFactor,
  type StockFlowDay,
  type StockFlowMinute,
  type StockQuote,
  type StockValuation,
  type TradeDate,
  type UnlockBatch,
} from "../shared/model.js";

const nodeKind = z.enum(["stock", "sw", "sector", "news", "analysis", "market", "unlock", "index", "event", "valuation", "rank"]);

const SELECTION_SCHEMA = z.object({
  watch: z.array(z.string()).default([]),
  kind: z.array(nodeKind).default([]),
  include: z.array(z.string()).default([]),
  exclude: z.array(z.string()).default([]),
  all: z.boolean().default(false),
  section: z.array(z.string()).default([]),
});

const SELECT_SCHEMA = z.object({
  watch: z.array(z.string()).default([]),
  scope: z.object({
    index: z.union([z.literal("default"), z.literal("none"), z.array(z.string())]).optional(),
    sector: z.union([z.literal("related"), z.literal("all"), z.literal("none"), z.array(z.string())]).optional(),
  }).optional(),
  content: z.array(z.enum(CONTENT_IDS)).optional(),
  include: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
});

const CONTEXT_SCHEMA = z.object({
  generation: z.number().int().optional(),
  selection: SELECTION_SCHEMA.optional(),
  select: SELECT_SCHEMA.optional(),
});

const chatSchema = z.object({
  generation: z.number().int().optional(),
  selection: SELECTION_SCHEMA.optional(),
  select: SELECT_SCHEMA.optional(),
  question: z.string().min(1),
  history: z.array(z.object({
    role: z.enum(["user", "assistant"]),
    content: z.string(),
  })).default([]),
  expand: z.object({
    origin: z.string().min(1),
    query: z.string().min(1),
  }).optional(),
});

interface RateBucket {
  minute: string;
  count: number;
}

export interface AppDeps {
  config: AppConfig;
  store: SnapshotStore;
  runner: RefreshRunner;
  ftshare: FtshareClient;
  llm: LlmClient;
  doubao: DoubaoClient;
  asset: () => AssetLocation;
  quote?: QuoteCache;
}

const EMPTY_SELECTION: ContextSelection = { watch: [], kind: [], include: [], exclude: [], all: false, section: [] };

/**
 * 把请求体里的 select 字段转成代理选择
 *
 * 节点编号在这里转成带品牌的类型，缺省字段保持缺省，由 complete_select 统一补全。
 *
 * :param raw: 通过 SELECT_SCHEMA 校验的 select 字段。
 * :return: 代理选择。
 */
function agent_select_of(raw: z.infer<typeof SELECT_SCHEMA>): AgentSelect {
  return {
    watch: raw.watch,
    scope: raw.scope,
    content: raw.content,
    include: (raw.include ?? []).map((id) => asNodeId(id)),
    exclude: (raw.exclude ?? []).map((id) => asNodeId(id)),
  };
}

/**
 * 取出请求体里提交的选择
 *
 * selection 与 select 都是声明选择的方式，selection 优先。取原始请求体而不是校验后的结果，
 * 因此返回内容与用户提交的字节一致。
 *
 * :param raw: 请求体原始 JSON。
 * :return: 提交的 selection 或 select；两者都没有时返回 undefined。
 */
function submitted_selection(raw: unknown): unknown {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const record = raw as Record<string, unknown>;
  return record.selection !== undefined ? record.selection : record.select;
}

function selectionOf(raw: z.infer<typeof SELECTION_SCHEMA>): ContextSelection {
  return {
    watch: raw.watch,
    kind: raw.kind as NodeKind[],
    include: raw.include.map((id) => asNodeId(id)),
    exclude: raw.exclude.map((id) => asNodeId(id)),
    all: raw.all,
    section: raw.section,
  };
}

export function createApp(deps: AppDeps): Hono {
  const app = new Hono();
  const asset = deps.asset();
  const quote = deps.quote ?? new QuoteCache(deps.ftshare, deps.config);
  const answer_generator = new A2uiGenerator([
    new CatalogConfig(basicCatalog),
    new CatalogConfig(Catalog.fromJson(catalogDocOf())),
  ]);
  app.use("*", compress());
  app.use("/_assets/:version/*", serveStatic({
    root: asset.root,
    rewriteRequestPath: (path) => path.replace(/^\/_assets\/[^/]+/, ""),
  }));
  const ipRate = new Map<string, RateBucket>();
  let dailyKey = "";
  let dailyCount = 0;
  // 涨停简报按交易日缓存六十秒，同一交易日的全部自选股共用一次上游请求。
  let limit_brief_cache: { day: string; at: number; map: Map<StockCode, string> } | null = null;
  const limit_brief_of = async (day: string): Promise<Map<StockCode, string>> => {
    if (limit_brief_cache !== null && limit_brief_cache.day === day && Date.now() - limit_brief_cache.at < MARKET_CACHE_TTL_MS) {
      return limit_brief_cache.map;
    }
    const rows = await deps.ftshare.getLimitBriefs(day);
    const map = new Map<StockCode, string>();
    for (const row of rows) {
      const code = asStockCode(String(row.security_code ?? ""));
      const text = String(row.brief_text ?? "");
      if (code !== "" && text !== "") {
        map.set(code, text);
      }
    }
    limit_brief_cache = { day, at: Date.now(), map };
    return map;
  };
  const detail_store = new WatchDetailStore(
    deps.ftshare,
    WATCH_DETAIL_TTL_MS,
    limit_brief_of,
    () => deps.store.current()?.calendar ?? null,
  );
  // 个股实时快照按代码缓存六十秒，自选股共用同一份行情。
  const stock_quote_cache = new TypedCache<StockCode, StockQuote>(
    async (codes) => {
      const [rows, candles] = await Promise.all([
        deps.ftshare.getStockSnapshots(codes),
        quote.candle(codes, 1),
      ]);
      const last_candle = new Map<StockCode, Candle>();
      for (const item of candles) {
        last_candle.set(item.symbol, item);
      }
      const result = new Map<StockCode, StockQuote>();
      for (const row of rows) {
        const code = asStockCode(String(row.symbol ?? ""));
        if (code === "") {
          continue;
        }
        result.set(code, stockQuoteOf(row, last_candle.get(code) ?? null));
      }
      return result;
    },
    MARKET_CACHE_TTL_MS,
  );
  // 个股日内分钟资金流按代码缓存六十秒，与实时快照同代次刷新。
  // 当日还没有分钟数据时用最近一个交易日的日度资金流收盘值代替，并标注实际日期。
  const minute_flow_cache = new TypedCache<StockCode, StockFlowMinute | null>(
    async (codes) => {
      const clock = beijingClock(new Date());
      const since = Date.parse(`${clock.dateKey}T00:00:00+08:00`);
      const until = Date.parse(`${clock.dateKey}T23:59:59.999+08:00`);
      const daily = detail_store.peek(codes);
      const entries = await Promise.all(codes.map(async (code) => {
        const rows = has_method(deps.ftshare, "stockMinuteFlow")
          ? await deps.ftshare.stockMinuteFlow(code, since, until, 1)
          : [];
        const latest = rows.at(-1) ?? null;
        if (latest !== null) {
          return [code, stockFlowMinuteOf(latest)] as const;
        }
        return [code, stockFlowCloseOf(daily.get(code)?.flowDaily.at(-1) ?? null)] as const;
      }));
      return new Map(entries);
    },
    MARKET_CACHE_TTL_MS,
  );
  let market_node_cache: { at: number; generation: number; node: GraphNode[] } | null = null;
  let market_node_loading: { generation: number; task: Promise<GraphNode[]> } | null = null;
  let last_selection: unknown = null;
  let capture_generation = 0;
  let capture_error: string | null = null;

  function assets() {
    return deps.asset();
  }

  /**
   * 记录最近一次提交的选择
   *
   * 只记录原始请求体里的 selection 或 select，退化过程不写回这里。
   *
   * :param raw: 请求体原始 JSON。
   * :return: 无返回值。
   */
  function record_selection(raw: unknown): void {
    const submitted = submitted_selection(raw);
    if (submitted !== undefined) {
      last_selection = submitted;
    }
  }

  /**
   * 补齐自选股票的自选详情
   *
   * 已经缓存的代码不重复请求，失败的代码不写入缓存，留给下一次请求重试。
   * 本次确实加载了数据时递增 capture_generation，页面据此重新拉取自选捕获。
   *
   * :param codes: 自选股票代码。
   * :return: 本次请求的数据全部写入缓存后结束。
   * :raises Error: 任一只股票的加载失败时抛出，失败原因同时写入 capture_error。
   */
  async function ensure_watch_detail(codes: StockCode[]): Promise<void> {
    if (detail_store.missing(codes).length === 0) {
      return;
    }
    try {
      await detail_store.load(codes);
    } catch (cause) {
      capture_error = cause instanceof Error ? cause.message : String(cause);
      throw cause;
    }
    capture_error = null;
    capture_generation += 1;
  }

  /**
   * 读取当前快照对应的市场实时节点，六十秒内复用同一代次的结果
   *
   * 节点包含快照、资金流、涨跌停池、北向、热榜和快照内的市场分析。
   * 同一代次的并发调用共享在途请求，代次变化后重新读取。
   *
   * :param snapshot: 当前不可变快照，提供交易日历、市场分析与缓存代次。
   * :return: 一个市场节点；客户端缺少市场方法时返回空数组。
   * :raises Error: 市场接口请求失败时抛出，失败结果不写入缓存。
   */
  async function current_market_node(snapshot: Snapshot): Promise<GraphNode[]> {
    const read_at = Date.now();
    if (market_node_cache?.generation === snapshot.generation && read_at - market_node_cache.at < MARKET_CACHE_TTL_MS) {
      return market_node_cache.node;
    }
    if (market_node_loading?.generation === snapshot.generation) {
      return market_node_loading.task;
    }
    const task = marketNodeOf(deps, snapshot).then((node) => {
      if (market_node_loading?.task === task) {
        market_node_cache = { at: Date.now(), generation: snapshot.generation, node };
      }
      return node;
    }).finally(() => {
      if (market_node_loading?.task === task) {
        market_node_loading = null;
      }
    });
    market_node_loading = { generation: snapshot.generation, task };
    return task;
  }

  /**
   * 渲染一次选择对应的上下文
   *
   * 自选股因子、事件与形态全部载入后才生成上下文。实时市场节点替换同编号的快照节点，
   * 保留快照内的市场分析。合并后的自选捕获同时供 selection 与 select 两条路径使用。
   * 返回值同时携带本轮点亮节点与日 K 读取函数，供回答卡片填充使用。
   *
   * :param snapshot: 当前快照。
   * :param input: selection 为既有的上下文选择，select 为补全缺省值之后的代理选择，两者可以同时省略。
   * :param web: 本轮联网资料，提问轮为空数组。
   * :return: 上下文的 Markdown、统计与卡片填充数据源。
   * :raises Error: 自选详情、市场实时数据或日 K 请求失败时抛出。
   */
  async function contextOf(
    snapshot: Snapshot,
    input: { selection?: ContextSelection; select?: ResolvedSelect; web?: WebSource[] },
  ): Promise<{ markdown: string; digest: ContextDigest; source: AnswerSource }> {
    const web = input.web ?? [];
    const system_context = systemContextOf(snapshot.calendar ?? [], new Date());
    const graph = graphOf(snapshot, deps.config.llm.maxContextChar);
    const watch = input.selection?.watch ?? input.select?.watch ?? [];
    const raw_capture = captureOf(snapshot, graph, watch);
    const codes = raw_capture.holding.flatMap((item) => item.stock ? [item.stock.code] : []);
    await ensure_watch_detail(codes);
    const enriched_capture = enrich_capture(raw_capture, detail_store.peek(codes));
    const stock_codes = enriched_capture.node.flatMap((item) => item.body.kind === "stock" ? [item.body.code] : []);
    const stock_quote = await stock_quote_cache.get(stock_codes);
    const minute_flow = await minute_flow_cache.get(stock_codes);
    const capture = { ...enriched_capture, node: apply_stock_flow(apply_stock_quote(enriched_capture.node, stock_quote), minute_flow) };
    const market_node = await current_market_node(snapshot);
    const market_id = new Set(market_node.map((item) => item.id));
    const graph_with_market = market_node.length === 0 ? graph : {
      ...graph,
      node: [...graph.node.filter((item) => !market_id.has(item.id)), ...market_node],
    };
    const merged = mergeCapture(graph_with_market, { ...capture, quote: [] });
    // 请求体同时带 selection 与 select 时以 selection 为准。
    const selection = input.selection
      ?? (input.select ? resolve_select(input.select, snapshot, graph_with_market, merged) : EMPTY_SELECTION);
    const candle_all = await quote.candle(
      merged.node.flatMap((item) => item.body.kind === "stock" ? [item.body.code] : []),
      deps.config.quote.candleDay,
    );
    let final_lit: Map<NodeId, LitReason[]> = new Map();
    const degraded = degrade_of((limit) => {
      const lit = litOf(
        merged.node,
        capturedMap({ ...capture, quote: [] }),
        { ...selection, kind: selection.kind.filter((kind) => !limit.exclude.includes(kind)) },
      );
      final_lit = lit;
      return renderContext(merged, lit, candle_all, limit, selection.section, system_context);
    }, deps.config.llm.maxContextChar);
    const web_section = renderWebSection(web);
    const markdown = degraded.doc.markdown + web_section;
    const node = new Map<NodeId, GraphNode>();
    for (const item of merged.node) {
      if (final_lit.has(item.id)) {
        node.set(item.id, item);
      }
    }
    const source: AnswerSource = {
      node,
      snapshot,
      candle: async (code_list, day) => {
        const rows = await quote.candle(code_list, day);
        const grouped = new Map<StockCode, Candle[]>();
        for (const row of rows) {
          const list = grouped.get(row.symbol) ?? [];
          list.push(row);
          grouped.set(row.symbol, list);
        }
        return grouped;
      },
      web,
    };
    return {
      markdown,
      digest: { ...degraded.doc.digest, char: markdown.length, degraded: { batch: degraded.batch, over: degraded.over } },
      source,
    };
  }

  /**
   * 渲染一次选择对应的上下文 Markdown
   *
   * :param snapshot: 当前快照。
   * :param selection: 上下文选择。
   * :return: 上下文 Markdown。
   */
  async function markdownOf(snapshot: Snapshot, selection: ContextSelection): Promise<string> {
    const built = await contextOf(snapshot, { selection });
    return built.markdown;
  }

  function unavailable(retryAfter: number) {
    return new Response(`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>数据准备中</title></head>
<body><main><h1>数据准备中</h1><p>服务器正在准备板块数据，请稍后刷新页面。</p></main></body></html>`, {
      status: 503,
      headers: { "Retry-After": String(retryAfter), "Content-Type": "text/html; charset=utf-8" },
    });
  }

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (path !== "/api/status" && !path.startsWith("/_assets")) {
      deps.runner.onRequest();
    }
    await next();
  });

  app.get("/", (c) => {
    const { scriptSrc, styleSrc } = assets();
    return c.html(homePage(scriptSrc, styleSrc));
  });

  app.get("/api/graph", (c) => {
    const current = deps.store.current();
    const generation = Number(c.req.query("generation") ?? "");
    const snapshot = Number.isInteger(generation) && c.req.query("generation")
      ? deps.store.get(generation)
      : current;
    if (!snapshot) {
      return current ? c.json({ error: "快照版本不存在" }, 410) : c.json({ error: "数据准备中" }, 503);
    }
    const tag = `"g${snapshot.generation}"`;
    if (c.req.header("If-None-Match") === tag) {
      return c.body(null, 304);
    }
    const json = graphJson(snapshot, deps.config.llm.maxContextChar);
    return c.body(json, 200, {
      "Content-Type": "application/json; charset=utf-8",
      ETag: tag,
    });
  });

  app.get("/api/capture", async (c) => {
    const snapshot = snapshotOf(deps.store, c.req.query("generation"));
    if (!snapshot) {
      return c.json({ error: "快照版本不存在" }, deps.store.current() ? 410 : 503);
    }
    const holding = c.req.query("holding") ?? "";
    const graph = graphOf(snapshot, deps.config.llm.maxContextChar);
    const capture = captureOf(snapshot, graph, holding === "" ? [] : [holding]);
    const codes = capture.holding.flatMap((item) => item.stock ? [item.stock.code] : []);
    await ensure_watch_detail(codes);
    const enriched_capture = enrich_capture(capture, detail_store.peek(codes));
    const stock_codes = enriched_capture.node.flatMap((item) => item.body.kind === "stock" ? [item.body.code] : []);
    const stock_quote = await stock_quote_cache.get(stock_codes);
    const minute_flow = await minute_flow_cache.get(stock_codes);
    return c.json({
      ...enriched_capture,
      node: apply_stock_flow(apply_stock_quote(enriched_capture.node, stock_quote), minute_flow),
      loading: false,
      quote: [...stock_quote.entries()].flatMap(([code, item]) => item.price === null ? [] : [{
        code,
        close: item.price,
        changePct: item.changePct,
        time: item.asOf,
      }]),
    });
  });

  app.get("/api/stock/:code", async (c) => {
    const snapshot = snapshotOf(deps.store, c.req.query("generation"));
    if (!snapshot) {
      return c.json({ error: "快照版本不存在" }, deps.store.current() ? 410 : 503);
    }
    const code = decodeURIComponent(c.req.param("code"));
    const stock = findByCode(snapshot, code);
    if (!stock) {
      return c.json({ error: "没有这只股票" }, 404);
    }
    const swPath = [stock.swLevel1Code, stock.swLevel2Code, stock.swLevel3Code]
      .flatMap((item) => {
        if (!item) {
          return [];
        }
        const industry = snapshot.sw.get(item);
        return industry ? [industry] : [];
      });
    const candle = await quote.candle([stock.code], deps.config.quote.panelCandleDay);
    return c.json({ stock, swPath, candle });
  });

  app.get("/api/index/:code/candles", async (c) => {
    const snapshot = snapshotOf(deps.store, c.req.query("generation"));
    if (!snapshot) {
      return c.json({ error: "快照版本不存在" }, deps.store.current() ? 410 : 503);
    }
    const code = decodeURIComponent(c.req.param("code"));
    const exists = snapshot.index.some((item) => item.code === code)
      || snapshot.indexCandles?.has(code);
    if (!exists) {
      return c.json({ error: "没有这个指数" }, 404);
    }
    const history = snapshot.indexCandles?.get(code) ?? [];
    const candle = await loadIndexCandle(
      deps.ftshare,
      code,
      history,
      deps.config.quote.panelCandleDay,
    );
    return c.json(candle);
  });

  app.get("/api/stock-search", (c) => {
    const snapshot = deps.store.current();
    if (!snapshot) {
      return c.json({ error: "数据准备中" }, 503);
    }
    const query = (c.req.query("q") ?? "").trim();
    const limit = Math.min(20, Math.max(1, Number(c.req.query("limit") ?? 8) || 8));
    if (query === "") {
      return c.json([]);
    }
    const result: Stock[] = [];
    for (const stock of snapshot.stock.values()) {
      if (stock.code.startsWith(query) || stock.code.startsWith(`${query}.`) || stock.name.includes(query)) {
        result.push(stock);
      }
      if (result.length >= limit) {
        break;
      }
    }
    return c.json(result);
  });

  app.get("/portfolio", async (c) => {
    const snapshot = deps.store.current();
    if (!snapshot) {
      return unavailable(30);
    }
    const holding = c.req.query("holding") ?? "";
    const markdown = await markdownOf(snapshot, { watch: holding === "" ? [] : [holding], kind: [], include: [], exclude: [], all: false, section: [] });
    if (wantsMarkdown(c.req.header("Accept"))) {
      return c.text(markdown, 200, { "Content-Type": "text/markdown; charset=utf-8" });
    }
    return c.html(portfolioPage(markdown, holding));
  });

  app.get("/portfolio.md", async (c) => {
    const snapshot = deps.store.current();
    if (!snapshot) {
      return unavailable(30);
    }
    const holding = c.req.query("holding") ?? "";
    const markdown = await markdownOf(snapshot, { watch: holding === "" ? [] : [holding], kind: [], include: [], exclude: [], all: false, section: [] });
    return c.text(markdown, 200, { "Content-Type": "text/markdown; charset=utf-8" });
  });

  app.get("/doc/:id", async (c) => {
    const generation = Number(c.req.query("generation") ?? "");
    const snapshot = Number.isInteger(generation) ? deps.store.get(generation) : deps.store.current();
    if (!snapshot) {
      return c.text("快照版本不存在", 410);
    }
    const id = asNodeId(decodeURIComponent(c.req.param("id")));
    const markdown = await markdownOf(snapshot, { watch: [], kind: [], include: [id], exclude: [], all: false, section: [] });
    if (wantsMarkdown(c.req.header("Accept")) || id.endsWith(".md")) {
      return c.text(markdown, 200, { "Content-Type": "text/markdown; charset=utf-8" });
    }
    return c.html(docPage(id, markdown));
  });

  app.post("/api/refresh", (c) => c.json(deps.runner.trigger(), 202));
  app.get("/api/status", (c) => c.json({
    ...deps.runner.status(),
    selection: last_selection,
    captureGeneration: capture_generation,
    captureError: capture_error,
  }));

  /**
   * 返回当前选择对应的已渲染上下文 Markdown
   *
   * 复用与 /api/chat 相同的 contextOf 计算，不调用大模型。
   * 超出上限时同样返回完整文档，由调用方依据 digest.char 与上限比较决定后续行为。
   *
   * :param c: Hono 请求上下文，请求体为 {generation?, selection?, select?}，selection 与 /api/chat 相同。
   * :return: 200 时 JSON 为 {generation, generatedAt, maxContextChar, select, markdown, digest}；请求体不合法 400；快照版本不存在 410；数据准备中 503。
   */
  async function context_handler(c: Context): Promise<Response> {
    const raw: unknown = await c.req.json();
    const parsed = CONTEXT_SCHEMA.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "请求体不合法" }, 400);
    }
    const body = parsed.data;
    record_selection(raw);
    const snapshot = body.generation === undefined ? deps.store.current() : deps.store.get(body.generation);
    if (!snapshot) {
      return c.json({ error: "快照版本不存在" }, deps.store.current() ? 410 : 503);
    }
    const select = body.select ? complete_select(agent_select_of(body.select)) : undefined;
    const built = await contextOf(snapshot, {
      selection: body.selection ? selectionOf(body.selection) : undefined,
      select,
    });
    return c.json({
      generation: snapshot.generation,
      generatedAt: snapshot.generatedAt,
      maxContextChar: deps.config.llm.maxContextChar,
      select: select ?? null,
      markdown: built.markdown,
      digest: built.digest,
    });
  }

  app.post("/api/context", context_handler);

  app.post("/api/chat", async (c) => {
    const raw: unknown = await c.req.json();
    const parsed = chatSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json({ error: "请求体不合法" }, 400);
    }
    const body = parsed.data;
    record_selection(raw);
    const limited = takeRate(c.req.header("x-forwarded-for") ?? "", deps.config, ipRate, () => {
      const key = beijingClock(new Date()).dateKey;
      if (key !== dailyKey) {
        dailyKey = key;
        dailyCount = 0;
      }
      dailyCount += 1;
      return dailyCount;
    });
    if (limited) {
      return c.json({ error: "请求过于频繁" }, 429);
    }
    const snapshot = body.generation === undefined ? deps.store.current() : deps.store.get(body.generation);
    if (!snapshot) {
      return c.json({ error: "快照版本不存在" }, 410);
    }
    const select = body.select ? complete_select(agent_select_of(body.select)) : undefined;
    const web = body.expand ? await searchExpand(deps.doubao, body.expand, deps.config.chat) : [];
    const built = await contextOf(snapshot, {
      selection: body.selection ? selectionOf(body.selection) : undefined,
      select,
      web,
    });
    const mode: TurnMode = body.expand ? "expand" : "ask";
    const processor = answer_generator.createProcessor({
      "1.0": { supportedCatalogIds: [ANSWER_CATALOG_ID, BASIC_CATALOG_ID] },
    });
    const stream = await deps.llm.streamAnswer(
      answerPrompt(mode, processor.promptSnippet, web.length),
      built.markdown,
      body.question,
      body.history,
    );
    const answer = new AnswerStream(processor, built.source);
    return streamSSE(c, async (sse) => {
      await sse.writeSSE({ event: "context", data: JSON.stringify(built.digest) });
      if (body.expand) {
        await sse.writeSSE({ event: "web", data: JSON.stringify(web) });
      }
      for await (const chunk of stream) {
        const text = chunk.choices[0]?.delta?.content ?? "";
        if (text === "") {
          continue;
        }
        for await (const event of answer.feed(text)) {
          await sse.writeSSE(event);
        }
      }
      for await (const event of answer.close()) {
        await sse.writeSSE(event);
      }
      await sse.writeSSE({ event: "raw", data: answer.raw });
      await sse.writeSSE({ event: "done", data: "" });
    });
  });

  app.get("/llms.txt", (c) => c.text([
    "# 持仓线索墙",
    "",
    "页面：GET /",
    "全量线索墙：GET /api/graph?generation=<版本>",
    "自选捕获：GET /api/capture?generation=<版本>&holding=<持仓文本>",
    "指数日 K：GET /api/index/:code/candles?generation=<版本>，优先返回实时日 K，请求失败时读取历史日 K。",
    "holding 用换行、逗号、顿号或空格分隔股票代码或股票名称。",
    "自选捕获按无向图三跳计算，包含与每只股票距离不超过三条边的节点。",
    "GET /portfolio.md?holding= 返回仅自选捕获的 Markdown。",
    "",
    "POST /api/context 请求体 {generation?, selection?, select?}，返回当前选择的完整上下文 Markdown 与统计。",
    "POST /api/chat 请求体 {generation?, selection?, select?, question, history?, expand?}，SSE 流式回答。",
    "  expand 为 {origin, query}，表示用户选择了展开方向；服务端并行联网搜索原问题与所选方向。",
    "  SSE 事件依次为 context、展开轮的 web、交错的默认 message 文本与 a2ui 卡片、reject 拒绝原因，最后是 raw 模型原始输出与 done。",
    "  a2ui 事件的数据是一条 createSurface 消息，根组件属性已由服务端填充。",
    "  reject 事件的数据是 {surfaceId, reason}，该卡片不显示，其余内容照常显示。",
    "  history 中助手消息的内容使用上一轮的 raw 原文。",
    "",
    "推荐 agent 使用 select 字段，无需了解节点编号：",
    "  watch: 关注股票代码或名称列表",
    "  scope.sector: related（自选归属行业）/ all / none / 板块名数组",
    "  content: 内容类型清单，省略时使用默认点亮集合",
    "    可选值：market / unlock / index / sw / sector / stock / event / valuation / rank / news / analysis",
    "    market.unlock 点亮解禁压力子节点，解禁压力默认熄灭",
    "  systemContext 始终附带当前时间和交易日历，空选择与退化渲染也会保留",
    "  include: 额外加入的节点编号",
    "  exclude: 最终排除的节点编号",
    "",
    "省略 generation 时使用最新快照，响应含 generation 供后续请求固定版本。",
    "响应 digest.degraded.batch 为自动裁剪批次数（0 表示未裁剪），over 为真时表示裁剪后仍超限但已照常返回。",
    "selection 含 watch/kind/include/exclude/all/section，形状与旧有接口兼容。",
    "超出上限时自动退化，不返回 413。",
    "页面 DOM 中 id 为 agent-context 的 pre 元素保存当前上下文 Markdown，data-status 属性标记 ready/loading/error/idle/degraded。",
  ].join("\n")));

  return app;
}

function snapshotOf(store: SnapshotStore, raw: string | undefined): Snapshot | null {
  if (raw === undefined || raw === "") {
    return store.current();
  }
  const generation = Number(raw);
  return Number.isInteger(generation) ? store.get(generation) ?? null : null;
}

function findByCode(snapshot: Snapshot, code: string): Stock | null {
  const direct = snapshot.stock.get(asStockCode(code));
  if (direct) {
    return direct;
  }
  for (const stock of snapshot.stock.values()) {
    if (stock.code === code || stock.code.startsWith(`${code}.`)) {
      return stock;
    }
  }
  return null;
}

function wantsMarkdown(accept: string | undefined): boolean {
  return (accept ?? "").includes("text/markdown");
}

const WATCH_DETAIL_TTL_MS = 24 * 60 * 60 * 1000;
const MARKET_CACHE_TTL_MS = 60 * 1000;
const COMMENT_TYPES = ["score", "focus", "desire", "org-participate"] as const;

/** 一只自选股票的自选详情，包含因子、解禁、千股千评、涨停简报、涨停归因、估值与近十个交易日资金流 */
interface WatchDetail {
  factor: StockFactor | null;
  unlock: UnlockBatch[];
  comment: StockComment;
  limitBrief: string | null;
  limitAttribution: string | null;
  valuation: StockValuation | null;
  flowDaily: StockFlowDay[];
  unavailable: string[];
}

/** 自选详情里可以独立降级的数据项名称 */
type WatchItemName = "factor" | "unlock" | "comment" | "pattern" | "attribution" | "valuation" | "flowDaily";

/** 单个数据项的读取结果，失败时保留名称用于提示，不让整只股票的加载失败 */
type WatchItem<T> = { ok: true; value: T } | { ok: false; name: WatchItemName; message: string };

/**
 * 读取一个可以独立降级的数据项
 *
 * :param name: 数据项名称，用于失败提示。
 * :param task: 上游读取任务。
 * :return: 成功时返回值，失败时返回名称与错误消息。
 */
async function watch_item<T>(name: WatchItemName, task: Promise<T>): Promise<WatchItem<T>> {
  try {
    return { ok: true, value: await task };
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    console.warn(`自选详情 ${name} 读取失败，按缺失处理`, cause);
    return { ok: false, name, message };
  }
}

/**
 * 取出成功的数据项，失败的项返回调用方给的空值
 *
 * :param item: 数据项读取结果。
 * :param empty: 失败时使用的空值。
 * :return: 读取值或空值。
 */
function item_or<T>(item: WatchItem<T>, empty: T): T {
  return item.ok ? item.value : empty;
}

/**
 * 判断上游客户端是否提供某个取数方法
 *
 * :param client: 上游客户端。
 * :param name: 方法名。
 * :return: 方法存在且可调用时为 true。
 */
function has_method(client: FtshareClient, name: keyof FtshareClient): boolean {
  return typeof (client as Partial<FtshareClient>)[name] === "function";
}

/**
 * 按候选字段名依次读取记录里的数值
 *
 * :param row: 上游原始记录。
 * :param keys: 候选字段名，按优先级排列。
 * :return: 第一个可以解析为数字的字段值；全部缺失时返回 null。
 */
function pick_number(row: Record<string, unknown> | null, keys: string[]): number | null {
  for (const key of keys) {
    const value = num(row?.[key]);
    if (value !== null) {
      return value;
    }
  }
  return null;
}

/**
 * 把上游的小数比例换算成百分数
 *
 * :param value: 小数比例，例如 0.0125 表示 1.25%。
 * :return: 百分数，保留两位小数；空值返回 null。
 */
function percentOf(value: unknown): number | null {
  const decimal = num(value);
  return decimal === null ? null : Math.round(decimal * 10000) / 100;
}

/**
 * 把个股快照原始记录转换为股票行情
 *
 * 涨跌幅、振幅、换手率与区间涨跌幅在上游是小数比例，统一换算成百分数。
 * 当日尚未开盘时上游的 open、high、low 为 null，close 是上一交易日收盘价，
 * ts_millis 是请求时刻而不是成交时刻，此时涨跌幅留空，时刻标注为上一交易日收盘。
 *
 * :param row: 个股快照原始记录。
 * :param previousClose: 最近一个交易日的日 K，用于确定未开盘时的日期。
 * :return: 股票行情；缺少收盘价时 missing 为 true。
 */
function stockQuoteOf(row: Record<string, unknown>, previousClose: Candle | null = null): StockQuote {
  const ts = num(row.ts_millis);
  const clock = ts === null ? null : beijingClock(new Date(ts));
  const price = num(row.close);
  const preOpen = row.open === null && row.high === null && row.low === null;
  const asOf = preOpen
    ? `${previousClose?.time ?? clock?.dateKey ?? "上一交易日"} 收盘`
    : clock === null ? "未知" : `${clock.dateKey} ${clock.timeKey} 北京时间`;
  return {
    asOf,
    price,
    changePct: preOpen ? null : percentOf(row.change_rate),
    amplitude: preOpen ? null : percentOf(row.amplitude),
    turnoverRate: preOpen ? null : percentOf(row.turnover_rate),
    volumeRatio: null,
    marketCap: num(row.market_cap),
    peTtm: num(row.pe_ttm),
    change5: percentOf(row.change_rate_day5),
    change20: percentOf(row.change_rate_day20),
    st: row.st === true,
    missing: price === null,
  };
}

/**
 * 把估值原始记录转换为股票估值
 *
 * 上游字段全部是字符串，空字符串表示缺失。涨跌幅已经是百分数，不再乘以一百。
 *
 * :param row: 估值原始记录，无记录时为 null。
 * :return: 股票估值；无记录时返回 null。
 */
function stockValuationOf(row: Record<string, unknown> | null): StockValuation | null {
  if (row === null) {
    return null;
  }
  return {
    asOf: String(row.trade_date ?? ""),
    peTtm: num(row.pe_ttm),
    peLyr: num(row.pe_lar),
    pbMrq: num(row.pb_mrq),
    pcfTtm: num(row.pcf_ocf_ttm),
    psTtm: num(row.ps_ttm),
    peg: num(row.peg_car),
    totalMarketCap: num(row.total_market_cap),
    floatMarketCap: num(row.notlimited_marketcap_a),
    totalShares: num(row.total_shares),
    floatShares: num(row.free_shares_a),
    close: num(row.close_price),
    changePct: num(row.change_rate),
  };
}

/**
 * 把分钟资金流原始记录转换为股票日内资金流
 *
 * 上游金额单位为元。中单与小单净额由流入减流出得到，四档合计由四档净额相加得到。
 *
 * :param row: 分钟资金流原始记录，无记录时传 null。
 * :return: 标准化日内资金流；row 为 null 时返回 null。
 */
function stockFlowMinuteOf(row: Record<string, unknown> | null): StockFlowMinute | null {
  if (row === null) {
    return null;
  }
  const xlargeNet = num(row.net_inflow_extra_large);
  const largeNet = num(row.net_inflow_large);
  const mediumNet = differenceOf(row.inflow_medium, row.outflow_medium);
  const smallNet = differenceOf(row.inflow_small, row.outflow_small);
  const totalNet = [xlargeNet, largeNet, mediumNet, smallNet].every((item) => item !== null)
    ? (xlargeNet as number) + (largeNet as number) + (mediumNet as number) + (smallNet as number)
    : null;
  return {
    minute: String(row.minute ?? ""),
    mainNet: num(row.net_inflow_main),
    xlargeNet,
    largeNet,
    mediumNet,
    smallNet,
    totalNet,
    asOf: beijingClock(new Date()).dateKey,
    source: "intraday",
  };
}

/**
 * 用最近一个交易日的日度资金流构造收盘时点的资金流
 *
 * 分钟接口只接受当前交易日，盘前与非交易日拿不到当日分钟数据。
 * 日度资金流没有分单档明细，只有合计净额可用，其余档位留空。
 *
 * :param row: 日度资金流记录，无记录时传 null。
 * :return: 标注为日度收盘来源的资金流；row 为 null 时返回 null。
 */
function stockFlowCloseOf(row: StockFlowDay | null): StockFlowMinute | null {
  if (row === null) {
    return null;
  }
  return {
    minute: `${row.date} 收盘`,
    mainNet: null,
    xlargeNet: null,
    largeNet: null,
    mediumNet: null,
    smallNet: null,
    totalNet: row.netAmount,
    asOf: row.date,
    source: "dailyClose",
  };
}

/**
 * 计算流入减流出的净额
 *
 * :param inflow: 流入金额。
 * :param outflow: 流出金额。
 * :return: 净额；任一值缺失时返回 null。
 */
function differenceOf(inflow: unknown, outflow: unknown): number | null {
  const a = num(inflow);
  const b = num(outflow);
  return a === null || b === null ? null : a - b;
}

/**
 * 把日度资金流原始记录转换为股票日度资金流
 *
 * 上游金额单位为亿元，统一换算成元；日期从 YYYYMMDD 转成 YYYY-MM-DD。
 *
 * :param row: 日度资金流原始记录。
 * :return: 标准化日度资金流。
 */
function stockFlowDayOf(row: Record<string, unknown>): StockFlowDay {
  const date = String(row.trade_date ?? "");
  return {
    date: date.length === 8 ? `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}` : date,
    close: num(row.close_price),
    changePct: num(row.change_pct),
    turnoverRate: num(row.turnover_pct),
    inflow: scaledAmount(row.inflow),
    outflow: scaledAmount(row.outflow),
    netAmount: scaledAmount(row.net_amount),
    turnoverAmount: scaledAmount(row.turnover_amount),
  };
}

/**
 * 把以亿元为单位的金额换算成元
 *
 * :param value: 以亿元为单位的金额。
 * :return: 以元为单位的金额；缺失时返回 null。
 */
function scaledAmount(value: unknown): number | null {
  const amount = num(value);
  return amount === null ? null : amount * 1e8;
}

/**
 * 列出用于回退的候选交易日
 *
 * 优先使用快照里的交易日历，日历缺失时退化为逐自然日向前。
 *
 * :param calendar: 已排序的交易日列表，可为 null。
 * :param today: 北京时间今天，格式 YYYY-MM-DD。
 * :param count: 需要的候选数量。
 * :return: 按从新到旧排列的 YYYYMMDD 日期，包含今天。
 */
function fallback_trade_dates(calendar: TradeDate[] | null, today: string, count: number): string[] {
  const compact = today.replaceAll("-", "");
  const dates: string[] = [];
  if (calendar !== null && calendar.length > 0) {
    for (const date of [...calendar].reverse()) {
      const value = date.replaceAll("-", "");
      if (value <= compact) {
        dates.push(value);
      }
      if (dates.length >= count) {
        return dates;
      }
    }
  }
  if (!dates.includes(compact)) {
    dates.unshift(compact);
  }
  let cursor = Date.parse(`${today}T00:00:00.000Z`);
  while (dates.length < count) {
    cursor -= 86400000;
    const value = new Date(cursor).toISOString().slice(0, 10).replaceAll("-", "");
    if (!dates.includes(value)) {
      dates.push(value);
    }
  }
  return dates.slice(0, count);
}

/**
 * 读取一只自选股票的自选详情
 *
 * 因子、解禁、千股千评、涨停归因、估值与近十个交易日资金流并行读取。
 * 涨停简报由调用方按交易日统一读取后传入。客户端缺少某个取数方法时该项留空，其余项照常读取。
 * 因子当日未生成时按交易日历向前回退，实际交易日写入 factor.asOf。
 * 单个数据项失败只让该项留空并记录名称，不再让整只股票的加载失败。
 *
 * :param client: 上游客户端。
 * :param code: 带市场后缀的股票代码。
 * :param brief: 当日涨停简报，键为股票代码。
 * :param calendar: 快照交易日历，用于因子回退。
 * :return: 这只股票的自选详情。
 */
async function load_watch_detail(
  client: FtshareClient,
  code: StockCode,
  brief: Map<StockCode, string>,
  calendar: TradeDate[] | null,
): Promise<WatchDetail> {
  const six = code.split(".")[0] ?? code;
  const clock = beijingClock(new Date());
  const day = clock.dateKey.replaceAll("-", "");
  const dailyStart = beijingClock(new Date(Date.now() - 20 * 86400000)).dateKey.replaceAll("-", "");
  const empty_rows: Record<string, unknown>[] = [];
  const empty_row: Record<string, unknown> = {};
  const factor_dates = fallback_trade_dates(calendar, clock.dateKey, 10);
  const factor_task: Promise<{ values: Record<string, unknown>; tradeDate: string }> = has_method(client, "stockFactorLatest")
    ? client.stockFactorLatest(code, factor_dates)
    : has_method(client, "stockFactor")
      ? client.stockFactor(code).then((values) => ({ values, tradeDate: day }))
      : Promise.resolve({ values: empty_row, tradeDate: "" });
  const [factor_item, unlock_item, comment_item, pattern_item, attribution_item, valuation_item, flow_item] = await Promise.all([
    watch_item("factor", factor_task),
    watch_item("unlock", has_method(client, "stockUnlock") ? client.stockUnlock(six) : Promise.resolve(empty_rows)),
    watch_item("comment", Promise.all(COMMENT_TYPES.map((type) => has_method(client, "getStockComment")
      ? client.getStockComment(six, type)
      : Promise.resolve(empty_rows)))),
    watch_item("pattern", has_method(client, "getKlinePattern") ? client.getKlinePattern(code, day, "") : Promise.resolve(empty_rows)),
    watch_item("attribution", has_method(client, "getLimitAttribution") ? client.getLimitAttribution(code, day) : Promise.resolve("")),
    watch_item("valuation", has_method(client, "getStockValuation") ? client.getStockValuation(six) : Promise.resolve(null)),
    watch_item("flowDaily", has_method(client, "stockDailyFlow") ? client.stockDailyFlow(six, dailyStart, day, 10) : Promise.resolve(empty_rows)),
  ]);
  const items = [factor_item, unlock_item, comment_item, pattern_item, attribution_item, valuation_item, flow_item];
  const unavailable = items.flatMap((item) => item.ok ? [] : [`${item.name}: ${item.message}`]);
  const factor_raw = item_or(factor_item, { values: empty_row, tradeDate: "" });
  if (factor_item.ok && factor_raw.tradeDate === "" && (has_method(client, "stockFactorLatest") || has_method(client, "stockFactor"))) {
    unavailable.push(`factor: 最近 ${factor_dates.length} 个候选交易日均无因子数据`);
  }
  const unlock_raw = item_or(unlock_item, empty_rows);
  const comment_list = item_or(comment_item, COMMENT_TYPES.map(() => empty_rows));
  const pattern_rows = item_or(pattern_item, empty_rows);
  const attribution = item_or(attribution_item, "");
  const valuation_raw = item_or(valuation_item, null);
  const daily_flow_raw = item_or(flow_item, empty_rows);
  const comment_row = (type: typeof COMMENT_TYPES[number]): Record<string, unknown> | null =>
    (comment_list[COMMENT_TYPES.indexOf(type)] ?? []).at(-1) ?? null;
  const pattern = [...new Set(pattern_rows.map((row) => String(row.pattern ?? "")).filter((item) => item !== ""))];
  const factor: StockFactor | null = factor_raw.tradeDate === "" ? null : {
    ma20: num(factor_raw.values.ma_qfq_20),
    ma60: num(factor_raw.values.ma_qfq_60),
    bollUpper: num(factor_raw.values.boll_upper_qfq),
    bollMid: num(factor_raw.values.boll_mid_qfq),
    bollLower: num(factor_raw.values.boll_lower_qfq),
    atr: num(factor_raw.values.atr_qfq),
    rsi: num(factor_raw.values.rsi_qfq_6),
    kdjK: num(factor_raw.values.kdj_k_qfq),
    kdjD: num(factor_raw.values.kdj_d_qfq),
    kdjJ: num(factor_raw.values.kdj_qfq),
    pattern: pattern.length > 0 ? pattern.join("、") : null,
    asOf: `${factor_raw.tradeDate.slice(0, 4)}-${factor_raw.tradeDate.slice(4, 6)}-${factor_raw.tradeDate.slice(6, 8)}`,
  };
  const unlock: UnlockBatch[] = unlock_raw.map((row) => {
    const market_cap = num(row.liftMarketCap ?? row.lift_market_cap);
    return {
      date: String(row.unlockDate ?? row.unlock_date ?? ""),
      // 上游解禁市值单位为万元，统一换算成元。
      marketCap: market_cap === null ? null : market_cap * 1e4,
      ratio: num(row.totalRatio ?? row.total_ratio),
    };
  });
  const comment: StockComment = {
    score: pick_number(comment_row("score"), ["total_score", "score"]),
    focus: pick_number(comment_row("focus"), ["market_focus", "focus", "total_focus", "focus_score"]),
    desire: pick_number(comment_row("desire"), ["participation_wish", "desire", "total_desire", "desire_score"]),
    org: pick_number(comment_row("org-participate"), ["org_participate", "orgParticipate", "org"]),
    asOf: String(comment_row("score")?.diagnose_date ?? ""),
  };
  const valuation = stockValuationOf(valuation_raw);
  return {
    factor,
    unlock,
    comment,
    limitBrief: brief.get(code) ?? null,
    limitAttribution: attribution === "" ? null : attribution,
    valuation,
    flowDaily: daily_flow_raw.map(stockFlowDayOf),
    unavailable,
  };
}

/**
 * 按股票代码缓存自选详情
 *
 * 缓存值有存活时间。加载中的代码记录在途请求，同一只股票同时只有一个上游调用。
 */
class WatchDetailStore {
  private readonly cached = new Map<StockCode, { at: number; detail: WatchDetail }>();
  private readonly loading = new Map<StockCode, Promise<WatchDetail>>();

  constructor(
    private readonly client: FtshareClient,
    private readonly ttl_ms: number,
    private readonly brief_of: (day: string) => Promise<Map<StockCode, string>>,
    private readonly calendar_of: () => TradeDate[] | null,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * 读取已经缓存的数据，不发起请求
   *
   * :param codes: 股票代码。
   * :return: 键为股票代码，值为自选详情，不包含未缓存与已过期的代码。
   */
  peek(codes: StockCode[]): Map<StockCode, WatchDetail> {
    const result = new Map<StockCode, WatchDetail>();
    const read_at = this.now();
    for (const code of codes) {
      const hit = this.cached.get(code);
      if (hit && read_at - hit.at < this.ttl_ms) {
        result.set(code, hit.detail);
      }
    }
    return result;
  }

  /**
   * 列出还没有缓存的代码
   *
   * :param codes: 股票代码。
   * :return: 去重后的未缓存代码，加载中的代码也在其中。
   */
  missing(codes: StockCode[]): StockCode[] {
    const read_at = this.now();
    return [...new Set(codes)].filter((code) => {
      const hit = this.cached.get(code);
      return !hit || read_at - hit.at >= this.ttl_ms;
    });
  }

  /**
   * 加载还没有缓存的代码并写入缓存
   *
   * :param codes: 股票代码。
   * :return: 本次请求的代码全部写入缓存后结束。
   * :raises Error: 任一只股票加载失败时抛出，失败的代码不写入缓存。
   */
  async load(codes: StockCode[]): Promise<void> {
    const started = new Map<StockCode, Promise<WatchDetail>>();
    const missing = this.missing(codes);
    if (missing.length === 0) {
      return;
    }
    const day = beijingClock(new Date()).dateKey.replaceAll("-", "");
    const brief = await this.brief_of(day);
    for (const code of missing) {
      const running = this.loading.get(code);
      if (running) {
        started.set(code, running);
        continue;
      }
      const task = load_watch_detail(this.client, code, brief, this.calendar_of()).finally(() => {
        this.loading.delete(code);
      });
      this.loading.set(code, task);
      started.set(code, task);
    }
    if (started.size === 0) {
      return;
    }
    const code_list = [...started.keys()];
    const detail_list = await Promise.all([...started.values()]);
    const loaded_at = this.now();
    for (let index = 0; index < code_list.length; index += 1) {
      this.cached.set(code_list[index]!, { at: loaded_at, detail: detail_list[index]! });
    }
  }
}

/**
 * 把已缓存的自选详情并入自选捕获
 *
 * 没有缓存的数据保持捕获原状。
 *
 * :param capture: captureOf 生成的原始自选捕获。
 * :param detail: 股票代码到自选详情的映射。
 * :return: 写入自选详情节点的新捕获，不修改入参。
 */
function enrich_capture(
  capture: Omit<Capture, "quote">,
  detail: Map<StockCode, WatchDetail>,
): Omit<Capture, "quote"> {
  return { ...capture, node: apply_watch_detail(capture.node, detail) };
}

/**
 * 把已缓存的自选详情写入自选节点
 *
 * 股票节点写入因子与资金流，事件节点写入解禁、千股千评、涨停简报与涨停归因，估值节点写入估值。
 * 没有缓存的股票保持原节点。
 *
 * :param node: 自选捕获得到的节点。
 * :param detail: 股票代码到自选详情的映射。
 * :return: 写入缓存数据后的新节点数组，不修改入参。
 */
function apply_watch_detail(
  node: GraphNode[],
  detail: Map<StockCode, WatchDetail>,
): GraphNode[] {
  return node.map((item) => {
    if (item.body.kind === "stock") {
      const found = detail.get(item.body.code);
      if (!found) {
        return item;
      }
      return { ...item, body: { ...item.body, factor: found.factor, flow: { minute: null, daily: found.flowDaily } } };
    }
    if (item.body.kind === "event") {
      const found = detail.get(item.body.stock);
      return found
        ? {
          ...item,
          body: {
            ...item.body,
            unlock: found.unlock,
            comment: found.comment,
            limitBrief: found.limitBrief,
            limitAttribution: found.limitAttribution,
            unavailable: found.unavailable,
          },
        }
        : item;
    }
    if (item.body.kind === "valuation") {
      const found = detail.get(item.body.stock);
      return found
        ? { ...item, body: { ...item.body, valuation: found.valuation } }
        : item;
    }
    return item;
  });
}

/**
 * 把实时行情写入股票节点
 *
 * 没有快照的股票保持原节点，行情为 null。
 *
 * :param node: 自选捕获得到的节点。
 * :param quote: 股票代码到实时行情的映射。
 * :return: 写入行情后的新节点数组，不修改入参。
 */
function apply_stock_quote(node: GraphNode[], quote: Map<StockCode, StockQuote>): GraphNode[] {
  return node.map((item) => {
    if (item.body.kind !== "stock") {
      return item;
    }
    return { ...item, body: { ...item.body, quote: quote.get(item.body.code) ?? null } };
  });
}

/**
 * 把实时分钟资金流写入股票节点
 *
 * 日度资金流来自自选详情缓存，分钟资金流来自六十秒缓存，两者合并写入 flow。
 *
 * :param node: 自选捕获得到的节点。
 * :param flow: 股票代码到日内分钟资金流的映射。
 * :return: 写入资金流后的新节点数组，不修改入参。
 */
function apply_stock_flow(node: GraphNode[], flow: Map<StockCode, StockFlowMinute | null>): GraphNode[] {
  return node.map((item) => {
    if (item.body.kind !== "stock") {
      return item;
    }
    return {
      ...item,
      body: {
        ...item.body,
        flow: { minute: flow.get(item.body.code) ?? null, daily: item.body.flow?.daily ?? [] },
      },
    };
  });
}

function num(value: unknown): number | null {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}

/**
 * 组装携带快照分析的实时市场节点
 *
 * 涨停池与北向查询使用交易日锚点，盘面时刻使用北京时间。指数节点始终来自快照。
 *
 * :param deps: 应用依赖。
 * :param snapshot: 当前快照，提供交易日历、市场分析和代次。
 * :return: 市场方法齐全时返回一个 market 节点，否则返回空数组。
 * :raises Error: 任一实时市场接口失败时原样抛出。
 */
async function marketNodeOf(deps: AppDeps, snapshot: Snapshot): Promise<GraphNode[]> {
  const client = deps.ftshare as Partial<FtshareClient>;
  if (!client.marketSnapshot || !client.marketFlow || !client.hotList || !client.northbound || !client.limitList) {
    return [];
  }
  const now = new Date();
  const clock = beijingClock(now);
  const anchor = tradeDateAnchor(now, snapshot.calendar ?? []);
  const day = anchor.date.replaceAll("-", "");
  const [snapshotRaw, flowRaw, hotRaw, northRaw, upRaw, downRaw, breakRaw] = await Promise.all([
    client.marketSnapshot(),
    client.marketFlow(),
    client.hotList(),
    client.northbound(day),
    client.limitList("up", day),
    client.limitList("down", day),
    client.limitList("up_break", day),
  ]);
  const analysis = snapshot.analysisData ?? snapshot.market?.analysis ?? null;
  return [{
    id: asNodeId("market:CN"),
    label: "市场",
    weight: 16,
    body: {
      kind: "market",
      snapshot: marketSnapshotOf(snapshotRaw, `${clock.dateKey} ${clock.timeKey} 北京时间`, upRaw.length, downRaw.length, breakRaw.length),
      flow: marketFlowOf(flowRaw ? [flowRaw] : [], northRaw),
      emotion: snapshot.market?.emotion ?? analysis?.emotion ?? null,
      hotList: hotListOf(hotRaw),
      analysis,
      unlock: snapshot.market?.unlock ?? analysis?.unlock ?? null,
      calendar: snapshot.market?.calendar ?? analysis?.calendar ?? null,
    },
  }];
}

function takeRate(
  forwarded: string,
  config: AppConfig,
  ipRate: Map<string, RateBucket>,
  nextDaily: () => number,
): boolean {
  const ip = forwarded.split(",")[0]?.trim() || "unknown";
  const clock = beijingClock(new Date());
  const minute = `${clock.dateKey} ${clock.timeKey}`;
  const bucket = ipRate.get(ip);
  if (!bucket || bucket.minute !== minute) {
    ipRate.set(ip, { minute, count: 1 });
  } else {
    bucket.count += 1;
    if (bucket.count > config.chat.ratePerMinute) {
      return true;
    }
  }
  return nextDaily() > config.chat.dailyRequestLimit;
}

/**
 * 并行搜索展开轮的原问题与所选方向
 *
 * 两次搜索同时发起，结果按链接去重后保留前 webSearchCount 条，编号从 web:1 起。
 *
 * :param doubao: 豆包搜索客户端。
 * :param expand: 原问题与所选方向的搜索词。
 * :param chat: 问答配置，提供条数与时间范围。
 * :return: 去重后的联网资料列表。
 */
async function searchExpand(
  doubao: DoubaoClient,
  expand: { origin: string; query: string },
  chat: AppConfig["chat"],
): Promise<WebSource[]> {
  const [origin, query] = await Promise.all([
    doubao.searchWeb(expand.origin, chat.webSearchCount, chat.webTimeRange),
    doubao.searchWeb(expand.query, chat.webSearchCount, chat.webTimeRange),
  ]);
  const seen = new Set<string>();
  const result: WebSource[] = [];
  for (const item of [...origin, ...query]) {
    if (item.url === "" || seen.has(item.url)) {
      continue;
    }
    seen.add(item.url);
    result.push({
      id: `web:${result.length + 1}`,
      title: item.title,
      source: item.source,
      url: item.url,
      publishedAt: item.publishedAt,
      summary: item.summary,
    });
    if (result.length >= chat.webSearchCount) {
      break;
    }
  }
  return result;
}
