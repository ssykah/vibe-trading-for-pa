import { describe, expect, it } from "vitest";
import { buildAnalysisData, systemContextOf, tradeDateAnchor, trading_session_of } from "../src/server/analysis.js";
import { chunk, filter_recent_news, merge_sector_candidate, mergeGlobalNews, rank_sector_news, rankGlobalNews, sector_score_item, topNewsForDraft, type SectorDraft } from "../src/server/pipeline.js";
import { score_news_input } from "../src/server/llm.js";
import { answerPrompt } from "../src/server/prompt/answer.js";
import { SCORE_PROMPT } from "../src/server/prompt/score.js";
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
    searchIntent: [{ query: `${name}核心矛盾的事实变化`, where: "供需" }],
    fact: [],
    insight: [],
    candidate: selected.map((item) => ({
      news: item,
      searchIntent: [{ query: `${name}核心矛盾的事实变化`, where: "供需" }],
    })),
    selected,
  };
}

describe("动态新闻筛选", () => {
  it("08:59 使用过去 8 小时并包含窗口起点和当前时刻", () => {
    const now = new Date("2026-12-07T00:59:00.000Z");
    const result = filter_recent_news([
      news("old", "https://example.test/old", "窗口前", "2026-12-07T00:58:59.999+08:00"),
      news("start", "https://example.test/start", "开始边界", "2026-12-07T00:59:00+08:00"),
      news("end", "https://example.test/end", "当前时刻", "2026-12-07T08:59:00"),
      news("future", "https://example.test/future", "未来新闻", "2026-12-07T08:59:00.001+08:00"),
      news("invalid", "https://example.test/invalid", "无效时间", "invalid"),
      news("missing", "https://example.test/missing", "缺失时间", ""),
      news("no-url", "   ", "空白链接", "2026-12-07T08:00:00+08:00"),
    ], now);
    expect(result.map((item) => item.id)).toEqual(["end", "start"]);
  });

  it("09:00 起使用过去 3 小时并包含窗口起点和当前时刻", () => {
    const now = new Date("2026-12-07T01:00:00.000Z");
    const result = filter_recent_news([
      news("old", "https://example.test/old", "窗口前", "2026-12-07T05:59:59.999+08:00"),
      news("start", "https://example.test/start", "开始边界", "2026-12-07T06:00:00+08:00"),
      news("end", "https://example.test/end", "当前时刻", "2026-12-07T09:00:00+08:00"),
    ], now);
    expect(result.map((item) => item.id)).toEqual(["end", "start"]);
  });

  it("空标题使用正文 trim 后的前 50 个字并保留原始正文", () => {
    const summary = `  ${"正".repeat(60)}  `;
    const item = {
      ...news("fallback", "https://example.test/fallback", "   ", "2026-12-07T08:00:00+08:00"),
      summary,
    };
    const result = filter_recent_news([item], new Date("2026-12-07T01:00:00.000Z"));
    expect(result[0].title).toBe("正".repeat(50));
    expect(result[0].summary).toBe(summary);
  });

  it("标题和正文都为空时仍保留有效链接新闻", () => {
    const item = { ...news("empty", "https://example.test/empty", "", "2026-12-07T08:00:00+08:00"), summary: "   " };
    const result = filter_recent_news([item], new Date("2026-12-07T01:00:00.000Z"));
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ id: "empty", title: "", summary: "   " });
  });

  it("按发布时间倒序排列并保留重复链接的较新版本", () => {
    const result = filter_recent_news([
      news("older", " https://example.test/shared ", "旧版本", "2026-12-07T07:00:00+08:00"),
      news("newer", "https://example.test/shared", "新版本", "2026-12-07T08:00:00+08:00"),
      news("other", "https://example.test/other", "其他新闻", "2026-12-07T07:30:00+08:00"),
    ], new Date("2026-12-07T01:00:00.000Z"));
    expect(result.map((item) => item.id)).toEqual(["newer", "other"]);
    expect(result[0].url).toBe("https://example.test/shared");
  });

  it("空列表和全部无效的新闻都返回空列表", () => {
    const now = new Date("2026-12-07T01:00:00.000Z");
    expect(filter_recent_news([], now)).toEqual([]);
    expect(filter_recent_news([
      news("invalid", "https://example.test/invalid", "无效时间", "invalid"),
      news("no-url", "", "无链接", "2026-12-07T08:00:00+08:00"),
    ], now)).toEqual([]);
  });
});

