#!/usr/bin/env bun
import { type NetworkInterfaceInfo, networkInterfaces } from "node:os";

export type InterfaceTable = Readonly<Record<string, readonly NetworkInterfaceInfo[] | undefined>>;

export type Binding =
  | { readonly kind: "started"; readonly host: string; readonly url: string; readonly close: () => void }
  | { readonly kind: "reused"; readonly host: string; readonly url: string }
  | { readonly kind: "failed"; readonly host: string; readonly reason: string };

interface WsData {
  readonly url: string;
  readonly host: string;
  readonly origin: string;
  readonly protocols: readonly string[];
  readonly pending: (string | Uint8Array<ArrayBuffer>)[];
  upstream: WebSocket | null;
}

type WebSocketWithHeaders = new (
  url: string,
  options?: { readonly headers?: Readonly<Record<string, string>>; readonly protocols?: readonly string[] },
) => WebSocket;

const HOP_BY_HOP: Readonly<Record<string, true>> = {
  connection: true,
  "keep-alive": true,
  "proxy-authenticate": true,
  "proxy-authorization": true,
  te: true,
  trailers: true,
  "transfer-encoding": true,
  upgrade: true,
};

const octets = (address: string): readonly number[] | null => {
  const parts = address.split(".");
  if (parts.length !== 4 || parts.some((p) => !/^(0|[1-9]\d{0,2})$/.test(p))) return null;
  const nums = parts.map(Number);
  return nums.every((n) => n <= 255) ? nums : null;
};

export const isPrivateIpv4 = (address: string): boolean => {
  const o = octets(address);
  if (o === null) return false;
  const [a, b] = [o[0]!, o[1]!];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
};

export const privateIpv4s = (table: InterfaceTable = networkInterfaces()): readonly string[] => {
  const found = new Set<string>();
  for (const entries of Object.values(table)) {
    for (const entry of entries ?? []) {
      const family = String(entry.family);
      if (!entry.internal && (family === "IPv4" || family === "4") && isPrivateIpv4(entry.address)) found.add(entry.address);
    }
  }
  return [...found].sort();
};

const hopTokens = (headers: Headers): ReadonlySet<string> =>
  new Set((headers.get("connection") ?? "").split(",").map((t) => t.trim().toLowerCase()).filter((t) => t.length > 0));

const forwardHeaders = (headers: Headers, skip: (name: string) => boolean): Headers => {
  const out = new Headers();
  const extra = hopTokens(headers);
  headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (HOP_BY_HOP[lower] !== true && !extra.has(lower) && !skip(lower)) out.append(key, value);
  });
  return out;
};

const closeSocket = (socket: { close: (code?: number, reason?: string) => void }, code: number, reason: string): void => {
  if (code === 1000 || (code >= 3000 && code <= 4999)) socket.close(code, reason);
  else socket.close();
};

const inUse = (err: unknown): boolean => {
  if (typeof err === "object" && err !== null && "code" in err && err.code === "EADDRINUSE") return true;
  const message = err instanceof Error ? err.message : String(err);
  return message.includes("EADDRINUSE") || (message.includes("port") && message.includes("in use"));
};

