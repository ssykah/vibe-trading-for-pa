import { describe, expect, it } from "vitest";
import { buildAnalysisData, systemContextOf, tradeDateAnchor } from "../src/server/analysis.js";
import { filterNewsWindow, mergeGlobalNews, rankGlobalNews, topNewsForDraft, type SectorDraft } from "../src/server/pipeline.js";
import { asSectorName, asStockCode, asSwCode, type News, type Stock } from "../src/shared/model.js";

function news(id: string, url: string, title: string, publishedAt = "2026-12-01T08:00:00+08:00"): News {
  return {
    id,
    title,
    source: "来源",
    url,
    summary: `摘要 ${id}`,
    publishedAt,
    authority: "高",
    origin: "ftshare",
  };
}

function draft(name: string, selected: News[]): SectorDraft {
  return {
    sector: {
      name: asSectorName(name),
      description: "",
      sectorType: "industry",
      market: "CN",
      alias: [],
    },
    keyword: [{ keyword: `${name}矛盾`, where: "供需" }],
    fact: [],
    insight: [],
    selected,
  };
}

describe("新闻时间窗口", () => {
  it("按上海时区解释无时区时间，剔除窗口外和无效时间", () => {
    const start = new Date("2026-12-02T16:00:00Z");
    const end = new Date("2026-12-03T16:00:00Z");
    const result = filterNewsWindow([
      news("old", "https://example.test/old", "窗口前", "2026-12-02T23:59:59+08:00"),
      news("start", "https://example.test/start", "开始边界", "2026-12-03T00:00:00+08:00"),
      news("zoned", "https://example.test/zoned", "带时区", "2026-12-03T08:00:00+08:00"),
      news("naive-old", "https://example.test/shared", "重复旧版本", "2026-12-03T22:30:00"),
      news("naive", "https://example.test/shared", "无时区", "2026-12-03T23:30:00"),
      news("end", "https://example.test/end", "结束边界", "2026-12-04T00:00:00+08:00"),
      news("future", "https://example.test/future", "窗口后", "2026-12-04T00:00:01+08:00"),
      news("invalid", "https://example.test/invalid", "无效日期", "invalid"),
      news("invalid-time", "https://example.test/invalid-time", "无效时刻", "2026-12-03T25:00:00"),
      news("missing", "https://example.test/missing", "缺失时间", ""),
    ], start, end);
    expect(result.map((item) => item.id)).toEqual(["end", "naive", "zoned", "start"]);
  });
});