describe("搜索意图候选合并", () => {
  const now = new Date("2026-12-07T01:00:00.000Z");

  it("每条搜索意图独立筛选后最多保留 5 条", () => {
    const result = merge_sector_candidate([{
      searchIntent: { query: "产能变化", where: "公司公告" },
      news: Array.from({ length: 7 }, (_, index) => news(
        `n${index}`,
        `https://example.test/${index}`,
        `新闻${index}`,
        `2026-12-07T08:0${index}:00+08:00`,
      )),
    }], now, 5, 40);
    expect(result).toHaveLength(5);
    expect(result.map((item) => item.news.id)).toEqual(["n6", "n5", "n4", "n3", "n2"]);
  });

  it("8 条搜索意图合并去重后最多保留 40 条", () => {
    const result = merge_sector_candidate(Array.from({ length: 8 }, (_, intentIndex) => ({
      searchIntent: { query: `意图${intentIndex}`, where: "事实证据" },
      news: Array.from({ length: 6 }, (_, newsIndex) => news(
        `${intentIndex}-${newsIndex}`,
        `https://example.test/${intentIndex}-${newsIndex}`,
        `新闻${intentIndex}-${newsIndex}`,
        "2026-12-07T08:00:00+08:00",
      )),
    })), now, 5, 40);
    expect(result).toHaveLength(40);
    expect(new Set(result.map((item) => item.news.url)).size).toBe(40);
  });

  it("同一新闻被多条搜索意图命中时保留全部关联", () => {
    const shared = news("shared", "https://example.test/shared", "共同新闻", "2026-12-07T08:00:00+08:00");
    const first = { query: "产能变化", where: "公司公告" };
    const second = { query: "订单变化", where: "投资者关系" };
    const result = merge_sector_candidate([
      { searchIntent: first, news: [shared] },
      { searchIntent: second, news: [{ ...shared, id: "duplicate" }] },
    ], now, 5, 40);
    expect(result).toHaveLength(1);
    expect(result[0].searchIntent).toEqual([first, second]);
  });
});

