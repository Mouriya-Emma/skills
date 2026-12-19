import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { NetworkInterfaceInfo } from "node:os";
import type { Server } from "bun";
import { join, resolve } from "node:path";
import { bind, isPrivateIpv4, privateIpv4s } from "../skills/omp/artideck-lan-proxy/scripts/lan-proxy";

const REPO = resolve(import.meta.dir, "..");
const SCRIPT = join(REPO, "skills", "omp", "artideck-lan-proxy", "scripts", "lan-proxy.ts");
const REMOTE = "http://192.168.1.220:27319";

const iface = (address: string, internal = false): NetworkInterfaceInfo => ({
  address,
  netmask: "255.255.255.0",
  family: "IPv4",
  mac: "00:00:00:00:00:00",
  internal,
  cidr: `${address}/24`,
});

describe("private address selection", () => {
  test.each(["10.0.0.1", "172.16.0.1", "172.31.255.255", "192.168.1.220", "100.64.0.1", "100.85.126.69", "100.127.255.255"])(
    "%s is a LAN or VPN address",
    (address) => expect(isPrivateIpv4(address)).toBe(true),
  );

  test.each(["127.0.0.1", "8.8.8.8", "172.15.0.1", "172.32.0.1", "100.63.255.255", "100.128.0.1", "192.169.0.1", "10.0.0.256", "10.0.0", ""])(
    "%s is not",
    (address) => expect(isPrivateIpv4(address)).toBe(false),
  );

  test("binds every LAN and VPN interface, skipping loopback, public and IPv6", () => {
    const picked = privateIpv4s({
      lo0: [iface("127.0.0.1", true)],
      en0: [iface("192.168.1.220"), { ...iface("fe80::1"), family: "IPv6" }],
      en7: [iface("8.8.4.4")],
      utun100: [iface("100.85.126.69")],
      bridge0: [iface("10.211.55.2"), iface("192.168.1.220")],
    });
    expect(picked).toEqual(["10.211.55.2", "100.85.126.69", "192.168.1.220"]);
  });
});

describe("proxy to a loopback-only Artideck page", () => {
  const encoder = new TextEncoder();
  const gate = Promise.withResolvers<void>();
  let upstream: Server;
  let port = 0;
  let localUrl = "";
  let proxyPort = 0;
  let closeProxy: () => void = () => {};

  beforeAll(() => {
    upstream = Bun.serve<{ readonly host: string; readonly origin: string }>({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req, server) {
        const host = req.headers.get("host");
        const origin = req.headers.get("origin");
        const referer = req.headers.get("referer");
        const loopback = `http://localhost:${port}`;
        if (host !== `localhost:${port}` || (origin !== null && origin !== loopback) || (referer !== null && !referer.startsWith(`${loopback}/`))) {
          return new Response("key required", { status: 403 });
        }
        const url = new URL(req.url);
        if (url.pathname === "/ws" && server.upgrade(req, { data: { host, origin: origin ?? "" } })) return undefined;
        if (req.method === "GET" && url.pathname === "/html/test") return Response.json({ host, origin, referer, query: url.search });
        if (req.method === "GET" && url.pathname === "/go") return new Response(null, { status: 302, headers: { location: `${loopback}/html/test` } });
        if (req.method === "POST" && url.pathname === "/api/test") return Response.json({ body: await req.text(), contentType: req.headers.get("content-type") });
        if (url.pathname === "/events") {
          const stream = new ReadableStream<Uint8Array>({
            async start(controller) {
              controller.enqueue(encoder.encode("data: first\n\n"));
              await gate.promise;
              controller.enqueue(encoder.encode("data: second\n\n"));
              controller.close();
            },
          });
          return new Response(stream, { headers: { "content-type": "text/event-stream" } });
        }
        return new Response("not found", { status: 404 });
      },
      websocket: {
        message(ws, message) {
          ws.send(`${ws.data.host}|${ws.data.origin}|${String(message)}`);
        },
      },
    });
    port = upstream.port ?? 0;
    localUrl = `http://localhost:${port}/html/test`;
    const started = bind(localUrl, "127.0.0.1", 0);
    if (started.kind !== "started") throw new Error(`proxy did not start: ${JSON.stringify(started)}`);
    closeProxy = started.close;
    proxyPort = Number(new URL(started.url).port);
  });

  afterAll(() => {
    gate.resolve();
    closeProxy();
    void upstream.stop(true);
  });

  test("the page itself refuses a LAN origin", async () => {
    const res = await fetch(`http://127.0.0.1:${port}/html/test`, { headers: { host: `localhost:${port}`, origin: REMOTE } });
    expect(res.status).toBe(403);
  });

  test("GET through the proxy arrives as a loopback request", async () => {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/html/test?view=index`, { headers: { origin: REMOTE, referer: `${REMOTE}/html/test` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ host: `localhost:${port}`, origin: `http://localhost:${port}`, referer: `http://localhost:${port}/`, query: "?view=index" });
  });

  test("POST bodies pass through", async () => {
    const body = JSON.stringify({ thread: "t-1", text: "looks good" });
    const res = await fetch(`http://127.0.0.1:${proxyPort}/api/test`, { method: "POST", headers: { "content-type": "application/json", origin: REMOTE }, body });
    expect(await res.json()).toEqual({ body, contentType: "application/json" });
  });

  test("redirects to the loopback origin point back at the proxy", async () => {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/go`, { redirect: "manual" });
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`http://127.0.0.1:${proxyPort}/html/test`);
  });

  test("server-sent events stream chunk by chunk", async () => {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/events`);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toBe("data: first\n\n");
    gate.resolve();
    expect(decoder.decode((await reader.read()).value)).toBe("data: second\n\n");
    expect((await reader.read()).done).toBe(true);
  });

  test("WebSocket messages reach the page as loopback", async () => {
    const { promise, resolve, reject } = Promise.withResolvers<string>();
    const ws = new WebSocket(`ws://127.0.0.1:${proxyPort}/ws`);
    ws.onopen = () => ws.send("ping");
    ws.onmessage = (event) => {
      ws.close();
      resolve(String(event.data));
    };
    ws.onerror = () => reject(new Error("WebSocket error"));
    expect(await promise).toBe(`localhost:${port}|http://localhost:${port}|ping`);
  });

  test("a second proxy on the same address and port reuses the first", () => {
    expect(bind(localUrl, "127.0.0.1", proxyPort)).toEqual({ kind: "reused", host: "127.0.0.1", url: `http://127.0.0.1:${proxyPort}/html/test` });
  });

  test("closing releases the port", () => {
    const extra = bind(localUrl, "127.0.0.1", 0);
    if (extra.kind !== "started") throw new Error("extra proxy did not start");
    const extraPort = Number(new URL(extra.url).port);
    extra.close();
    const again = bind(localUrl, "127.0.0.1", extraPort);
    expect(again.kind).toBe("started");
    if (again.kind === "started") again.close();
  });
});

describe("command line", () => {
  test("rejects a missing page URL with exit 2", () => {
    const run = Bun.spawnSync(["bun", SCRIPT], { stdout: "pipe", stderr: "pipe" });
    expect(run.exitCode).toBe(2);
  });
});