describe("跨板块新闻归并", () => {
  it("同一链接被两个板块选中时只保留一条并记录两个板块", () => {
    const shared = news("n1", "https://example.test/a", "共同新闻");
    const merged = mergeGlobalNews([
      draft("板块甲", [shared]),
      draft("板块乙", [news("n2", "https://example.test/a", "共同新闻")]),
    ]);
    expect(merged.size).toBe(1);
    const entry = [...merged.values()][0];
    expect(entry.news).toBe(shared);
    expect([...entry.sectors.keys()]).toEqual(["板块甲", "板块乙"]);
  });

  it("同一链接在不同板块中发布时间不同时保留较新版本", () => {
    const older = news("n1", "https://example.test/a", "共同新闻", "2026-12-03T08:00:00+08:00");
    const newer = news("n2", "https://example.test/a", "共同新闻", "2026-12-03T09:00:00+08:00");
    const merged = mergeGlobalNews([
      draft("板块甲", [older]),
      draft("板块乙", [newer]),
    ]);
    expect(merged.size).toBe(1);
    const entry = [...merged.values()][0];
    expect(entry.news).toBe(newer);
    expect([...entry.sectors.keys()]).toEqual(["板块甲", "板块乙"]);
  });

  it("没有链接时按标题去重", () => {
    const merged = mergeGlobalNews([
      draft("板块甲", [news("n1", "", "同一标题")]),
      draft("板块乙", [news("n2", "", "同一标题")]),
    ]);
    expect(merged.size).toBe(1);
  });

  it("按分数归并后只保留前 30 条", () => {
    const selected = Array.from({ length: 35 }, (_, index) => news(`n${index}`, `https://example.test/${index}`, `新闻${index}`));
    const merged = mergeGlobalNews([draft("板块甲", selected)]);
    const scoreByKey = new Map(selected.map((item, index) => [`url:${item.url}`, { score: index, reason: "测试" }]));
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect(top.size).toBe(30);
    const scores = [...top.values()].map((item) => item.score);
    expect(Math.max(...scores)).toBe(34);
    expect(Math.min(...scores)).toBe(5);
  });

  it("同分时发布时间较新的新闻优先", () => {
    const older = news("older", "https://example.test/older", "较旧", "2026-12-03T08:00:00+08:00");
    const newer = news("newer", "https://example.test/newer", "较新", "2026-12-03T09:00:00+08:00");
    const merged = mergeGlobalNews([draft("板块甲", [older, newer])]);
    const scoreByKey = new Map([
      ["url:https://example.test/older", { score: 90, reason: "测试" }],
      ["url:https://example.test/newer", { score: 90, reason: "测试" }],
    ]);
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect([...top.values()].map((item) => item.id)).toEqual(["newer", "older"]);
  });

  it("不同分数时高分新闻优先", () => {
    const older = news("older", "https://example.test/older", "高分旧闻", "2026-12-03T08:00:00+08:00");
    const newer = news("newer", "https://example.test/newer", "低分新闻", "2026-12-03T09:00:00+08:00");
    const merged = mergeGlobalNews([draft("板块甲", [newer, older])]);
    const scoreByKey = new Map([
      ["url:https://example.test/older", { score: 95, reason: "测试" }],
      ["url:https://example.test/newer", { score: 90, reason: "测试" }],
    ]);
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect([...top.values()].map((item) => item.id)).toEqual(["older", "newer"]);
  });

  it("同分同时间按新闻 key 升序", () => {
    const merged = mergeGlobalNews([draft("板块甲", [
      news("b", "https://example.test/b", "新闻乙"),
      news("a", "https://example.test/a", "新闻甲"),
    ])]);
    const scoreByKey = new Map([
      ["url:https://example.test/a", { score: 90, reason: "测试" }],
      ["url:https://example.test/b", { score: 90, reason: "测试" }],
    ]);
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect([...top.values()].map((item) => item.id)).toEqual(["a", "b"]);
  });

  it("不同链接共用新闻 id 时分别读取评分并按全局 key 排序", () => {
    const highScore = news("shared", "https://example.test/high", "高分旧闻", "2026-12-03T08:00:00+08:00");
    const lowScore = news("shared", "https://example.test/low", "低分新闻", "2026-12-03T09:00:00+08:00");
    const merged = mergeGlobalNews([draft("板块甲", [lowScore, highScore])]);
    const scoreByKey = new Map([
      ["url:https://example.test/high", { score: 95, reason: "高分理由" }],
      ["url:https://example.test/low", { score: 80, reason: "低分理由" }],
    ]);
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect([...top.keys()]).toEqual(["url:https://example.test/high", "url:https://example.test/low"]);
    expect([...top.values()].map((item) => ({ title: item.title, score: item.score, reason: item.reason }))).toEqual([
      { title: "高分旧闻", score: 95, reason: "高分理由" },
      { title: "低分新闻", score: 80, reason: "低分理由" },
    ]);
  });

  it("板块结果按全局顺序过滤模型选择顺序", () => {
    const modelFirst = news("model-first", "https://example.test/a", "模型先选", "2026-12-03T08:00:00+08:00");
    const globalFirst = news("global-first", "https://example.test/b", "全局较新", "2026-12-03T09:00:00+08:00");
    const other = news("other", "https://example.test/c", "其他板块", "2026-12-03T10:00:00+08:00");
    const target = draft("板块甲", [modelFirst, globalFirst]);
    const merged = mergeGlobalNews([target, draft("板块乙", [other])]);
    const scoreByKey = new Map([
      ["url:https://example.test/a", { score: 90, reason: "测试" }],
      ["url:https://example.test/b", { score: 90, reason: "测试" }],
      ["url:https://example.test/c", { score: 100, reason: "测试" }],
    ]);
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect([...top.values()].map((item) => item.id)).toEqual(["other", "global-first", "model-first"]);
    expect(topNewsForDraft(target, top).map((item) => item.id)).toEqual(["global-first", "model-first"]);
  });

  it("缺少评分时跳过对应新闻并保留其他评分结果", () => {
    const merged = mergeGlobalNews([draft("板块甲", [
      news("n1", "https://example.test/a", "未评分新闻"),
      news("n2", "https://example.test/b", "已评分新闻"),
    ])]);
    const top = rankGlobalNews(merged, new Map([["url:https://example.test/b", { score: 90, reason: "直接影响" }]]), 30);
    expect([...top.values()].map((item) => item.id)).toEqual(["n2"]);
  });
});

