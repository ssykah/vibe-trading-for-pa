import { describe, expect, it } from "vitest";
import { candleLayout } from "../src/client/chart/candle-layout.js";
import { asStockCode, type Candle } from "../src/shared/model.js";

function row(index: number, open: number, close: number, high: number, low: number): Candle {
  return {
    symbol: asStockCode("688981.SH"),
    time: `2026-10-${String(index + 1).padStart(2, "0")}`,
    open,
    high,
    low,
    close,
    changePct: null,
    amount: 1000 + index,
    turnoverRate: 0.01,
  };
}

describe("candleLayout", () => {
  it("最高价在上方，均线从完整周期开始", () => {
    const rows = [
      row(0, 10, 10, 12, 8),
      row(1, 10, 11, 11, 9),
      row(2, 11, 11, 13, 10),
      row(3, 11, 9, 11, 9),
      row(4, 9, 10, 10, 8),
    ];
    const layout = candleLayout(rows, { width: 300, height: 200, padRight: 48, padTop: 8, padBottom: 16 });
    const top = layout.shape.reduce((best, item) => item.wickTop < best.wickTop ? item : best);
    expect(top.wickTop).toBeLessThan(layout.shape[0]?.wickBottom ?? 0);
    expect(layout.ma5.startsWith("M")).toBe(true);
    expect(layout.ma5.split("L").length).toBe(1);
    expect(layout.shape[3]?.trend).toBe("down");
  });
});
