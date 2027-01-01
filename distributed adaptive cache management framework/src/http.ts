import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { ZodType } from "zod";
import type { Metrics } from "./metrics.js";
import { deadline } from "./primitives.js";
export function json(res: ServerResponse, status: number, value: unknown) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(value));
}
export async function body<T>(
  req: IncomingMessage,
  limit: number,
  schema: ZodType<T>,
): Promise<T> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Error("request body too large");
    chunks.push(Buffer.from(chunk));
  }
  return schema.parse(JSON.parse(Buffer.concat(chunks).toString()));
}
export async function post<T>(
  url: string,
  value: unknown,
  signal: AbortSignal,
  schema: ZodType<T>,
): Promise<T> {
  const res = await fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(value),
    signal,
  });
  if (res.status !== 200) {
    await res.body?.cancel();
    throw Error("upstream HTTP " + res.status);
  }
  return schema.parse(await limitedJSON(res));
}
export async function limitedJSON(res: globalThis.Response): Promise<unknown> {
  return JSON.parse(await limitedText(res));
}
export async function limitedText(res: globalThis.Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = res.body?.getReader();
  if (!reader) throw Error("empty body");
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 8 * 1024 * 1024) throw Error("response too large");
      chunks.push(value);
    }
    return Buffer.concat(chunks).toString();
  } finally {
    await reader.cancel().catch(() => {});
  }
}
export type Handler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>;
export function server(handler: Handler) {
  return createServer(
    { requestTimeout: 10000, headersTimeout: 5000 },
    (req, res) => {
      const timer = setTimeout(() => res.destroy(), 15000);
      res.once("close", () => clearTimeout(timer));
      void handler(req, res).catch((e) => {
        console.error("handler failure", e.message);
        json(res, 500, { error: "internal error" });
      });
    },
  );
}
export async function common(
  req: IncomingMessage,
  res: ServerResponse,
  m: Metrics,
  ready: () => Promise<void>,
): Promise<boolean> {
  if (req.method !== "GET") return false;
  const path = (req.url ?? "").split("?")[0];
  if (path === "/healthz") {
    json(res, 200, { status: "ok" });
    return true;
  }
  if (path === "/metrics") {
    res.writeHead(200, { "content-type": m.registry.contentType });
    res.end(await m.registry.metrics());
    return true;
  }
  if (path === "/readyz") {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        ready(),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(Error("readiness timeout")), 1000);
        }),
      ]);
      json(res, 200, { status: "ready" });
    } catch {
      json(res, 503, { status: "not_ready" });
    } finally {
      clearTimeout(timer);
    }
    return true;
  }
  return false;
}
export function requestSignal(
  req: IncomingMessage,
  res: ServerResponse,
  ms: number,
): AbortSignal {
  const c = new AbortController();
  req.once("aborted", () => c.abort());
  res.once("close", () => {
    if (!res.writableFinished) c.abort();
  });
  return deadline(ms, c.signal);
}
