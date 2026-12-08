import { useEffect, useState } from "preact/hooks";
import type { Candle } from "../../shared/model.js";
import { candleLayout } from "./candle-layout.js";

const COLOR = { up: "#D46A78", down: "#4E9E7F", flat: "#8A9BB0" };

export function CandleChart({ candle }: { candle: Candle[] }) {
  const [count, setCount] = useState(60);
  const [hover, setHover] = useState<number | null>(null);
  const [width, setWidth] = useState(360);
  const rows = candle.slice(-count);
  const layout = rows.length === 0 ? null : candleLayout(rows, { width, height: 220, padRight: 56, padTop: 28, padBottom: 18 });
  const active = hover === null ? rows.at(-1) : rows[hover];

  useEffect(() => {
    const element = document.querySelector(".candle-chart");
    if (!element) {
      return;
    }
    const observer = new ResizeObserver(() => setWidth(element.clientWidth));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div class="candle-chart">
      <div class="candle-tools">
        <button type="button" class={count === 20 ? "on" : ""} onClick={() => setCount(20)}>20 日</button>
        <button type="button" class={count === 60 ? "on" : ""} onClick={() => setCount(60)}>60 日</button>
      </div>
      {active ? <p class="candle-read">{active.time} 开 {active.open} 元，高 {active.high} 元，低 {active.low} 元，收 {active.close} 元，涨跌幅 {active.changePct ?? "-"}%</p> : null}
      {layout ? (
        <svg viewBox={`0 0 ${width} 220`} onPointerMove={(event) => {
          const rect = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - rect.left) / rect.width * width;
          const index = layout.shape.reduce((best, item, itemIndex) => Math.abs(item.x - x) < Math.abs((layout.shape[best]?.x ?? 0) - x) ? itemIndex : best, 0);
          setHover(index);
        }}>
          {layout.priceTick.map((tick) => <g key={tick.text}><line x1="0" x2={width - 56} y1={tick.y} y2={tick.y} class="grid" /><text x={width - 4} y={tick.y + 4} text-anchor="end">{tick.text}</text></g>)}
          {layout.shape.map((shape, index) => (
            <g key={rows[index]?.time}>
              <line x1={shape.x} x2={shape.x} y1={shape.wickTop} y2={shape.wickBottom} stroke={COLOR[shape.trend]} />
              <rect x={shape.x - layout.bodyWidth / 2} y={shape.bodyTop} width={layout.bodyWidth} height={shape.bodyHeight} fill={COLOR[shape.trend]} />
              <rect x={shape.x - layout.bodyWidth / 2} y={shape.volumeTop} width={layout.bodyWidth} height={220 - 18 - shape.volumeTop} fill={COLOR[shape.trend]} opacity="0.45" />
            </g>
          ))}
          <path d={layout.ma5} class="ma5" />
          <path d={layout.ma10} class="ma10" />
          <line x1="0" x2={width - 56} y1={layout.last.y} y2={layout.last.y} class="last" />
        </svg>
      ) : <p>没有日 K</p>}
    </div>
  );
}
