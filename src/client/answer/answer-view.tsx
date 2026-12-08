import DOMPurify from "dompurify";
import { Marked } from "marked";
import type { JSX } from "preact";
import { layoutOf, type AnswerPart, type AnswerZone, type WebSource, type WireCard } from "../../shared/answer-catalog.js";
import { merged } from "../state/store.js";
import { CARD_VIEW } from "./card-view.js";

export type ChatMessageState = "streaming" | "done" | "stopped" | "error";

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  state: ChatMessageState;
  elapsed_ms: number;
  error: string;
  parts: AnswerPart[];
  raw: string;
  web: WebSource[];
}

const CLUE_PATTERN = /^\[\[([a-z]+:[^\]]+)\]\]/;
const SIGNED_PERCENT = /([+-]\d+(?:\.\d+)?%)/g;

function escape_html(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

// 当前正在解析的消息所携带的联网资料，供 [[web:序号]] 胶囊取标题与链接
let current_web: WebSource[] = [];

// 回答正文渲染器：把 [[节点编号]] 变成线索胶囊，其余内容按 Markdown 输出
const answer_markdown = new Marked({ gfm: true, breaks: true });
answer_markdown.use({
  extensions: [
    {
      name: "clue",
      level: "inline",
      start(source: string): number {
        return source.indexOf("[[");
      },
      tokenizer(source: string) {
        const matched = CLUE_PATTERN.exec(source);
        if (!matched) {
          return undefined;
        }
        return { type: "clue", raw: matched[0], id: matched[1] };
      },
      renderer(token) {
        const id = String(token.id);
        if (id.startsWith("web:")) {
          const source = current_web.find((item) => item.id === id);
          if (!source) {
            return escape_html(String(token.raw));
          }
          return `<a class="pill web" href="${escape_html(source.url)}" target="_blank" rel="noopener">${escape_html(source.title.slice(0, 12))}</a>`;
        }
        const node = merged.value?.node.find((item) => item.id === id);
        if (!node) {
          return escape_html(String(token.raw));
        }
        const kind = node.body.kind;
        return `<button type="button" class="pill" data-node="${escape_html(id)}" data-kind="${kind}"><i class="dot" data-kind="${kind}"></i>${escape_html(node.label.slice(0, 10))}</button>`;
      },
    },
  ],
  hooks: {
    // 带正负号的百分比按涨跌着色，颜色之外保留符号
    postprocess(html: string): string {
      return html.replace(SIGNED_PERCENT, (matched) => `<span class="${matched.startsWith("-") ? "num down" : "num up"}">${matched}</span>`);
    },
  },
});

/**
 * 把回答正文渲染成可安全插入页面的 HTML
 *
 * :param content: 模型输出的 Markdown 原文，其中的 [[节点编号]] 会变成线索胶囊。
 * :param web: 本轮联网资料，用于把 [[web:序号]] 渲染成外链胶囊。
 * :return: 经过 DOMPurify 清洗的 HTML 字符串。
 */
export function render_answer(content: string, web: WebSource[] = []): string {
  // marked 实例是模块级单例，parse 同步执行，这里在解析前设置本轮联网资料、解析后清空。
  current_web = web;
  try {
    const html = answer_markdown.parse(content, { async: false });
    return DOMPurify.sanitize(html, { ADD_ATTR: ["data-node", "data-kind", "target", "rel"] });
  } finally {
    current_web = [];
  }
}

const ZONE_ORDER: ("lead" | AnswerZone)[] = ["lead", "evidence", "conclusion", "guide"];

function CardPart(props: {
  card: WireCard;
  active: boolean;
  web: WebSource[];
  on_follow_up: (question: string) => void;
  on_expand: (option: { label: string; query: string }) => void;
}): JSX.Element {
  const common = {
    active: props.active,
    web: props.web,
    on_follow_up: props.on_follow_up,
    on_expand: props.on_expand,
  };
  switch (props.card.component) {
    case "MoverBoard":
      return <CARD_VIEW.MoverBoard props={props.card.props} {...common} />;
    case "StockTicker":
      return <CARD_VIEW.StockTicker props={props.card.props} {...common} />;
    case "StatGroup":
      return <CARD_VIEW.StatGroup props={props.card.props} {...common} />;
    case "DataTable":
      return <CARD_VIEW.DataTable props={props.card.props} {...common} />;
    case "LineChart":
      return <CARD_VIEW.LineChart props={props.card.props} {...common} />;
    case "NewsList":
      return <CARD_VIEW.NewsList props={props.card.props} {...common} />;
    case "InsightCard":
      return <CARD_VIEW.InsightCard props={props.card.props} {...common} />;
    case "ExpandChoice":
      return <CARD_VIEW.ExpandChoice props={props.card.props} {...common} />;
    case "FollowUp":
      return <CARD_VIEW.FollowUp props={props.card.props} {...common} />;
  }
}

/**
 * 按引言、论据、结论、引导四个区域渲染一条助手回答
 *
 * 文本部件与卡片内文本使用 render_answer 渲染，卡片部件交给 CARD_VIEW。
 * 只有引导区的卡片可交互，其余区域传入 active=false 与空回调。
 *
 * :param message: 助手消息，含回答部件与联网资料。
 * :param active: 是否为最后一条已完成回答，决定引导区按钮是否可用。
 * :param origin: 该助手消息之前最近一条用户消息的原文，用于展开请求。
 * :param on_follow_up: 点击追问推荐时调用。
 * :param on_expand: 选择展开方向并点击开始分析时调用。
 * :return: 四个区域依次排列的回答节点。
 */
export function AnswerView(props: {
  message: ChatMessage;
  active: boolean;
  origin: string;
  on_follow_up: (question: string) => void;
  on_expand: (origin: string, option: { label: string; query: string }) => void;
}): JSX.Element {
  const zones = layoutOf(props.message.parts);
  return (
    <div class="answer">
      {ZONE_ORDER.map((zone) => {
        const parts = zones[zone];
        if (parts.length === 0) {
          return null;
        }
        const guide = zone === "guide";
        // 论据区宽屏下多列排布，减少信息密度低的卡片占满整行
        return (
          <div class={`answer-zone${zone === "evidence" ? " masonry" : ""}`} data-zone={zone} key={zone}>
            {parts.map((part, index) => {
              if (part.type === "text") {
                return <div class="answer-text" key={index} dangerouslySetInnerHTML={{ __html: render_answer(part.text, props.message.web) }} />;
              }
              if (part.type === "card") {
                return (
                  <CardPart
                    key={index}
                    card={part.card}
                    active={guide ? props.active : false}
                    web={props.message.web}
                    on_follow_up={guide ? props.on_follow_up : () => {}}
                    on_expand={guide ? (option) => props.on_expand(props.origin, option) : () => {}}
                  />
                );
              }
              return null;
            })}
          </div>
        );
      })}
    </div>
  );
}
