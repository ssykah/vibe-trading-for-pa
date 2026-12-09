import { describe, expect, it } from "vitest";
import { mergeIndexCandle } from "../src/server/quote.js";
import { beijing_date_of } from "../src/server/source/ftshare.js";
import { asStockCode, type Candle } from "../src/shared/model.js";

function candle(time: string, close: number, changePct: number | null = null): Candle {
  return {
    symbol: asStockCode("000300.SH"),
    time,
    open: close - 1,
    high: close + 1,
    low: close - 2,
    close,
    changePct,
    amount: 1000,
    turnoverRate: null,
  };
}

describe("北京时间日期", () => {
  it("UTC 16:00 进入北京时间次日", () => {
    expect(beijing_date_of(new Date("2026-12-07T16:00:00.000Z"))).toBe("2026-12-08");
  });

  it("UTC 16:00 前仍使用北京时间当日", () => {
    expect(beijing_date_of(new Date("2026-12-07T15:59:59.000Z"))).toBe("2026-12-07");
  });
});

describe("指数实时日 K 合并", () => {
  it("追加当前交易日并根据前一交易日收盘价计算涨跌幅", () => {
    const history = [candle("2026-12-07", 100, 1.5)];
    const realtime = [candle("2026-12-08", 102)];

    const result = mergeIndexCandle(history, realtime);

    expect(result.map((row) => row.time)).toEqual(["2026-12-07", "2026-12-08"]);
    expect(result[1]?.changePct).toBe(2);
    expect(history[0]?.changePct).toBe(1.5);
  });

  it("实时记录替换同一交易日并保留完整历史", () => {
    const history = [
      candle("2026-12-04", 98, -2),
      candle("2026-12-07", 100, 2.04),
      candle("2026-12-08", 101, 1),
    ];
    const realtime = [candle("2026-12-08", 103)];

    const result = mergeIndexCandle(history, realtime);

    expect(result).toHaveLength(3);
    expect(result.at(-1)).toMatchObject({ time: "2026-12-08", close: 103, changePct: 3 });
  });

  it("实时接口成功但当日无行情时保留历史日 K", () => {
    const history = [candle("2026-12-07", 100, 1.5)];

    expect(mergeIndexCandle(history, [])).toEqual(history);
  });
});
