import { useId, useState } from "preact/hooks";
import type { JSX } from "preact";
import { area, curveLinear, curveMonotoneX, line } from "d3-shape";
import { scaleLinear, scalePoint } from "d3-scale";
import type { AnswerComponent, WebSource, WireProps } from "../../shared/answer-catalog.js";
import { render_answer } from "./answer-view.js";

export interface CardViewProps<K extends AnswerComponent> {
  props: WireProps[K];
  active: boolean;
  web: WebSource[];
  on_follow_up: (question: string) => void;
  on_expand: (option: { label: string; query: string }) => void;
}

function format_price(value: number | null, unit?: "元" | "点"): string {
  return value === null ? "—" : `${value.toFixed(2)}${unit === undefined ? "" : ` ${unit}`}`;
}

function format_pct(value: number): string {
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function tone_of(value: number): string {
  return value > 0 ? "num up" : value < 0 ? "num down" : "num";
}

function MoverBoard(props: CardViewProps<"MoverBoard">): JSX.Element {
  const board = props.props;
  return (
    <article class="card">
      <header class="card-head">
        <strong>{board.title}</strong>
        <span class="card-meta">{board.asOf}</span>
      </header>
      {board.strong.length > 0 ? (
        <div class="mover-strong">
          {board.strong.map((mover) => (
            <div class="mover-big" key={mover.id}>
              <span class="mover-name">
                {mover.name}
                {mover.limit === null ? null : <span class={mover.limit === "up" ? "tag" : "tag down"}>{mover.limit === "up" ? "涨停" : "跌停"}</span>}
              </span>
              <span class="card-meta">{mover.code}</span>
              <span class="mover-price num">{format_price(mover.price)}</span>
              <span class={tone_of(mover.changePct)}>{format_pct(mover.changePct)}</span>
            </div>
          ))}
        </div>
      ) : null}
      {board.notable.length > 0 ? (
        <ul class="mover-rows">
          {board.notable.map((mover) => (
            <li key={mover.id}>
              <span class="mover-name">{mover.name}</span>
              <span class="card-meta">{mover.code}</span>
              <span class="num">{format_price(mover.price)}</span>
              <span class={tone_of(mover.changePct)}>{format_pct(mover.changePct)}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {board.calm.length > 0 ? (
        <details class="fold">
          <summary>其余 {board.calm.length} 只，涨跌幅在 ±{board.calmBound}% 以内</summary>
          <div class="mover-grid">
            {board.calm.map((mover) => (
              <div class="mover-cell" key={mover.id}>
                <span class="mover-name">{mover.name}</span>
                <span class={tone_of(mover.changePct)}>{format_pct(mover.changePct)}</span>
              </div>
            ))}
          </div>
        </details>
      ) : null}
      {board.missing.length > 0 ? (
        <ul class="mover-missing">
          {board.missing.map((mover) => (
            <li key={mover.id}><span>{mover.name}</span><span>无最新行情</span></li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

const DIRECTION_ICON = { up: "↑", down: "↓", flat: "→" } as const;

function direction_of(value: number | null): "up" | "down" | "flat" {
  return value === null || value === 0 ? "flat" : value > 0 ? "up" : "down";
}

function format_change(value: number | null, unit: "元" | "点"): string {
  return value === null ? "—" : `${value > 0 ? "+" : ""}${value.toFixed(2)} ${unit}`;
}

interface StatProps {
  label: string;
  value: string;
  delta?: string;
  trend?: "up" | "down" | "flat";
  tone?: "default" | "positive" | "negative";
  flat?: boolean;
}

function Stat(props: StatProps): JSX.Element {
  const tone = props.tone === "positive" ? "up" : props.tone === "negative" ? "down" : "";
  const trend = props.trend ?? "flat";
  return (
    <div class="stat-item">
      <dt class="stat-label">{props.label}</dt>
      <dd class={`stat-value num${tone === "" ? "" : ` ${tone}`}${props.flat === true ? " flat" : ""}`}>{props.value}</dd>
      {props.delta === undefined ? null : (
        <dd class={`stat-delta ${trend}`}>
          <span aria-hidden="true">{DIRECTION_ICON[trend]}</span>
          {props.delta}
        </dd>
      )}
    </div>
  );
}

function padded_domain(values: number[]): [number, number] {
  if (values.length === 0) {
    return [0, 1];
  }
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max) {
    const padding = Math.abs(min) * 0.05 || 1;
    return [min - padding, max + padding];
  }
  const padding = (max - min) * 0.08;
  return [min - padding, max + padding];
}

function Sparkline(props: { name: string; values: number[]; direction: number | null }): JSX.Element {
  const gradient_id = `spark-${useId().replaceAll(":", "")}`;
  if (props.values.length === 0) {
    return <div class="sparkline-empty">暂无近期走势</div>;
  }
  const x_scale = scalePoint<number>().domain(props.values.map((_, index) => index)).range([4, 316]);
  const y_scale = scaleLinear().domain(padded_domain(props.values)).range([68, 4]);
  const curve = line<number>()
    .x((_, index) => x_scale(index) ?? 0)
    .y((value) => y_scale(value))
    .curve(curveMonotoneX);
  const fill = area<number>()
    .x((_, index) => x_scale(index) ?? 0)
    .y0(68)
    .y1((value) => y_scale(value))
    .curve(curveMonotoneX);
  const first_value = props.values[0]!;
  const last_index = props.values.length - 1;
  const last_value = props.values[last_index]!;
  return (
    <svg
      class={`sparkline ${direction_of(props.direction)}`}
      viewBox="0 0 320 72"
      role="img"
      aria-label={`${props.name}近 ${props.values.length} 日走势`}
    >
      <defs>
        <linearGradient id={gradient_id} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stop-color="currentColor" stop-opacity="0.28" />
          <stop offset="100%" stop-color="currentColor" stop-opacity="0.02" />
        </linearGradient>
      </defs>
      <line class="sparkline-baseline" x1="4" x2="316" y1={y_scale(first_value)} y2={y_scale(first_value)} />
      <path class="sparkline-area" d={fill(props.values) ?? undefined} fill={`url(#${gradient_id})`} />
      <path class="sparkline-stroke" d={curve(props.values) ?? undefined} />
      <circle class="sparkline-end" cx={x_scale(last_index) ?? 0} cy={y_scale(last_value)} r={2.5} />
    </svg>
  );
}

function StockTicker(props: CardViewProps<"StockTicker">): JSX.Element {
  const quote = props.props;
  const direction_value = quote.changePct ?? quote.change;
  const direction = direction_of(direction_value);
  return (
    <article class="card stock-ticker">
      <header class="card-head stock-heading">
        <strong>{quote.name}</strong>
        <span class="stock-symbol">{quote.symbol}</span>
      </header>
      <div class="stock-price">
        <span class="price num">{format_price(quote.price, quote.priceUnit)}</span>
        <span class={`stock-change ${tone_of(direction_value ?? 0)}`}>
          <span class="stock-direction" aria-hidden="true">{DIRECTION_ICON[direction]}</span>
          <span>{format_change(quote.change, quote.priceUnit)}</span>
          <span>{quote.changePct === null ? "—" : format_pct(quote.changePct)}</span>
        </span>
      </div>
      <Sparkline name={quote.name} values={quote.series} direction={direction_value} />
      <dl class="stock-stats">
        {quote.stats.map((stat) => <Stat label={stat.label} value={stat.value} key={stat.label} />)}
      </dl>
      <footer class="stock-footer">
        <span class="card-meta">{quote.asOf || "行情时间未知"}</span>
        {quote.note ? <div class="stock-note" dangerouslySetInnerHTML={{ __html: render_answer(quote.note, props.web) }} /> : null}
      </footer>
    </article>
  );
}

const BREADTH_KEYS = new Set(["breadthUp", "breadthFlat", "breadthDown"]);

function StatGroup(props: CardViewProps<"StatGroup">): JSX.Element {
  const group = props.props;
  const breadth = group.items.filter((item) => BREADTH_KEYS.has(item.key));
  const rest = group.items.filter((item) => !BREADTH_KEYS.has(item.key));
  return (
    <article class="card stat-group-card">
      <header class="card-head">
        <strong>大盘概况</strong>
        <span class="card-meta">{group.asOf}</span>
      </header>
      {breadth.length === 0 ? null : (
        <dl class="stat-breadth">
          {breadth.map((item) => <Stat {...item} flat={item.key === "breadthFlat"} key={item.key} />)}
        </dl>
      )}
      {rest.length === 0 ? null : (
        <dl class="stat-group">
          {rest.map((item) => <Stat {...item} key={item.key} />)}
        </dl>
      )}
    </article>
  );
}

function DataTable(props: CardViewProps<"DataTable">): JSX.Element {
  const table = props.props;
  const [expanded, set_expanded] = useState(false);
  const title_id = useId();
  const rows = expanded ? table.rows : table.rows.slice(0, 6);
  return (
    <article class="card">
      <div class="table-wrap" role="region" tabIndex={0} aria-labelledby={title_id}>
        <table>
          <caption id={title_id}>{table.title}</caption>
          <thead>
            <tr>{table.columns.map((column) => <th key={column.key} scope="col">{column.label}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={index}>
                {table.columns.map((column) => {
                  const value = row[column.key];
                  if (column.format === "pct") {
                    const number = typeof value === "number" ? value : Number(value);
                    return (
                      <td key={column.key} data-label={column.label} class={Number.isFinite(number) ? tone_of(number) : "num"}>
                        {Number.isFinite(number) ? format_pct(number) : String(value ?? "")}
                      </td>
                    );
                  }
                  if (column.format === "num") {
                    return <td key={column.key} data-label={column.label} class="num">{typeof value === "number" ? value : String(value ?? "")}</td>;
                  }
                  return <td key={column.key} data-label={column.label} dangerouslySetInnerHTML={{ __html: render_answer(String(value ?? ""), props.web) }} />;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.rows.length > 6 ? (
        <button type="button" class="text-button table-more" aria-expanded={expanded} onClick={() => set_expanded(!expanded)}>
          {expanded ? "收起" : `显示全部 ${table.rows.length} 行`}
        </button>
      ) : null}
    </article>
  );
}

const LINE_WIDTH = 720;
const LINE_PAD = { left: 58, right: 24, top: 16, bottom: 34 };

type LineDatum = WireProps["LineChart"]["data"][number];

function LineChart(props: CardViewProps<"LineChart">): JSX.Element {
  const chart = props.props;
  const [hover, set_hover] = useState<string | null>(null);
  const gradient_id = `line-${useId().replaceAll(":", "")}`;
  const height = chart.height ?? 220;
  const right = LINE_WIDTH - LINE_PAD.right;
  const bottom = height - LINE_PAD.bottom;
  const dates = [...new Set(chart.data.map((item) => item.x))].sort();
  const names = [...new Set(chart.data.map((item) => item.series))];
  const has_highlight = chart.highlight !== undefined && names.includes(chart.highlight);
  const series = names.map((name) => {
    const by_date = new Map(chart.data.filter((item) => item.series === name).map((item) => [item.x, item]));
    return {
      name,
      by_date,
      values: dates.flatMap((date) => {
        const item = by_date.get(date);
        return item === undefined ? [] : [item];
      }),
    };
  });
  const single = series.length === 1;
  const only_values = single ? series[0]!.values : [];
  const first_value = only_values[0]?.y ?? 0;
  const last_value = only_values.at(-1)?.y ?? 0;
  const direction = single ? direction_of(last_value - first_value) : "flat";
  const x_scale = scalePoint<string>().domain(dates).range([LINE_PAD.left, right]);
  const y_scale = scaleLinear().domain(padded_domain(chart.data.map((item) => item.y))).nice(4).range([bottom, LINE_PAD.top]);
  const x_of = (date: string): number => x_scale(date) ?? LINE_PAD.left;
  const curve_factory = chart.curve === false ? curveLinear : curveMonotoneX;
  const line_path = line<LineDatum>().x((item) => x_of(item.x)).y((item) => y_scale(item.y)).curve(curve_factory);
  const area_path = area<LineDatum>().x((item) => x_of(item.x)).y0(bottom).y1((item) => y_scale(item.y)).curve(curve_factory);
  const tick_format = y_scale.tickFormat(4, ".2f");
  const y_ticks = y_scale.ticks(4);
  const x_ticks = dates.filter((_, index) => {
    if (dates.length <= 4) {
      return true;
    }
    const last = dates.length - 1;
    return index === 0 || index === last || index === Math.round(last / 3) || index === Math.round(last * 2 / 3);
  });
  const read_date = hover ?? dates.at(-1) ?? "";
  const format_value = (value: number): string => chart.format === "percent"
    ? format_pct(value)
    : `${value.toFixed(2)}${chart.unit === undefined ? "" : ` ${chart.unit}`}`;
  const aria = series.length === 0 ? "暂无走势数据" : series.map((item) => {
    const first = item.values[0];
    const last = item.values.at(-1);
    if (!first || !last) {
      return `${item.name} 没有数据`;
    }
    const change = chart.format === "percent" ? last.y - first.y : first.y === 0 ? null : (last.y / first.y - 1) * 100;
    const suffix = change === null ? "" : `，区间涨跌 ${format_pct(change)}`;
    return `${item.name} 从 ${format_value(first.y)} 到 ${format_value(last.y)}${suffix}`;
  }).join("；");
  const on_move = (event: JSX.TargetedPointerEvent<SVGSVGElement>): void => {
    if (dates.length === 0) {
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) {
      return;
    }
    const pointer_x = (event.clientX - rect.left) / rect.width * LINE_WIDTH;
    const ratio = Math.min(1, Math.max(0, (pointer_x - LINE_PAD.left) / (right - LINE_PAD.left)));
    const target = LINE_PAD.left + ratio * (right - LINE_PAD.left);
    let nearest = dates[0]!;
    for (const date of dates) {
      if (Math.abs(x_of(date) - target) < Math.abs(x_of(nearest) - target)) {
        nearest = date;
      }
    }
    set_hover(nearest);
  };
  return (
    <article class={`card line-chart-card ${single ? `single ${direction}` : "multiple"}`}>
      <header class="card-head">
        <strong>{chart.title}</strong>
        <span class="card-meta">{chart.subtitle ?? (chart.format === "percent" ? "区间涨跌幅" : chart.unit ?? "数值")}</span>
      </header>
      {names.length === 0 ? null : (
        <ul class="line-legend" aria-label="走势图例">
          {series.map((item, index) => (
            <li class={chart.highlight === item.name ? "highlighted" : ""} data-index={index} key={item.name}>
              <span class="legend-swatch" aria-hidden="true" />
              <span>{item.name}</span>
            </li>
          ))}
        </ul>
      )}
      <figure class="line-chart">
        <figcaption class="line-read">
          <span>{read_date || "暂无数据"}</span>
          {series.map((item, index) => {
            const value = item.by_date.get(read_date)?.y;
            return value === undefined ? null : (
              <span class={`line-read-item num ${single ? direction : ""}`} data-index={index} key={item.name}>
                {item.name} {format_value(value)}
              </span>
            );
          })}
        </figcaption>
        {chart.data.length === 0 ? <p class="line-empty">暂无走势数据</p> : null}
        <svg
          class={`line-chart-svg ${single ? `single ${direction}` : "multiple"}`}
          viewBox={`0 0 ${LINE_WIDTH} ${height}`}
          style={{ height: `${height}px` }}
          role="img"
          aria-label={aria}
          data-has-highlight={has_highlight ? "true" : "false"}
          onPointerMove={on_move}
          onPointerDown={on_move}
          onPointerLeave={() => set_hover(null)}
        >
          <defs>
            <linearGradient id={gradient_id} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color="currentColor" stop-opacity="0.24" />
              <stop offset="100%" stop-color="currentColor" stop-opacity="0.02" />
            </linearGradient>
          </defs>
          {y_ticks.map((tick) => {
            const y = y_scale(tick);
            return (
              <g key={tick}>
                <line class="line-grid" x1={LINE_PAD.left} x2={right} y1={y} y2={y} />
                <text class="line-axis-text line-y-tick" x={LINE_PAD.left - 8} y={y + 3} text-anchor="end">
                  {tick_format(tick)}{chart.format === "percent" ? "%" : ""}
                </text>
              </g>
            );
          })}
          {x_ticks.map((date) => (
            <text class="line-axis-text line-x-tick" x={x_of(date)} y={height - 10} text-anchor="middle" key={date}>
              {date.slice(5)}
            </text>
          ))}
          {single ? <path class="line-area" d={area_path(only_values) ?? undefined} fill={`url(#${gradient_id})`} /> : null}
          {series.map((item, index) => {
            const last = item.values.at(-1);
            return (
              <g class={chart.highlight === item.name ? "line-series highlighted" : "line-series"} key={item.name}>
                <path class="line-stroke" data-index={index} d={line_path(item.values) ?? undefined} />
                {last ? <circle class="line-end" data-index={index} cx={x_of(last.x)} cy={y_scale(last.y)} r={3} /> : null}
              </g>
            );
          })}
          {hover === null ? null : (
            <g>
              <line class="line-cursor" x1={x_of(read_date)} x2={x_of(read_date)} y1={LINE_PAD.top} y2={bottom} />
              {series.map((item, index) => {
                const current = item.by_date.get(read_date);
                return current ? <circle class="line-hover-dot" data-index={index} cx={x_of(current.x)} cy={y_scale(current.y)} r={3.5} key={item.name} /> : null;
              })}
            </g>
          )}
        </svg>
      </figure>
    </article>
  );
}

function NewsList(props: CardViewProps<"NewsList">): JSX.Element {
  const list = props.props;
  const head = list.items.slice(0, 3);
  const rest = list.items.slice(3);
  const render_item = (item: WireProps["NewsList"]["items"][number]): JSX.Element => (
    <li class="news-item" key={item.id}>
      <button type="button" class="news-title" data-node={item.id}>
        {item.score >= 80 ? <span class="tag">重要</span> : null}
        <span>{item.title}</span>
      </button>
      <div class="news-meta">
        <span>{item.source}</span>
        <span>{item.publishedAt}</span>
        <span>评分 {item.score} 分</span>
        <a class="news-link" href={item.url} target="_blank" rel="noopener">原文</a>
      </div>
      {item.take ? <div class="news-take" dangerouslySetInnerHTML={{ __html: render_answer(item.take, props.web) }} /> : null}
    </li>
  );
  return (
    <article class="card">
      <header class="card-head"><strong>{list.title}</strong></header>
      <ul class="news-list">{head.map(render_item)}</ul>
      {rest.length > 0 ? (
        <details class="fold">
          <summary>其余 {rest.length} 条</summary>
          <ul class="news-list">{rest.map(render_item)}</ul>
        </details>
      ) : null}
    </article>
  );
}

function InsightCard(props: CardViewProps<"InsightCard">): JSX.Element {
  const insight = props.props;
  return (
    <article class={`card insight ${insight.level}`}>
      <h3 class="insight-title">
        {insight.level === "major" ? <span class="tag">重要</span> : null}
        {insight.title}
      </h3>
      {insight.text ? <div class="insight-text" dangerouslySetInnerHTML={{ __html: render_answer(insight.text, props.web) }} /> : null}
    </article>
  );
}

function ExpandChoice(props: CardViewProps<"ExpandChoice">): JSX.Element {
  const choice = props.props;
  const [selected, set_selected] = useState<number | null>(null);
  const group = useId();
  const option = selected === null ? null : choice.options[selected] ?? null;
  return (
    <article class={props.active ? "card expand" : "card expand inactive"}>
      <header class="card-head"><strong>{choice.intro}</strong></header>
      <div class="expand-options" role="radiogroup" aria-label={choice.intro}>
        {choice.options.map((item, index) => (
          <label class="expand-option" key={item.label}>
            <input
              type="radio"
              name={group}
              checked={selected === index}
              disabled={!props.active}
              onChange={() => set_selected(index)}
            />
            <span>{item.label}</span>
          </label>
        ))}
      </div>
      {option === null ? null : (
        <button type="button" class="button primary expand-start" disabled={!props.active} onClick={() => props.on_expand(option)}>
          开始分析
        </button>
      )}
    </article>
  );
}

function FollowUp(props: CardViewProps<"FollowUp">): JSX.Element {
  const follow = props.props;
  return (
    <article class="card follow">
      <header class="card-head"><strong>继续问</strong></header>
      <div class="follow-list">
        {follow.items.map((item) => (
          <button type="button" class="follow-pill" key={item} disabled={!props.active} onClick={() => props.on_follow_up(item)}>
            {item}
          </button>
        ))}
      </div>
    </article>
  );
}

/**
 * 九个回答组件的渲染器表
 *
 * 每个渲染器接收线路参数、是否可交互、本轮联网资料与两个引导回调。
 * 缺少任一组件时类型检查失败。
 */
export const CARD_VIEW: { [K in AnswerComponent]: (props: CardViewProps<K>) => JSX.Element } = {
  MoverBoard,
  StockTicker,
  StatGroup,
  DataTable,
  LineChart,
  NewsList,
  InsightCard,
  ExpandChoice,
  FollowUp,
};