describe("市场分析交易日与行业成员", () => {
  it("周末使用上一交易日并给出下一交易日和本月交易日", () => {
    const calendar = ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"];
    const anchor = tradeDateAnchor(new Date("2026-12-06T02:00:00.000Z"), calendar);
    expect(anchor).toMatchObject({
      today: "2026-12-06",
      todayIsTradingDay: false,
      date: "2026-12-04",
      currentTradeDate: "2026-12-04",
      previousDate: "2026-12-03",
      previousTradeDate: "2026-12-03",
      nextTradeDate: "2026-12-07",
      monthTradeDays: calendar,
      previousTradingDay: false,
    });
  });

  it("systemContextOf 输出周末、北京时间、上一交易日和下一交易日", () => {
    const calendar = ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"];
    const text = systemContextOf(calendar, new Date("2026-12-06T01:30:00.000Z"));
    expect(text).toBe("当前时间 2026-12-06 09:30（北京时间），星期日，非交易日，上一交易日 2026-12-04。当前数据对应交易日 2026-12-04，当前数据的上一交易日 2026-12-03，下一交易日 2026-12-07。本月交易日：2026-12-03、2026-12-04、2026-12-07、2026-12-08。");
  });

  it("全市场截面生成一级、二级和三级行业成员并按股票代码去重", async () => {
    const level1 = asSwCode("801080.SI");
    const level2 = asSwCode("801081.SI");
    const level3 = asSwCode("801082.SI");
    const smic: Stock = {
      code: asStockCode("688981.SH"),
      name: "中芯国际",
      swLevel1Code: level1,
      swLevel2Code: level2,
      swLevel3Code: level3,
    };
    const result = await buildAnalysisData({
      now: new Date("2026-12-04T07:30:00.000Z"),
      marketSnapshot: null,
      dapanFlow: [],
      limitUp: [],
      limitDown: [],
      limitBreak: [],
      previousLimitUp: [],
      stockSnapshots: [
        { symkey: "688981.SH", changePct: 2.5, amount: 1000 },
        { symkey: "688981.SH", changePct: 3.5, turnover: 2000 },
      ],
      unlock: [],
      stock: new Map([[smic.code, smic]]),
      sw: new Map([
        [level1, { code: level1, name: "电子", level: 1 }],
        [level2, { code: level2, name: "半导体", level: 2 }],
        [level3, { code: level3, name: "集成电路", level: 3 }],
      ]),
      swToSector: new Map(),
      sectorList: [],
      swMetrics: [],
      swQuotes: [],
      boardRows: [],
      indexCandles: new Map(),
      calendar: ["2026-12-03", "2026-12-04", "2026-12-07"],
    }, async () => "观察成交额");

    for (const code of [level1, level2, level3]) {
      expect(result.rank.get(code)).toEqual([{
        code: smic.code,
        name: "中芯国际",
        changePct: 3.5,
        amount: 2000,
      }]);
    }
    expect(result.data.currentTradeDate).toBe("2026-12-04");
    expect(result.data.nextTradeDate).toBe("2026-12-07");
    expect(result.data.calendar).toContain("当前时间 2026-12-04 15:30（北京时间）");
  });

  it("申万分位从小数比例换算为百分数并保留行情单位", async () => {
    const code = asSwCode("801010.SI");
    const result = await buildAnalysisData({
      now: new Date("2026-12-04T07:30:00.000Z"),
      marketSnapshot: null,
      dapanFlow: [],
      limitUp: [],
      limitDown: [],
      limitBreak: [],
      previousLimitUp: [],
      stockSnapshots: [],
      unlock: [],
      stock: new Map(),
      sw: new Map([[code, { code, name: "农林牧渔", level: 1 }]]),
      swToSector: new Map(),
      sectorList: [{
        name: asSectorName("A股半导体"),
        description: "半导体制造",
        sectorType: "industry",
        market: "CN",
        alias: [],
      }],
      swMetrics: [{
        industryCode: code,
        industryName: "农林牧渔",
        tradeDate: "2026-12-04",
        ttmPe: "53.33",
        ttmPeQuantile: "0.25072",
        pb: "4.71",
        pbQuantile: "0.40889",
        dvRatio: "1.87",
        turnoverRate: "2.22",
        amountCongestion: "0.65",
        amountCongestionQuantile: "0.8",
      }],
      swQuotes: [{
        index_code: code,
        index_name: "农林牧渔",
        trade_date: "2026-12-04",
        change20: "12.5",
        pct_change: "0.94",
        amount_ratio: "15.09",
      }],
      boardRows: [{
        board_name: "A股半导体",
        date: "2026-12-04",
        open: "100",
        high: "110",
        low: "99",
        close: "108",
        turnover: "100000000",
        change_rate: "1.2",
      }],
      indexCandles: new Map(),
      calendar: ["2026-12-03", "2026-12-04", "2026-12-07"],
    }, async () => "观察成交额");

    const metric = result.swMetric.get(code) ?? "";
    expect(metric).toContain("TTM PE 53.33 倍");
    expect(metric).toContain("PE 分位 25.07%");
    expect(metric).toContain("PB 分位 40.89%");
    expect(metric).toContain("换手率 2.22%");
    expect(metric).toContain("拥挤度分位 80%");
    expect(metric).toContain("成交额占比 15.09%");
    expect(metric).toContain("象限 趋势走强低估值");
    expect(result.data.industryQuadrant).toContain("估值分位 25.07%");
    expect(result.boardQuote.get(asSectorName("A股半导体"))).toBe("2026-12-04 开 100 点 高 110 点 低 99 点 收 108 点 成交额 1.00 亿元 涨跌幅 1.2%");
  });
});
