// 卡片化回答的回归检查：对运行中的服务逐题提问，统计输出字数、首个卡片耗时与拒绝块数。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createParser } from "eventsource-parser";

interface Question {
  id: number;
  source: string;
  text: string;
  expand: boolean;
}

interface CardRecord {
  component: string;
  props: Record<string, unknown>;
}

interface TurnResult {
  question: string;
  mode: "ask" | "expand";
  text: string;
  cards: CardRecord[];
  rejects: string[];
  raw: string;
  web: number;
  first_card_ms: number | null;
  total_ms: number;
}

interface EvalResult {
  question: Question;
  ask: TurnResult;
  expand: TurnResult | null;
}

function median(values: number[]): number | null {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1]! + sorted[middle]!) / 2 : sorted[middle]!;
}

/**
 * 发送一次问答请求并收集回答事件
 *
 * :param base: 服务地址，例如 http://localhost:8000。
 * :param body: /api/chat 请求体。
 * :return: 文本、卡片、拒绝原因、原始输出、联网资料条数与耗时。
 * :raises Error: 响应非 2xx 或流结束前没有 done 时抛出。
 */
async function run_turn(base: string, body: Record<string, unknown>): Promise<TurnResult> {
  const started = performance.now();
  const response = await fetch(`${base}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`问答请求失败 ${response.status}: ${await response.text()}`);
  }
  if (!response.body) {
    throw new Error("问答响应缺少响应体");
  }
  const result: TurnResult = {
    question: String(body.question ?? ""),
    mode: body.expand ? "expand" : "ask",
    text: "",
    cards: [],
    rejects: [],
    raw: "",
    web: 0,
    first_card_ms: null,
    total_ms: 0,
  };
  let done = false;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = createParser({
    onEvent(event) {
      if (event.event === "done") {
        done = true;
        return;
      }
      if (event.event === "a2ui") {
        const message = JSON.parse(event.data) as { createSurface: { components: Record<string, unknown>[] } };
        const root = message.createSurface.components[0]!;
        const { id: _id, component, ...props } = root;
        result.cards.push({ component: String(component), props });
        if (result.first_card_ms === null) {
          result.first_card_ms = performance.now() - started;
        }
        return;
      }
      if (event.event === "reject") {
        result.rejects.push(JSON.parse(event.data).reason as string);
        return;
      }
      if (event.event === "web") {
        result.web = (JSON.parse(event.data) as unknown[]).length;
        return;
      }
      if (event.event === "raw") {
        result.raw = event.data;
        return;
      }
      if (event.event === "context") {
        return;
      }
      if (event.data !== "") {
        result.text += event.data;
      }
    },
    onError(error) {
      throw error;
    },
  });
  while (true) {
    const read = await reader.read();
    if (read.done) {
      break;
    }
    parser.feed(decoder.decode(read.value, { stream: true }));
    if (done) {
      await reader.cancel();
      break;
    }
  }
  if (!done) {
    throw new Error("问答响应缺少 done 事件");
  }
  result.total_ms = performance.now() - started;
  return result;
}

/**
 * 读取命令行参数
 *
 * :param name: 参数名，例如 --base。
 * :param fallback: 缺省值。
 * :return: 参数值。
 */
function arg(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1]! : fallback;
}

const base = arg("--base", "http://localhost:8000");
const question_path = arg("--questions", "scripts/answer-eval-question.json");
const out_dir = arg("--out", ".scratch/answer-eval");
const doc = JSON.parse(readFileSync(question_path, "utf8")) as { select: Record<string, unknown>; questions: Question[] };
const results: EvalResult[] = [];

for (const question of doc.questions) {
  const ask = await run_turn(base, { select: doc.select, question: question.text, history: [] });
  let expand: TurnResult | null = null;
  const choice = ask.cards.find((card) => card.component === "ExpandChoice");
  if (question.expand && choice) {
    const options = choice.props.options as { label: string; query: string }[];
    const first = options[0];
    if (first) {
      expand = await run_turn(base, {
        select: doc.select,
        question: first.label,
        history: [],
        expand: { origin: question.text, query: first.query },
      });
    }
  }
  results.push({ question, ask, expand });
  console.log(`#${question.id} ${question.text} 卡片 ${ask.cards.length} 拒绝 ${ask.rejects.length} 字数 ${ask.raw.length}`);
}

const ask_raw = results.map((item) => item.ask.raw.length);
const ask_first = results.flatMap((item) => item.ask.first_card_ms === null ? [] : [item.ask.first_card_ms]);
const ask_text = results.map((item) => item.ask.text.length);
const rejects = results.reduce((sum, item) => sum + item.ask.rejects.length + (item.expand?.rejects.length ?? 0), 0);
const expand_raw = results.flatMap((item) => item.expand === null ? [] : [item.expand.raw.length]);

mkdirSync(out_dir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const out_path = join(out_dir, `${stamp}.json`);
writeFileSync(out_path, JSON.stringify({ base, results }, null, 2));

console.log("");
console.log("指标            中位数");
console.log(`原始输出字数    ${median(ask_raw) ?? "无"}`);
console.log(`首个卡片毫秒    ${median(ask_first)?.toFixed(0) ?? "无"}`);
console.log(`块外正文字数    ${median(ask_text) ?? "无"}`);
console.log(`展开轮字数      ${median(expand_raw) ?? "无"}`);
console.log(`拒绝块数合计    ${rejects}`);
console.log(`结果文件        ${out_path}`);
