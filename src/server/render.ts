import {
  LIMIT_FULL,
  type Candle,
  type ContextDigest,
  type GraphNode,
  type HotItem,
  type IndexPoint,
  type KnowledgeGraph,
  type LitReason,
  type NodeId,
  type NodeKind,
  type RankMember,
  type RenderLimit,
  type SectorName,
  type StockCode,
} from "../shared/model.js";
import type { WebSource } from "../shared/answer-catalog.js";

function cell(value: string | number | null): string {
  if (value === null || value === undefined) {
    return "";
  }
  return String(value);
}

function amountCell(value: number | null): string {
  if (value === null) {
    return "";
  }
  const text = (value / 1e8).toFixed(2);
  return `${text === "-0.00" ? "0.00" : text} 亿元`;
}

function flowAmountCell(value: number | null): string {
  return value === null ? "—" : amountCell(value);
}

function flowPctCell(value: number | null): string {
  return value === null ? "—" : `${Math.round(value * 100) / 100}%`;
}

function shareCell(value: number | null): string {
  return value === null ? "" : `${(value / 1e8).toFixed(2)} 亿股`;
}

function numberCell(value: number | null, digits = 2): string {
  if (value === null) {
    return "";
  }
  const text = value.toFixed(digits).replace(/0+$/, "").replace(/\.$/, "");
  return text === "-0" ? "0" : text;
}

function priceCell(value: number | null): string {
  return value === null ? "" : `${numberCell(value)} 元`;
}

function pctCell(value: number | null): string {
  return value === null ? "" : `${numberCell(value)}%`;
}

function scoreCell(value: number | null): string {
  return value === null ? "" : `${numberCell(value)} 分`;
}

function multipleCell(value: number | null): string {
  return value === null ? "" : `${numberCell(value)} 倍`;
}

function candleTable(candle: Candle[], code: string, day: number, priceUnit: "元" | "点" = "元"): string[] {
  const rows = candle.filter((item) => item.symbol === code).slice(-day);
  if (rows.length === 0) {
    return [];
  }
  const until = rows.at(-1)?.time ?? "";
  return [
    "",
    `日 K 截至 ${until}。`,
    `| 日期 | 开盘（${priceUnit}） | 最高（${priceUnit}） | 最低（${priceUnit}） | 收盘（${priceUnit}） | 涨跌幅（%） | 成交额（亿元） | 换手率（%） |`,
    "|---|---|---|---|---|---|---|---|",
    ...rows.map((row) => {
      const amount = row.amount === null ? "" : (row.amount / 1e8).toFixed(2);
      const turnover = row.turnoverRate === null ? "" : (row.turnoverRate * 100).toFixed(2);
      return `| ${cell(row.time)} | ${cell(row.open)} | ${cell(row.high)} | ${cell(row.low)} | ${cell(row.close)} | ${cell(row.changePct)} | ${amount} | ${turnover} |`;
    }),
  ];
}

type MarketBody = Extract<GraphNode["body"], { kind: "market" }>;
type IndexBody = Extract<GraphNode["body"], { kind: "index" }>;
type RankBody = Extract<GraphNode["body"], { kind: "rank" }>;

function marketHot(body: MarketBody): HotItem[] {
  return "hotList" in body ? body.hotList ?? [] : body.hot;
}

function indexPoint(body: IndexBody): IndexPoint | null {
  if ("point" in body) {
    return body.point;
  }
  const last = body.candles.at(-1);
  if (!last) {
    return null;
  }
  return {
    code: body.code,
    name: body.name,
    close: last.close,
    changePct: last.changePct,
    closed: true,
    asOf: last.time,
  };
}

function indexCandle(body: IndexBody, candle: Candle[]): Candle[] {
  if ("candles" in body && body.candles.length > 0) {
    return body.candles;
  }
  return candle.filter((item) => item.symbol === body.code);
}

function rankGroup(body: RankBody): { gain: RankMember[]; loss: RankMember[]; amount: RankMember[] } {
  if ("members" in body) {
    const gain = body.members.filter((item) => item.changePct !== null)
      .sort((left, right) => right.changePct! - left.changePct!).slice(0, 5);
    const loss = body.members.filter((item) => item.changePct !== null)
      .sort((left, right) => left.changePct! - right.changePct!).slice(0, 5);
    const amount = body.members.filter((item) => item.amount !== null)
      .sort((left, right) => right.amount! - left.amount!).slice(0, 5);
    return { gain, loss, amount };
  }
  return { gain: body.gain.slice(0, 5), loss: body.loss.slice(0, 5), amount: body.amount.slice(0, 5) };
}

