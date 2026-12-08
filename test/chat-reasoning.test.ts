import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { LlmClient } from "../src/server/llm.js";

/**
 * 启动接收 Chat Completions 请求的本地 HTTP 服务
 *
 * :return: port 为服务端口，body 返回实际请求体，close 关闭服务与连接。
 */
async function start_chat_upstream(): Promise<{ port: number; body: () => unknown; close: () => void }> {
  let body: unknown = null;
  const server = createServer((request, response) => {
    let raw = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      raw += chunk;
    });
    request.on("end", () => {
      if (request.url !== "/chat/completions") {
        response.writeHead(404);
        response.end();
        return;
      }
      body = JSON.parse(raw);
      const first = {
        id: "chatcmpl-test",
        object: "chat.completion.chunk",
        created: 1,
        model: "deepseek-v4-1-flash-261017",
        choices: [{ index: 0, delta: { role: "assistant", content: "第一段" }, finish_reason: null }],
      };
      const second = {
        ...first,
        choices: [{ index: 0, delta: { content: "第二段" }, finish_reason: "stop" }],
      };
      response.writeHead(200, { "Content-Type": "text/event-stream" });
      response.end(`data: ${JSON.stringify(first)}\n\ndata: ${JSON.stringify(second)}\n\ndata: [DONE]\n\n`);
    });
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
  return {
    port,
    body: () => body,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

describe("问答思考参数", () => {
  it("向 Chat API 发送 reasoning_effort none 并读取流式回答", async () => {
    const upstream = await start_chat_upstream();
    try {
      process.env.FTSHARE_API_KEY = "test-ft";
      process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
      process.env.ARK_API_KEY = "test-ark";
      const config = loadConfig();
      config.llm.baseUrl = `http://127.0.0.1:${upstream.port}`;
      const client = new LlmClient(config);

      const stream = await client.streamAnswer("你是线索墙问答助手。", "上下文 [[n1]]", "当前变化是什么", []);
      let answer = "";
      for await (const chunk of stream) {
        answer += chunk.choices[0]?.delta?.content ?? "";
      }

      expect(upstream.body()).toMatchObject({
        model: "deepseek-v4-1-flash-261017",
        stream: true,
        reasoning_effort: "none",
        messages: [
          { role: "system", content: "你是线索墙问答助手。" },
          { role: "user", content: "上下文 [[n1]]\n\n问题：当前变化是什么" },
        ],
      });
      expect(answer).toBe("第一段第二段");
    } finally {
      upstream.close();
    }
  });
});
