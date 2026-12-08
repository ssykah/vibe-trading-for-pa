import { describe, expect, it } from "vitest";
import { read_answer_stream, type AnswerStreamHandler } from "../src/client/api.js";

/**
 * 按指定字节位置切开 SSE 文本并构造真实响应
 *
 * :param text: 完整的 SSE 响应文本。
 * :param split_at: 单调递增的字节切分位置，允许落在 UTF-8 字符内部。
 * :return: 响应体按切分位置依次 enqueue 的 200 响应。
 */
function response_from_splits(text: string, split_at: number[] = []): Response {
  const bytes = new TextEncoder().encode(text);
  const chunks: Uint8Array[] = [];
  let offset = 0;
  for (const end of [...split_at, bytes.length]) {
    chunks.push(bytes.slice(offset, end));
    offset = end;
  }
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(chunk);
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}

/**
 * 构造只收集文本增量的回答事件处理器
 *
 * :param deltas: 接收文本增量的数组。
 * :return: 其余事件回调为空实现的处理器。
 */
function handler_of(deltas: string[]): AnswerStreamHandler {
  return {
    text: (delta) => deltas.push(delta),
    card: () => undefined,
    reject: () => undefined,
    web: () => undefined,
    raw: () => undefined,
  };
}

describe("read_answer_stream", () => {
  it("按任意字节边界解码跨块 UTF-8，并逐段过滤 context 和 done", async () => {
    const source = "event: context\ndata: {\"ignored\":true}\n\ndata: 你🙂\n\ndata: 第二段\n\nevent: done\ndata: \n\n";
    const encoder = new TextEncoder();
    const character_start = encoder.encode(source.slice(0, source.indexOf("你"))).length;
    const response = response_from_splits(source, [
      1,
      2,
      5,
      character_start + 1,
      character_start + 2,
      character_start + 3,
      character_start + 4,
      character_start + 7,
    ]);
    const deltas: string[] = [];

    await read_answer_stream(response, handler_of(deltas));

    expect(deltas).toEqual(["你🙂", "第二段"]);
  });

  it("合并多行 data，支持显式 message 并忽略空数据", async () => {
    const response = response_from_splits(
      "data: 第一行\ndata: 第二行\n\ndata:\n\nevent: message\ndata: 第三段\n\nevent: done\ndata:\n\n",
      [4, 11, 19],
    );
    const deltas: string[] = [];

    await read_answer_stream(response, handler_of(deltas));

    expect(deltas).toEqual(["第一行\n第二行", "第三段"]);
  });

  it("收到 done 后取消尚未关闭的响应流", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: 完成\nevent: done\ndata:\n\n"));
      },
      cancel() {
        cancelled = true;
      },
    });

    await read_answer_stream(new Response(stream), handler_of([]));

    expect(cancelled).toBe(true);
  });

  it("流结束前缺少 done 时抛错", async () => {
    const response = response_from_splits("data: 未完成\n\n", [5]);

    await expect(read_answer_stream(response, handler_of([]))).rejects.toThrow("问答响应缺少 done 事件");
  });

  it("非 2xx 响应使用服务端错误文本抛错", async () => {
    const response = new Response("请求过于频繁", { status: 429 });

    await expect(read_answer_stream(response, handler_of([]))).rejects.toThrow("请求过于频繁");
  });

  it("响应体缺失时抛错", async () => {
    const response = new Response(null, { status: 200 });

    await expect(read_answer_stream(response, handler_of([]))).rejects.toThrow("问答响应缺少响应体");
  });

  it("SSE 解析错误直接抛出", async () => {
    const response = response_from_splits("unknown\n\n");

    await expect(read_answer_stream(response, handler_of([]))).rejects.toThrow();
  });
});