function nodeLine(node: GraphNode): string {
  const body = node.body;
  switch (body.kind) {
    case "news": {
      const evidence = body.evidence === "" ? "" : ` 语料：${body.evidence}`;
      return `- ${body.title}（评分 ${scoreCell(body.score)}）${body.reason}。${body.summary}${evidence} [[${node.id}]]`;
    }
    case "analysis":
      return `${body.markdown}\n\n[[${node.id}]]`;
    default:
      return `[[${node.id}]]`;
  }
}

/**
 * 把估值节点渲染成上下文行
 *
 * 空值字段跳过，避免出现空句子与重复标点。涨跌幅已经是百分数，直接拼接百分号。
 *
 * :param node: 线索墙节点。
 * :return: 估值节点的 Markdown 行；非估值节点返回空数组。
 */
function valuationLines(node: GraphNode): string[] {
  if (node.body.kind !== "valuation") {
    return [];
  }
  const v = node.body.valuation;
  if (v === null) {
    return [`- 估值 [[${node.id}]]`, "暂无估值数据。"];
  }
  const ratio = [
    v.peTtm === null ? null : `PE(TTM) ${multipleCell(v.peTtm)}`,
    v.peLyr === null ? null : `PE(LYR) ${multipleCell(v.peLyr)}`,
    v.pbMrq === null ? null : `PB(MRQ) ${multipleCell(v.pbMrq)}`,
    v.pcfTtm === null ? null : `市现率(TTM) ${multipleCell(v.pcfTtm)}`,
    v.psTtm === null ? null : `市销率(TTM) ${multipleCell(v.psTtm)}`,
    v.peg === null ? null : `PEG ${numberCell(v.peg)}`,
  ].filter((item) => item !== null);
  const size = [
    v.totalMarketCap === null ? null : `总市值 ${amountCell(v.totalMarketCap)}`,
    v.floatMarketCap === null ? null : `流通市值 ${amountCell(v.floatMarketCap)}`,
    v.totalShares === null ? null : `总股本 ${shareCell(v.totalShares)}`,
    v.floatShares === null ? null : `流通股本 ${shareCell(v.floatShares)}`,
  ].filter((item) => item !== null);
  const price = [
    v.close === null ? null : `收盘价 ${priceCell(v.close)}`,
    v.changePct === null ? null : `涨跌幅 ${pctCell(v.changePct)}`,
  ].filter((item) => item !== null);
  const lines = [`- 估值 [[${node.id}]]`];
  const head = v.asOf === "" ? "" : `截至 ${v.asOf}`;
  if (ratio.length > 0) {
    lines.push(`${head === "" ? "" : `${head}，`}${ratio.join("，")}。`);
  } else if (head !== "") {
    lines.push(`${head}。`);
  }
  if (size.length > 0) {
    lines.push(`${size.join("，")}。`);
  }
  if (price.length > 0) {
    lines.push(`${price.join("，")}。`);
  }
  return lines;
}

/**
 * 把亮起节点渲染成问答上下文 Markdown
 *
 * 知识节点按所属板块分组。属于多个板块的节点只出现一次。
 *
 * :param graph: 已合并自选节点的线索墙。
 * :param lit: 亮起节点及原因。
 * :param candle: 亮起股票的日 K。
 * :param limit: 本次渲染的退化档，缺省为完整档。
 * :param section: 兼容接口的段落开关。
 * :param systemContext: 始终渲染的当前时间与交易日历，缺省读取 graph.systemContext。
 * :return: Markdown 与实际字符统计。
 */
