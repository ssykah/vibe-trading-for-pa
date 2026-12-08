import type { Candle } from "../../shared/model.js";

export interface CandleBox {
  width: number;
  height: number;
  padRight: number;
  padTop: number;
  padBottom: number;
}

export interface CandleShape {
  x: number;
  bodyTop: number;
  bodyHeight: number;
  wickTop: number;
  wickBottom: number;
  volumeTop: number;
  trend: "up" | "down" | "flat";
}

export interface CandleLayout {
  bodyWidth: number;
  shape: CandleShape[];
  ma5: string;
  ma10: string;
  priceTick: { y: number; text: string }[];
  dateTick: { x: number; text: string }[];
  last: { y: number; text: string; trend: "up" | "down" | "flat" };
}

function trendOf(row: Candle, previous: number | null): CandleShape["trend"] {
  if (row.close > row.open) {
    return "up";
  }
  if (row.close < row.open) {
    return "down";
  }
  if (previous === null || row.close === previous) {
    return "flat";
  }
  return row.close > previous ? "up" : "down";
}

function average(row: Candle[], end: number, period: number): number | null {
  if (end + 1 < period) {
    return null;
  }
  const slice = row.slice(end + 1 - period, end + 1);
  return slice.reduce((sum, item) => sum + item.close, 0) / period;
}

function niceStep(span: number): number {
  const raw = span / 4;
  const power = 10 ** Math.floor(Math.log10(raw));
  const base = [1, 2, 5, 10].find((item) => item * power >= raw) ?? 10;
  return base * power;
}

/**
 * 计算日 K 图的 SVG 坐标
 *
 * :param row: 按时间升序的日 K。
 * :param box: 画布尺寸与边距。
 * :return: 每根 K 线、均线路径、刻度和最新价位置。
 */
export function candleLayout(row: Candle[], box: CandleBox): CandleLayout {
  const plotBottom = box.height * 0.78;
  const volumeTop = plotBottom + 6;
  const volumeHeight = box.height - box.padBottom - volumeTop;
  const innerWidth = box.width - box.padRight;
  const high = Math.max(...row.map((item) => item.high));
  const low = Math.min(...row.map((item) => item.low));
  const pad = (high - low) * 0.06 || 1;
  const max = high + pad;
  const min = low - pad;
  const yOf = (price: number) => box.padTop + (max - price) / (max - min) * (plotBottom - box.padTop);
  const gap = innerWidth / Math.max(row.length, 1);
  const bodyWidth = Math.max(1, gap * 0.64);
  const maxAmount = Math.max(...row.map((item) => item.amount ?? 0), 1);
  let previous: number | null = null;
  const shape = row.map((item, index) => {
    const trend = trendOf(item, previous);
    previous = item.close;
    const top = yOf(Math.max(item.open, item.close));
    const bottom = yOf(Math.min(item.open, item.close));
    return {
      x: gap * index + gap / 2,
      bodyTop: top,
      bodyHeight: Math.max(1, bottom - top),
      wickTop: yOf(item.high),
      wickBottom: yOf(item.low),
      volumeTop: box.height - box.padBottom - ((item.amount ?? 0) / maxAmount) * volumeHeight,
      trend,
    };
  });
  const pathOf = (period: number) => {
    const points = row.flatMap((item, index) => {
      const value = average(row, index, period);
      return value === null ? [] : [`${shape[index]?.x ?? 0},${yOf(value)}`];
    });
    return points.length === 0 ? "" : `M ${points.join(" L ")}`;
  };
  const step = niceStep(max - min);
  const priceTick = [0, 1, 2, 3].map((index) => {
    const price = Math.ceil(min / step) * step + index * step;
    return { y: yOf(price), text: price.toFixed(2) };
  }).filter((item) => item.y >= box.padTop && item.y <= plotBottom);
  const dateTick = [0, 0.25, 0.5, 0.75, 1].flatMap((ratio) => {
    const index = Math.min(row.length - 1, Math.round((row.length - 1) * ratio));
    const item = row[index];
    const point = shape[index];
    return item && point ? [{ x: point.x, text: item.time.slice(5) }] : [];
  });
  const lastRow = row.at(-1);
  const lastShape = shape.at(-1);
  return {
    bodyWidth,
    shape,
    ma5: pathOf(5),
    ma10: pathOf(10),
    priceTick,
    dateTick,
    last: {
      y: lastRow ? yOf(lastRow.close) : 0,
      text: lastRow ? lastRow.close.toFixed(2) : "",
      trend: lastShape?.trend ?? "flat",
    },
  };
}