describe("两阶段标题打分", () => {
  it("评分维度仅包含相关度 60 分和影响程度 40 分", () => {
    expect(SCORE_PROMPT).toContain("| 与核心矛盾的相关度 | 60 |");
    expect(SCORE_PROMPT).toContain("| 影响程度 | 40 |");
    expect(SCORE_PROMPT).not.toContain("时效和新颖度");
    expect(SCORE_PROMPT).not.toContain("来源权威度");
  });

  it("模型输入仅含编号、标题和新闻实际关联的搜索意图", () => {
    const searchIntent = [{ query: "晶圆代工产能变化", where: "公司公告" }];
    const item = sector_score_item(asSectorName("A股半导体"), {
      news: news("n1", "https://example.test/a", "晶圆代工报价上调"),
      searchIntent,
    });
    expect(item).toEqual({
      id: "url:https://example.test/a",
      title: "晶圆代工报价上调",
      sectors: [{ name: "A股半导体", searchIntent }],
    });
    expect(score_news_input([item])).toEqual({
      news: [{
        id: "1",
        title: "晶圆代工报价上调",
        sectors: [{ name: "A股半导体", searchIntent }],
      }],
    });
  });

  it("40 条候选按每 10 条一批形成 4 批", () => {
    const items = Array.from({ length: 40 }, (_, index) => index);
    const batchList = chunk(items, 10);
    expect(batchList.map((batch) => batch.length)).toEqual([10, 10, 10, 10]);
    expect(batchList.flat()).toEqual(items);
  });

  it("板块按分数保留前 3 条", () => {
    const candidate = Array.from({ length: 5 }, (_, index) => ({
      news: news(`n${index}`, `https://example.test/${index}`, `新闻${index}`),
      searchIntent: [],
    }));
    const scoreByKey = new Map(candidate.map((item, index) => [
      `url:${item.news.url}`,
      { score: [80, 95, 90, 85, 100][index], reason: "测试" },
    ]));
    const selected = rank_sector_news(candidate, scoreByKey, 3);
    expect(selected.map((item) => item.id)).toEqual(["n4", "n1", "n2"]);
  });

  it("板块同分时依次按发布时间和新闻键排序", () => {
    const older = news("older", "https://example.test/z", "较旧", "2026-12-03T08:00:00+08:00");
    const newerB = news("newer-b", "https://example.test/b", "较新乙", "2026-12-03T09:00:00+08:00");
    const newerA = news("newer-a", "https://example.test/a", "较新甲", "2026-12-03T09:00:00+08:00");
    const candidate = [older, newerB, newerA].map((item) => ({ news: item, searchIntent: [] }));
    const scoreByKey = new Map(candidate.map((item) => [
      `url:${item.news.url}`,
      { score: 90, reason: "测试" },
    ]));
    const selected = rank_sector_news(candidate, scoreByKey, 3);
    expect(selected.map((item) => item.id)).toEqual(["newer-a", "newer-b", "older"]);
  });

  it("空候选形成空批次和空筛选结果", () => {
    expect(chunk([], 10)).toEqual([]);
    expect(rank_sector_news([], new Map(), 3)).toEqual([]);
    expect(mergeGlobalNews([]).size).toBe(0);
    expect(rankGlobalNews(new Map(), new Map(), 30).size).toBe(0);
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

  it("全局评分上下文保留新闻实际关联的搜索意图", () => {
    const shared = news("n1", "https://example.test/a", "共同新闻");
    const target = draft("板块甲", [shared]);
    const searchIntent = [{ query: "实际命中意图", where: "公司公告" }];
    target.searchIntent = Array.from({ length: 8 }, (_, index) => ({
      query: `板块全部意图${index}`,
      where: "不相关上下文",
    }));
    target.candidate = [{ news: shared, searchIntent }];
    const merged = mergeGlobalNews([target]);
    const entry = [...merged.values()][0];
    expect(entry.sectors.get(asSectorName("板块甲"))).toEqual(searchIntent);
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

  it("合并全部板块前 3 条后按分数保留全局前 30 条", () => {
    const draftList = Array.from({ length: 12 }, (_, sectorIndex) => draft(
      `板块${sectorIndex}`,
      Array.from({ length: 3 }, (_, newsIndex) => {
        const index = sectorIndex * 3 + newsIndex;
        return news(`n${index}`, `https://example.test/${index}`, `新闻${index}`);
      }),
    ));
    const selected = draftList.flatMap((item) => item.selected);
    const merged = mergeGlobalNews(draftList);
    expect(merged.size).toBe(36);
    const scoreByKey = new Map(selected.map((item, index) => [`url:${item.url}`, { score: index, reason: "测试" }]));
    const top = rankGlobalNews(merged, scoreByKey, 30);
    expect(top.size).toBe(30);
    const scores = [...top.values()].map((item) => item.score);
    expect(Math.max(...scores)).toBe(35);
    expect(Math.min(...scores)).toBe(6);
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

describe("问答时间规则", () => {
  it("要求回答前读取 systemContext 并按交易时段选择数据", () => {
    const prompt = answerPrompt("ask", "组件签名", 0);
    expect(prompt).toContain("回答前先读取 systemContext 中的当前北京时间、是否交易日、交易时段和数据口径，再选择上下文数据");
    expect(prompt).toContain("盘前忽略当日尚未产生的零值和占位数据，使用上一交易日数据");
    expect(prompt).toContain("午间休市使用当日上午已经产生的数据");
    expect(prompt).toContain("收盘后使用当日收盘数据");
    expect(prompt).toContain("非交易日使用最近交易日收盘数据");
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
      previousTradingDay: true,
    });
  });

  it("systemContextOf 输出非交易日、北京时间、最近交易日和数据口径", () => {
    const calendar = ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"];
    const text = systemContextOf(calendar, new Date("2026-12-06T01:30:00.000Z"));
    expect(text).toBe("当前时间 2026-12-06 09:30（北京时间），时区 Asia/Shanghai，星期日，是否交易日：否，交易时段：非交易日。数据口径：使用最近交易日 2026-12-04 的收盘数据。当前数据对应交易日 2026-12-04，当前数据的上一交易日 2026-12-03，下一交易日 2026-12-07。本月交易日：2026-12-03、2026-12-04、2026-12-07、2026-12-08。");
  });

  it.each([
    {
      name: "08:59 盘前使用上一交易日并忽略当日零值",
      now: "2026-12-07T00:59:00.000Z",
      clock: "2026-12-07 08:59",
      kind: "pre_market",
      label: "盘前",
      dataDate: "2026-12-04",
      dataPolicy: "忽略当日尚未产生的零值和占位数据，使用上一交易日 2026-12-04 的收盘数据",
    },
    {
      name: "09:05 盘前使用上一交易日并忽略占位数据",
      now: "2026-12-07T01:05:00.000Z",
      clock: "2026-12-07 09:05",
      kind: "pre_market",
      label: "盘前",
      dataDate: "2026-12-04",
      dataPolicy: "忽略当日尚未产生的零值和占位数据，使用上一交易日 2026-12-04 的收盘数据",
    },
    {
      name: "09:30 进入上午盘中",
      now: "2026-12-07T01:30:00.000Z",
      clock: "2026-12-07 09:30",
      kind: "morning_session",
      label: "上午盘中",
      dataDate: "2026-12-07",
      dataPolicy: "使用当日 2026-12-07 实时数据，数据时刻 2026-12-07 09:30（北京时间）",
    },
    {
      name: "11:30 进入午间休市",
      now: "2026-12-07T03:30:00.000Z",
      clock: "2026-12-07 11:30",
      kind: "lunch_break",
      label: "午间休市",
      dataDate: "2026-12-07",
      dataPolicy: "使用当日 2026-12-07 上午已经产生的数据，数据截至 11:30（北京时间）",
    },
    {
      name: "13:00 进入下午盘中",
      now: "2026-12-07T05:00:00.000Z",
      clock: "2026-12-07 13:00",
      kind: "afternoon_session",
      label: "下午盘中",
      dataDate: "2026-12-07",
      dataPolicy: "使用当日 2026-12-07 实时数据，数据时刻 2026-12-07 13:00（北京时间）",
    },
    {
      name: "15:00 进入收盘后",
      now: "2026-12-07T07:00:00.000Z",
      clock: "2026-12-07 15:00",
      kind: "post_market",
      label: "收盘后",
      dataDate: "2026-12-07",
      dataPolicy: "使用当日 2026-12-07 收盘数据",
    },
  ])("$name", ({ now, clock, kind, label, dataDate: data_date, dataPolicy: data_policy }) => {
    const calendar = ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"];
    const current = new Date(now);
    expect(trading_session_of(current, calendar)).toEqual({ kind, label, dataDate: data_date, dataPolicy: data_policy });
    const text = systemContextOf(calendar, current);
    expect(text).toContain(`当前时间 ${clock}（北京时间），时区 Asia/Shanghai，星期一，是否交易日：是，交易时段：${label}。`);
    expect(text).toContain(`数据口径：${data_policy}。`);
    expect(text).toContain(`当前数据对应交易日 ${data_date}`);
  });

  it("UTC 日期尚未进入次日时仍按北京时间次日确定盘前锚点", () => {
    const calendar = ["2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"];
    const current = new Date("2026-12-07T16:00:00.000Z");
    expect(trading_session_of(current, calendar)).toMatchObject({
      kind: "pre_market",
      dataDate: "2026-12-07",
    });
    expect(systemContextOf(calendar, current)).toContain("当前时间 2026-12-08 00:00（北京时间），时区 Asia/Shanghai，星期二");
  });

  it("交易日历无法确定实际交易日时直接抛出错误", () => {
    expect(() => systemContextOf([], new Date("2026-12-07T01:05:00.000Z"))).toThrow("交易日历无法确定");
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
    }, async (text) => {
      expect(text.calendar).toBe(systemContextOf(["2026-12-03", "2026-12-04", "2026-12-07"], new Date("2026-12-04T07:30:00.000Z")));
      return "观察成交额";
    });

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