export function renderContext(
  graph: KnowledgeGraph,
  lit: Map<NodeId, LitReason[]>,
  candle: Candle[],
  limit: RenderLimit = LIMIT_FULL,
  section: string[] = [],
  systemContext = graph.systemContext,
): { markdown: string; digest: ContextDigest } {
  const byId = new Map(graph.node.map((item) => [item.id, item]));
  const valuationOf = new Map<StockCode, GraphNode>();
  for (const item of graph.node) {
    if (item.body.kind === "valuation") {
      valuationOf.set(item.body.stock, item);
    }
  }
  const sectorOf = new Map<NodeId, SectorName[]>();
  for (const edge of graph.edge) {
    if (edge.kind !== "belong" && edge.kind !== "analyze") {
      continue;
    }
    const sector = byId.get(edge.source);
    if (!sector || sector.body.kind !== "sector") {
      continue;
    }
    const list = sectorOf.get(edge.target) ?? [];
    list.push(sector.body.name);
    sectorOf.set(edge.target, list);
  }
  const used = new Set<NodeId>();
  const suppressed = new Set<NodeId>();
  const count: Partial<Record<NodeKind, number>> = {};
  const charByKind: ContextDigest["charByKind"] = {};
  const blocks: string[] = [
    "# 上下文",
    "",
    systemContext,
    "",
    `快照版本 ${graph.generation}，生成于 ${graph.generatedAt}。每个节点后的 [[编号]] 用于引用。`,
    "",
    "## 自选股票",
  ];

  const addBlock = (node: GraphNode, lines: string[]) => {
    const text = lines.join("\n");
    blocks.push(...lines);
    used.add(node.id);
    count[node.body.kind] = (count[node.body.kind] ?? 0) + 1;
    charByKind[node.body.kind] = (charByKind[node.body.kind] ?? 0) + text.length;
  };

  for (const node of graph.node) {
    if (!lit.has(node.id) || node.body.kind !== "stock") {
      continue;
    }
    const body = node.body;
    const quote = body.quote;
    const factor = body.factor;
    const lines = [
      "",
      `### ${body.name} [[${node.id}]]`,
      quote === null || quote.missing
        ? "无最新行情"
        : `最新价 ${priceCell(quote.price)}，涨跌幅 ${pctCell(quote.changePct)}。最新价与涨跌幅截至 ${quote.asOf}。`,
      quote && !quote.missing
        ? `${[
          quote.amplitude === null ? null : `振幅 ${pctCell(quote.amplitude)}`,
          quote.turnoverRate === null ? null : `换手 ${pctCell(quote.turnoverRate)}`,
          quote.volumeRatio === null ? null : `量比 ${numberCell(quote.volumeRatio)}`,
          quote.marketCap === null ? null : `市值 ${amountCell(quote.marketCap)}`,
          quote.peTtm === null ? null : `PE(TTM) ${multipleCell(quote.peTtm)}`,
          quote.change5 === null ? null : `5 日 ${pctCell(quote.change5)}`,
          quote.change20 === null ? null : `20 日 ${pctCell(quote.change20)}`,
          `ST ${quote.st ? "是" : "否"}`,
        ].filter((item) => item !== null).join("，")}。`
        : "",
      factor
        ? `技术因子截至 ${factor.asOf === "" ? "未知日期" : factor.asOf}。MA20 ${priceCell(factor.ma20)}，MA60 ${priceCell(factor.ma60)}，布林 ${priceCell(factor.bollUpper)} / ${priceCell(factor.bollMid)} / ${priceCell(factor.bollLower)}。`
        : "",
      factor && !limit.factorBrief
        ? `ATR ${priceCell(factor.atr)}，RSI ${numberCell(factor.rsi)}，KDJ ${numberCell(factor.kdjK)} / ${numberCell(factor.kdjD)} / ${numberCell(factor.kdjJ)}。${factor.pattern ? `形态 ${factor.pattern}。` : ""}`
        : "",
      !limit.flowBrief && body.flow?.minute
        ? body.flow.minute.source === "dailyClose"
          ? `当日分钟资金流尚未产生，以下为 ${body.flow.minute.asOf} 日度收盘资金流，净额 ${flowAmountCell(body.flow.minute.totalNet)}，分单档明细无数据。`
          : `日内资金流 ${body.flow.minute.minute}，主力净流入 ${flowAmountCell(body.flow.minute.mainNet)}，超大单 ${flowAmountCell(body.flow.minute.xlargeNet)}，大单 ${flowAmountCell(body.flow.minute.largeNet)}，中单 ${flowAmountCell(body.flow.minute.mediumNet)}，小单 ${flowAmountCell(body.flow.minute.smallNet)}，合计 ${flowAmountCell(body.flow.minute.totalNet)}。`
        : "",
      ...(!limit.flowBrief && body.flow && body.flow.daily.length > 0
        ? [
          `近 ${body.flow.daily.length} 个交易日资金流：`,
          ...body.flow.daily.map((item) => `${item.date} 净额 ${flowAmountCell(item.netAmount)}，流入 ${flowAmountCell(item.inflow)}，流出 ${flowAmountCell(item.outflow)}，成交额 ${flowAmountCell(item.turnoverAmount)}，涨跌幅 ${flowPctCell(item.changePct)}。`),
        ]
        : []),
      ...candleTable(candle, body.code, limit.candleDay),
    ].filter((line) => line !== "");
    addBlock(node, lines);
    const valuation = valuationOf.get(body.code);
    if (valuation && lit.has(valuation.id)) {
      addBlock(valuation, valuationLines(valuation));
    }
  }

  const sectors = graph.node.filter((item) => item.body.kind === "sector");
  for (const sector of sectors) {
    if (sector.body.kind !== "sector") {
      continue;
    }
    const owned = graph.node.filter((item) => {
      if (!lit.has(item.id) || used.has(item.id) || suppressed.has(item.id) || item.id === sector.id) {
        return false;
      }
      const owner = sectorOf.get(item.id);
      return owner !== undefined && owner[0] === (sector.body.kind === "sector" ? sector.body.name : "");
    });
    const sectorLit = lit.has(sector.id);
    if (!sectorLit && owned.length === 0) {
      continue;
    }
    const heading = [`## 板块：${sector.body.name}${sectorLit ? ` [[${sector.id}]]` : ""}`, ""];
    if (sectorLit) {
      heading.push(sector.body.description, "");
      addBlock(sector, heading);
    } else {
      blocks.push(...heading);
    }
    const groups: [string, NodeKind, number][] = [
      ["### 新闻", "news", limit.newsPerSector],
      ["### 影响分析", "analysis", Number.POSITIVE_INFINITY],
    ];
    for (const [title, kind, cap] of groups) {
      const candidate = owned.filter((item) => item.body.kind === kind);
      const list = candidate.slice(0, cap);
      for (const item of candidate.slice(cap)) {
        suppressed.add(item.id);
      }
      if (list.length === 0) {
        continue;
      }
      blocks.push(title);
      for (const item of list) {
        const extra = (sectorOf.get(item.id) ?? []).slice(1);
        const note = extra.length > 0 ? `（另属：${extra.join("、")}）` : "";
        const line = `${nodeLine(item)}${note}`;
        addBlock(item, [line]);
      }
      blocks.push("");
    }
  }

  for (const node of graph.node) {
    if (!lit.has(node.id) || used.has(node.id) || limit.exclude.includes(node.body.kind)) {
      continue;
    }
    if (node.body.kind === "market") {
      const body = node.body;
      const lines = ["", `## 市场 [[${node.id}]]`];
      if (body.snapshot) {
        lines.push(`盘面数据截至 ${body.snapshot.asOf}。上涨 ${body.snapshot.up} 家，下跌 ${body.snapshot.down} 家，平 ${body.snapshot.flat} 家。两市成交额 ${body.snapshot.turnover}。涨停 ${body.snapshot.limitUp} 家，跌停 ${body.snapshot.limitDown} 家，炸板 ${body.snapshot.limitBreak} 家。`);
      }
      if (body.flow) {
        const time = body.snapshot?.asOf === body.flow.asOf ? "" : `盘面数据截至 ${body.flow.asOf}。`;
        lines.push(`${time}主力净流入 ${amountCell(body.flow.mainNet)}。超大单 ${amountCell(body.flow.xlargeNet)}。大单 ${amountCell(body.flow.largeNet)}。中单 ${amountCell(body.flow.midNet)}。小单 ${amountCell(body.flow.smallNet)}。北向成交额 ${cell(body.flow.northAmount)}。`);
      }
      if ("emotion" in body && body.emotion) {
        lines.push(body.emotion);
      }
      const hot = marketHot(body);
      if (hot.length > 0) {
        const hotText = hot.map((item) => {
          const parts = [`${item.rank} ${item.name}`];
          if (item.hot !== null) {
            parts.push(`热度 ${numberCell(item.hot)}`);
          }
          if (item.changePct !== null) {
            parts.push(`涨跌幅 ${pctCell(item.changePct)}`);
          }
          return parts.join(" ");
        });
        lines.push(`热榜：${hotText.join("；")}`);
      }
      if (body.analysis) {
        if (body.analysis.asOf) {
          lines.push(`分析基于 ${body.analysis.asOf}。`);
        }
        lines.push("### 市场状态", body.analysis.state, body.analysis.rotation, body.analysis.emotion, body.analysis.industryStrength, body.analysis.industryQuadrant, body.analysis.limitTheme, body.analysis.review);
      }
      addBlock(node, lines.filter((line) => line !== ""));
    }
    if (node.body.kind === "unlock") {
      addBlock(node, [`- ${node.body.text} [[${node.id}]]`]);
    }
    if (node.body.kind === "index") {
      const body = node.body;
      const point = indexPoint(body);
      const change = point?.changePct === null || point?.changePct === undefined ? "" : `，涨跌幅 ${pctCell(point.changePct)}`;
      const lines = [`- ${body.name} ${point ? `${numberCell(point.close)} 点 ${point.closed ? "收盘点位" : "最新点位"}${change} 截至 ${point.asOf}` : ""} [[${node.id}]]`];
      if (!limit.indexSummaryOnly) {
        lines.push(...candleTable(indexCandle(body, candle), body.code, limit.candleDay, "点"));
      }
      addBlock(node, lines);
    }
    if (node.body.kind === "event") {
      const body = node.body;
      const lines = [`- 事件 [[${node.id}]]`];
      const unlock = (body.unlock ?? []).map((item) => `解禁 ${item.date} 市值 ${amountCell(item.marketCap)} 比例 ${pctCell(item.ratio === null ? null : item.ratio * 100)}`).join("；");
      const commentParts = body.comment ? [
        body.comment.score === null ? null : `评分 ${scoreCell(body.comment.score)}`,
        body.comment.focus === null ? null : `关注 ${scoreCell(body.comment.focus)}`,
        body.comment.desire === null ? null : `意愿 ${scoreCell(body.comment.desire)}`,
        body.comment.org === null ? null : `机构参与度 ${numberCell(body.comment.org)}`,
      ].filter((item) => item !== null) : [];
      const comment = commentParts.length > 0
        ? `千股千评截至 ${body.comment?.asOf === "" || body.comment === null ? "未知日期" : body.comment.asOf} ${commentParts.join(" ")}`
        : "";
      const detail = [unlock, comment, body.limitBrief ?? "", body.limitAttribution ?? ""].filter((line) => line !== "");
      if (body.unavailable && body.unavailable.length > 0) {
        detail.push(`以下数据本次未能取得：${body.unavailable.join("；")}。`);
      }
      if (limit.factorBrief) {
        lines.push(detail.join(" "));
      } else {
        lines.push(...detail);
      }
      addBlock(node, lines.filter((line) => line !== ""));
    }
    if (node.body.kind === "rank") {
      const body = node.body;
      const group = rankGroup(body);
      const name = "members" in body ? node.label : body.name;
      const gain = group.gain.length === 0 ? "暂无" : group.gain.map((item) => `${item.name} ${pctCell(item.changePct)}`).join("、");
      const loss = group.loss.length === 0 ? "暂无" : group.loss.map((item) => `${item.name} ${pctCell(item.changePct)}`).join("、");
      const amount = group.amount.length === 0 ? "暂无" : group.amount.map((item) => `${item.name} ${amountCell(item.amount)}`).join("、");
      const line = `- ${name} 涨幅前 ${gain}，跌幅前 ${loss}，成交额前 ${amount} [[${node.id}]]`;
      addBlock(node, [line]);
    }
    if (node.body.kind === "valuation") {
      addBlock(node, valuationLines(node));
    }
  }

  const rest = graph.node.filter((item) => lit.has(item.id) && !used.has(item.id) && !suppressed.has(item.id) && !limit.exclude.includes(item.body.kind));
  if (rest.length > 0) {
    blocks.push("## 其他节点");
    for (const item of rest) {
      const metric = item.body.kind === "sw" ? item.body.metric || "暂无指标" : "";
      addBlock(item, [`- ${item.label} ${metric} [[${item.id}]]`]);
    }
  }

  const markdown = blocks.join("\n");
  return {
    markdown,
    digest: {
      nodeId: [...used],
      count,
      char: markdown.length,
      charByKind,
      degraded: { batch: 0, over: false },
    },
  };
}

/**
 * 把联网资料渲染成上下文末尾的一节
 *
 * 每条资料带标题、来源、发布时间、摘要与 [[web:序号]] 编号，供回答引用。
 *
 * :param web: 本轮联网搜索得到的资料，按编号顺序排列。
 * :return: 以「# 联网资料」开头的 Markdown；资料为空时返回空字符串。
 */
export function renderWebSection(web: WebSource[]): string {
  if (web.length === 0) {
    return "";
  }
  return [
    "",
    "# 联网资料",
    "",
    ...web.map((item) => `- ${item.title}（${item.source}，${item.publishedAt}）${item.summary} [[${item.id}]]`),
  ].join("\n");
}