export const bind = (localUrl: string, host: string, port?: number): Binding => {
  const local = new URL(localUrl);
  const upstreamPort = local.port ? Number(local.port) : local.protocol === "https:" ? 443 : 80;
  const listenPort = port ?? upstreamPort;
  const upstreamOrigin = `${local.protocol}//127.0.0.1:${upstreamPort}`;
  const upstreamHost = `localhost:${upstreamPort}`;
  const upstreamHostOrigin = `${local.protocol}//${upstreamHost}`;
  const shown = host.includes(":") ? `[${host}]` : host;
  const urlAt = (p: number): string => `${local.protocol}//${shown}:${p}${local.pathname}${local.search}${local.hash}`;
  try {
    const server = Bun.serve<WsData>({
      hostname: host,
      port: listenPort,
      idleTimeout: 0,
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (req.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const protocols = (req.headers.get("sec-websocket-protocol") ?? "").split(",").map((p) => p.trim()).filter((p) => p.length > 0);
          const ws = local.protocol === "https:" ? "wss:" : "ws:";
          const data: WsData = { url: `${ws}//127.0.0.1:${upstreamPort}${url.pathname}${url.search}`, host: upstreamHost, origin: upstreamHostOrigin, protocols, pending: [], upstream: null };
          return srv.upgrade(req, { data }) ? undefined : new Response("WebSocket upgrade failed", { status: 400 });
        }
        const headers = forwardHeaders(req.headers, (name) => name === "host");
        headers.set("host", upstreamHost);
        if (req.headers.has("origin")) headers.set("origin", upstreamHostOrigin);
        if (req.headers.has("referer")) headers.set("referer", `${upstreamHostOrigin}/`);
        try {
          const upstream = await fetch(`${upstreamOrigin}${url.pathname}${url.search}`, {
            method: req.method,
            headers,
            body: req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
            redirect: "manual",
            decompress: false,
            signal: req.signal,
          });
          const proxyOrigin = `${local.protocol}//${shown}:${srv.port ?? listenPort}`;
          const out = forwardHeaders(upstream.headers, () => false);
          const location = upstream.headers.get("location");
          if (location !== null) {
            const prefix = [upstreamOrigin, upstreamHostOrigin].find((p) => location.startsWith(p));
            if (prefix !== undefined) out.set("location", `${proxyOrigin}${location.slice(prefix.length)}`);
          }
          return new Response(upstream.body, { status: upstream.status, statusText: upstream.statusText, headers: out });
        } catch {
          return new Response("Bad Gateway", { status: 502 });
        }
      },
      websocket: {
        open(ws) {
          const Upstream = WebSocket as unknown as WebSocketWithHeaders;
          const upstream = new Upstream(ws.data.url, {
            headers: { host: ws.data.host, origin: ws.data.origin },
            ...(ws.data.protocols.length > 0 ? { protocols: [...ws.data.protocols] } : {}),
          });
          upstream.binaryType = "arraybuffer";
          ws.data.upstream = upstream;
          upstream.onopen = () => {
            for (const item of ws.data.pending) upstream.send(item);
            ws.data.pending.length = 0;
          };
          upstream.onmessage = (event) => {
            if (typeof event.data === "string" || event.data instanceof ArrayBuffer || event.data instanceof Uint8Array) ws.send(event.data);
          };
          upstream.onclose = (event) => closeSocket(ws, event.code, event.reason);
          upstream.onerror = () => ws.close();
        },
        message(ws, message) {
          const payload = typeof message === "string" ? message : Uint8Array.from(message);
          const upstream = ws.data.upstream;
          if (upstream !== null && upstream.readyState === WebSocket.OPEN) upstream.send(payload);
          else ws.data.pending.push(payload);
        },
        close(ws, code, reason) {
          const upstream = ws.data.upstream;
          if (upstream !== null && (upstream.readyState === WebSocket.CONNECTING || upstream.readyState === WebSocket.OPEN)) closeSocket(upstream, code, reason);
          ws.data.upstream = null;
        },
      },
    });
    return { kind: "started", host, url: urlAt(server.port ?? listenPort), close: () => void server.stop(true) };
  } catch (err) {
    return inUse(err) ? { kind: "reused", host, url: urlAt(listenPort) } : { kind: "failed", host, reason: err instanceof Error ? err.message : String(err) };
  }
};

if (import.meta.main) {
  const [localUrl, ...rest] = Bun.argv.slice(2);
  const portAt = rest.indexOf("--port");
  const port = portAt >= 0 ? Number(rest[portAt + 1]) : undefined;
  if (localUrl === undefined || (port !== undefined && !Number.isInteger(port))) {
    console.error("usage: lan-proxy.ts <本机页面 URL，如 http://localhost:27319/html/<id>> [--port <n>]");
    process.exit(2);
  }
  const hosts = privateIpv4s();
  if (hosts.length === 0) {
    console.error("本机没有局域网或 VPN 私网 IPv4 地址");
    process.exit(1);
  }
  const bindings = hosts.map((host) => bind(localUrl, host, port));
  for (const b of bindings) {
    console.log(b.kind === "failed" ? `${b.host}\t失败\t${b.reason}` : `${b.host}\t${b.kind === "started" ? "已启动" : "复用已有监听"}\t${b.url}`);
  }
  const owned = bindings.filter((b) => b.kind === "started");
  if (owned.length === 0) process.exit(bindings.some((b) => b.kind === "reused") ? 0 : 1);
  const stop = (): void => {
    for (const b of owned) b.close();
    process.exit(0);
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
}
