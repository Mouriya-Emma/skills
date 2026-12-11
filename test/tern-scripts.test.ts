import { afterEach, describe, expect, test } from "bun:test";
import type { Subprocess } from "bun";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const WATCH_SCRIPT = join(REPO, "skills", "shared", "tern-orchestration", "scripts", "tern-watch-pane.sh");
const LEGACY_WAKE_SCRIPT = join(REPO, "skills", "shared", "tern", "scripts", "raft-wake-on-idle.sh");
const TERN_OMP_SCRIPT = join(REPO, "skills", "agy", "tern-omp-lead", "scripts", "tern-omp");

type InspectStep = {
  readonly response?: unknown;
  readonly exit_code?: number;
  readonly write_files?: Readonly<Record<string, string>>;
  readonly append_files?: Readonly<Record<string, string>>;
};

type MockTernConfig = {
  readonly inspect_steps?: readonly InspectStep[];
  readonly new_session_response?: unknown;
  readonly new_session_exit_code?: number;
  readonly new_session_sleep?: number;
  readonly probe_url?: string;
  readonly process_response?: unknown;
  readonly capture_response?: unknown;
};

type RunResult = {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
};

type Harness = {
  readonly dir: string;
  readonly binDir: string;
  readonly stateDir: string;
  readonly env: Record<string, string>;
  readonly setTernConfig: (config: MockTernConfig) => void;
  readonly ternCalls: () => string[][];
  readonly raftCalls: () => string[][];
  readonly probeCalls: () => unknown[];
  readonly resetLogs: () => void;
};

const FAKE_TERN_PY = [
  "#!/usr/bin/env python3",
  "import json, os, sys, time",
  "cfg_path = os.environ['MOCK_TERN_CONFIG']",
  "log_path = os.environ['MOCK_TERN_LOG']",
  "ctr_path = os.environ['MOCK_TERN_COUNTER']",
  "args = sys.argv[1:]",
  "with open(log_path, 'a', encoding='utf-8') as f:",
  "    f.write(json.dumps(args) + '\\n')",
  "with open(cfg_path, 'r', encoding='utf-8') as f:",
  "    cfg = json.load(f)",
  "cmd = args[0] if args else ''",
  "if cmd == 'inspect':",
  "    idx = 0",
  "    if os.path.exists(ctr_path):",
  "        with open(ctr_path, 'r', encoding='utf-8') as f:",
  "            raw = f.read().strip()",
  "            idx = int(raw) if raw else 0",
  "    with open(ctr_path, 'w', encoding='utf-8') as f:",
  "        f.write(str(idx + 1))",
  "    steps = cfg.get('inspect_steps', [])",
  "    step = steps[min(idx, len(steps) - 1)] if steps else {'response': {'panes': []}}",
  "    for p, content in (step.get('write_files') or {}).items():",
  "        os.makedirs(os.path.dirname(p), exist_ok=True)",
  "        with open(p, 'w', encoding='utf-8') as wf:",
  "            wf.write(content)",
  "    for p, content in (step.get('append_files') or {}).items():",
  "        os.makedirs(os.path.dirname(p), exist_ok=True)",
  "        with open(p, 'a', encoding='utf-8') as af:",
  "            af.write(content)",
  "    code = int(step.get('exit_code', 0))",
  "    if code != 0:",
  "        sys.stderr.write('mock inspect failure\\n')",
  "        sys.exit(code)",
  "    sys.stdout.write(json.dumps(step.get('response', {'panes': []})) + '\\n')",
  "    sys.exit(0)",
  "if cmd in ('close', 'kill') and cfg.get('probe_url'):",
  "    import urllib.error, urllib.request",
  "    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))",
  "    try:",
  "        with opener.open(cfg['probe_url'] + '/v1/health', timeout=5) as r:",
  "            broker_status = r.status",
  "    except urllib.error.HTTPError as e:",
  "        broker_status = e.code",
  "    except Exception:",
  "        broker_status = None",
  "    with open(os.environ['MOCK_TERN_PROBE_LOG'], 'a', encoding='utf-8') as f:",
  "        f.write(json.dumps({'cmd': cmd, 'broker_status': broker_status}) + '\\n')",
  "if cmd == 'new':",
  "    time.sleep(float(cfg.get('new_session_sleep', 0)))",
  "    code = int(cfg.get('new_session_exit_code', 0))",
  "    if code != 0:",
  "        sys.stderr.write('mock new session failure\\n')",
  "        sys.exit(code)",
  "    sys.stdout.write(json.dumps(cfg.get('new_session_response', {'block': '42', 'session': 'sess-42'})) + '\\n')",
  "    sys.exit(0)",
  "if cmd == 'process':",
  "    sys.stdout.write(json.dumps(cfg.get('process_response', {'pid': 1234, 'name': 'omp'})) + '\\n')",
  "    sys.exit(0)",
  "if cmd == 'capture':",
  "    sys.stdout.write(json.dumps(cfg.get('capture_response', {'text': 'surface line 1\\nsurface line 2'})) + '\\n')",
  "    sys.exit(0)",
  "sys.stdout.write(json.dumps({'ok': True}) + '\\n')",
].join("\n") + "\n";

const FAKE_RAFT_PY = [
  "#!/usr/bin/env python3",
  "import json, os, sys",
  "log_path = os.environ['MOCK_RAFT_LOG']",
  "with open(log_path, 'a', encoding='utf-8') as f:",
  "    f.write(json.dumps(sys.argv[1:]) + '\\n')",
  "sys.stdout.write(json.dumps({'ok': True}) + '\\n')",
].join("\n") + "\n";

const FAKE_OMP_PY = [
  "#!/usr/bin/env python3",
  "import os, sys",
  "if '--help' in sys.argv[1:]:",
  "    sys.stdout.write(os.environ.get('MOCK_OMP_HELP', 'USAGE\\n  $ omp [COMMAND]\\nFLAGS\\n      --no-title\\n      --restore=<value>\\n'))",
  "    sys.exit(0)",
  "sys.exit(0)",
].join("\n") + "\n";

const jsonl = (...entries: unknown[]): string =>
  entries.map((entry) => JSON.stringify(entry)).join("\n") + "\n";

const userMsg = (text: string) => ({
  type: "message",
  message: { role: "user", content: [{ type: "text", text }] },
});

const assistantMsg = (stopReason: string, text: string, extra: Record<string, unknown> = {}) => ({
  type: "message",
  message: {
    role: "assistant",
    stopReason,
    content: text ? [{ type: "text", text }] : [],
    ...extra,
  },
});

const assistantToolUse = (calls: readonly { id: string; name: string; arguments?: Record<string, unknown> }[]) => ({
  type: "message",
  message: {
    role: "assistant",
    stopReason: "toolUse",
    content: calls.map((call) => ({
      type: "toolCall",
      id: call.id,
      name: call.name,
      arguments: call.arguments ?? {},
    })),
  },
});

const asyncToolResult = (toolCallId: string, jobId: string, toolName = "bash", state = "running") => ({
  type: "message",
  message: {
    role: "toolResult",
    toolCallId,
    toolName,
    details: { async: { state, jobId, type: toolName } },
  },
});

const jobResultCustom = (toolCallId: string, jobId?: string) => ({
  type: "custom",
  customType: "job_result",
  data: jobId ? { toolCallId, jobId } : { toolCallId },
});

const providerRefusalCustom = (errorMessage: string, timestamp?: string) => ({
  type: "custom",
  customType: "provider_refusal",
  ...(timestamp ? { timestamp } : {}),
  data: { errorMessage },
});

const assistantStopErrorResult = (
  toolCallId: string,
  toolName: string,
  upstreamError: string,
  timestamp?: string,
) => ({
  type: "message",
  ...(timestamp ? { timestamp } : {}),
  message: {
    role: "toolResult",
    toolCallId,
    toolName,
    content: [{ type: "text", text: upstreamError }],
    details: { source: "assistant_stop_error", upstreamError },
  },
});

const runCmd = (cmd: readonly string[], env: Record<string, string>): RunResult => {
  const proc = Bun.spawnSync([...cmd], { env });
  return {
    code: proc.exitCode,
    stdout: proc.stdout.toString(),
    stderr: proc.stderr.toString(),
  };
};

const parseJson = (text: string): Record<string, unknown> => JSON.parse(text.trim());

const scratchDirs: string[] = [];

const createHarness = (): Harness => {
  const dir = mkdtempSync("/tmp/tern-scripts-test-");
  scratchDirs.push(dir);
  const binDir = join(dir, "bin");
  const stateDir = join(dir, "state");
  mkdirSync(binDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });

  const ternBin = join(binDir, "tern");
  const raftBin = join(binDir, "raft");
  const ompBin = join(binDir, "omp");
  writeFileSync(ternBin, FAKE_TERN_PY);
  writeFileSync(raftBin, FAKE_RAFT_PY);
  writeFileSync(ompBin, FAKE_OMP_PY);
  chmodSync(ternBin, 0o755);
  chmodSync(raftBin, 0o755);
  chmodSync(ompBin, 0o755);

  const configPath = join(dir, "tern-config.json");
  const ternLogPath = join(dir, "tern-calls.jsonl");
  const ternCounterPath = join(dir, "tern-counter.txt");
  const raftLogPath = join(dir, "raft-calls.jsonl");
  const probeLogPath = join(dir, "tern-probes.jsonl");

  const setTernConfig = (config: MockTernConfig): void => {
    writeFileSync(configPath, JSON.stringify(config));
    writeFileSync(ternCounterPath, "0");
  };

  setTernConfig({ inspect_steps: [{ response: { panes: [] } }] });

  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
    ),
    PATH: `${binDir}:${process.env.PATH ?? ""}`,
    MOCK_TERN_CONFIG: configPath,
    MOCK_TERN_LOG: ternLogPath,
    MOCK_TERN_COUNTER: ternCounterPath,
    MOCK_RAFT_LOG: raftLogPath,
    MOCK_TERN_PROBE_LOG: probeLogPath,
  };

  const readCalls = (logFile: string): string[][] => {
    if (!existsSync(logFile)) return [];
    const content = readFileSync(logFile, "utf8").trim();
    if (!content) return [];
    return content.split("\n").map((line) => JSON.parse(line) as string[]);
  };

  const resetLogs = (): void => {
    rmSync(ternLogPath, { force: true });
    rmSync(raftLogPath, { force: true });
    rmSync(probeLogPath, { force: true });
  };

  return {
    dir,
    binDir,
    stateDir,
    env,
    setTernConfig,
    ternCalls: () => readCalls(ternLogPath),
    raftCalls: () => readCalls(raftLogPath),
    probeCalls: () => readCalls(probeLogPath),
    resetLogs,
  };
};

const brokerPids: number[] = [];

const pidAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

afterEach(() => {
  for (const pid of brokerPids.splice(0)) {
    if (pidAlive(pid)) process.kill(pid, "SIGKILL");
  }
  for (const dir of scratchDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("tern-watch-pane.sh", () => {
  test("cold start with missing omp_session_file waits until file is created and settled", () => {
    const h = createHarness();
    const sfile = join(h.dir, "cold-session.jsonl");
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "10", working: false, quiet_ms: 9000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "10", working: true, quiet_ms: 0, omp_session_file: sfile }] } },
        {
          write_files: { [sfile]: jsonl(userMsg("hello"), assistantMsg("stop", "cold start complete")) },
          response: { panes: [{ pane: "10", working: false, quiet_ms: 200, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "10", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "10", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.user_count).toBe(1);
    expect(out.last_stop_reason).toBe("stop");
    expect(h.ternCalls().length).toBe(4);
  });

  test("working true with high quiet_ms does not stop until working false settles", () => {
    const h = createHarness();
    const sfile = join(h.dir, "quiet-working.jsonl");
    writeFileSync(sfile, jsonl(userMsg("task"), assistantMsg("stop", "done text")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "11", working: true, quiet_ms: 60000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "11", working: true, quiet_ms: 60000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "11", working: true, quiet_ms: 60000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "11", working: false, quiet_ms: 60000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "11", working: false, quiet_ms: 60000, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "11", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.working).toBe(false);
    expect(h.ternCalls().length).toBe(5);
  });

  test("ttsr aborted stopReason does not mark done until a real stop follows", () => {
    const h = createHarness();
    const sfile = join(h.dir, "ttsr.jsonl");
    writeFileSync(sfile, jsonl(userMsg("run"), assistantMsg("aborted", "interrupted")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "12", working: false, quiet_ms: 8000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "12", working: false, quiet_ms: 9000, omp_session_file: sfile }] } },
        {
          append_files: { [sfile]: jsonl(assistantMsg("stop", "recovered")) },
          response: { panes: [{ pane: "12", working: false, quiet_ms: 100, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "12", working: false, quiet_ms: 200, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "12", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.last_stop_reason).toBe("stop");
    expect(h.ternCalls().length).toBe(4);
  });

  test("running async job blocks completion until custom job_result clears it", () => {
    const h = createHarness();
    const sfile = join(h.dir, "async-jobs.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("run background build"),
        assistantToolUse([{ id: "tc-bg-1", name: "bash" }]),
        asyncToolResult("tc-bg-1", "job-99", "bash", "running"),
        assistantMsg("stop", "started background build"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "13", working: false, quiet_ms: 10000, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "13", working: false, quiet_ms: 12000, omp_session_file: sfile }] } },
        {
          append_files: { [sfile]: jsonl(jobResultCustom("tc-bg-1", "job-99")) },
          response: { panes: [{ pane: "13", working: false, quiet_ms: 100, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "13", working: false, quiet_ms: 200, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "13", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.pending_jobs).toEqual([]);
    expect(h.ternCalls().length).toBe(4);
  });

  test("pending ask toolCall with quiet_ms >= 5000 exits early with blocked_ask", () => {
    const h = createHarness();
    const sfile = join(h.dir, "ask.jsonl");
    writeFileSync(sfile, jsonl(userMsg("need choice"), assistantToolUse([{ id: "ask-1", name: "ask" }])));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "14", working: true, quiet_ms: 5000, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "14", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("blocked_ask");
    expect(out.blocked_ask).toBe(true);
    expect(h.ternCalls().length).toBe(1);
  });

  test("worktree omp_session_file migration switches from path A to path B and marks done", () => {
    const h = createHarness();
    const pathA = join(h.dir, "worktree-a.jsonl");
    const pathB = join(h.dir, "worktree-b.jsonl");
    writeFileSync(pathA, jsonl(userMsg("start in repo")));
    writeFileSync(pathB, jsonl(userMsg("start in repo"), assistantMsg("stop", "finished in worktree")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "15", working: true, quiet_ms: 0, omp_session_file: pathA }] } },
        { response: { panes: [{ pane: "15", working: false, quiet_ms: 200, omp_session_file: pathB }] } },
        { response: { panes: [{ pane: "15", working: false, quiet_ms: 400, omp_session_file: pathB }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "15", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.omp_session_file).toBe(pathB);
    expect(h.ternCalls().length).toBe(3);
  });

  test("stopReason error returns assistant_error", () => {
    const h = createHarness();
    const sfile = join(h.dir, "error.jsonl");
    writeFileSync(sfile, jsonl(userMsg("fail"), assistantMsg("error", "", { errorMessage: "upstream failure" })));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "16", working: false, quiet_ms: 500, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "16", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("assistant_error");
    expect(out.last_stop_reason).toBe("error");
  });

  test("exited pane returns exited", () => {
    const h = createHarness();
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "17", exited: 0, working: false, quiet_ms: 100 }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "17", "--mode", "auto", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("exited");
    expect(out.exited).toBe(0);
  });

  test("missing pane across consecutive polls returns gone", () => {
    const h = createHarness();
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [] } }],
    });

    const res = runCmd([WATCH_SCRIPT, "18", "--mode", "auto", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("gone");
    expect(h.ternCalls().length).toBe(6);
  });

  test("timeout returns status timeout and exit code 124", () => {
    const h = createHarness();
    const sfile = join(h.dir, "timeout.jsonl");
    writeFileSync(sfile, jsonl(userMsg("still working")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "19", working: true, quiet_ms: 0, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "19", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "0.06"], h.env);
    expect(res.code).toBe(124);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("timeout");
  });

  test("provider_refusal followed by synthetic assistant_stop_error toolResult exits early after settle", () => {
    const h = createHarness();
    const sfile = join(h.dir, "provider-refusal.jsonl");
    const refusalTs = "2026-12-08T10:00:01Z";
    const resultTs = "2026-12-08T10:00:02Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("run task"),
        assistantToolUse([{ id: "tc-ref-1", name: "bash" }]),
        providerRefusalCustom("request refused by provider policy", refusalTs),
        assistantStopErrorResult("tc-ref-1", "bash", "synthetic tool abort", resultTs),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "20", working: false, quiet_ms: 300, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "20", working: false, quiet_ms: 600, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "20", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("provider_refusal");
    expect(out.last_stop_reason).toBeNull();
    expect(out.error_message).toBe("request refused by provider policy");
    expect(out.last_event_at).toBe(resultTs);
    expect(h.ternCalls().length).toBe(2);
  });

  test("synthetic assistant_stop_error toolResult without provider_refusal exits early with assistant_error", () => {
    const h = createHarness();
    const sfile = join(h.dir, "stop-error-tool-result.jsonl");
    const resultTs = "2026-12-08T10:05:00Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("run tool"),
        assistantToolUse([{ id: "tc-err-1", name: "bash" }]),
        assistantStopErrorResult("tc-err-1", "bash", "upstream stream reset", resultTs),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "21", working: false, quiet_ms: 200, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "21", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "21", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("assistant_error");
    expect(out.last_stop_reason).toBeNull();
    expect(out.error_message).toBe("upstream stream reset");
    expect(out.last_event_at).toBe(resultTs);
    expect(h.ternCalls().length).toBe(2);
  });

  test("new user turn and normal assistant stop after provider_refusal clears error and returns done", () => {
    const h = createHarness();
    const sfile = join(h.dir, "refusal-recovered.jsonl");
    const doneTs = "2026-12-08T10:10:05Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("first attempt"),
        assistantToolUse([{ id: "tc-ref-2", name: "bash" }]),
        providerRefusalCustom("temporary provider refusal", "2026-12-08T10:10:00Z"),
        assistantStopErrorResult("tc-ref-2", "bash", "aborted after refusal", "2026-12-08T10:10:01Z"),
        userMsg("retry with safe wording"),
        { ...assistantMsg("stop", "completed successfully"), timestamp: doneTs },
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "22", working: false, quiet_ms: 200, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "22", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    const res = runCmd([WATCH_SCRIPT, "22", "--mode", "omp", "--interval", "0.01", "--settle", "2", "--timeout", "5"], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.user_count).toBe(2);
    expect(out.last_stop_reason).toBe("stop");
    expect(out.error_message).toBeNull();
    expect(out.last_event_at).toBe(doneTs);
    expect(h.ternCalls().length).toBe(2);
  });
});

describe("raft-wake-on-idle.sh", () => {
  test("legacy forwarder executes new watcher and schedules raft reminder with pane status title", () => {
    const h = createHarness();
    const sfile = join(h.dir, "wake.jsonl");
    writeFileSync(sfile, jsonl(userMsg("build"), assistantMsg("stop", "build succeeded")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "25", working: false, quiet_ms: 500, omp_session_file: sfile }] } },
      ],
    });

    const env = {
      ...h.env,
      TERN_WAKE_INTERVAL: "0.01",
      TERN_WAKE_TIMEOUT: "5",
    };
    const res = runCmd([LEGACY_WAKE_SCRIPT, "25", "msg-anchor-7", "chan-42", "nightly test run"], env);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("pane 25 -> done");

    const raftCalls = h.raftCalls();
    expect(raftCalls.length).toBe(1);
    expect(raftCalls[0]).toEqual([
      "reminder",
      "schedule",
      "--delay-seconds",
      "1",
      "--message-id",
      "msg-anchor-7",
      "--channel",
      "chan-42",
      "--title",
      "pane 25 -> done: nightly test run",
    ]);
  });
});

describe("tern-omp", () => {
  test("start launches tern new session with omp --no-title @prompt and writes state json", () => {
    const h = createHarness();
    const cwd = join(h.dir, "work");
    mkdirSync(cwd, { recursive: true });
    const promptFile = join(h.dir, "prompt.md");
    writeFileSync(promptFile, "implement feature");
    h.setTernConfig({
      new_session_response: { block: "77", session: "sess-77" },
    });

    const res = runCmd(
      [
        TERN_OMP_SCRIPT,
        "start",
        "--name",
        "dev-worker",
        "--cwd",
        cwd,
        "--prompt-file",
        promptFile,
        "--no-broker",
        "--state-dir",
        h.stateDir,
      ],
      h.env,
    );
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.ok).toBe(true);
    expect(out.block).toBe("77");
    expect(out.session_id).toBe("sess-77");
    expect(out.broker_url).toBeUndefined();

    const stateFile = join(h.stateDir, "77.json");
    expect(existsSync(stateFile)).toBe(true);
    const state = parseJson(readFileSync(stateFile, "utf8"));
    expect(state.block).toBe("77");
    expect(state.session_id).toBe("sess-77");
    expect(state.baseline_users).toBe(0);
    expect(state.broker).toBeUndefined();
    expect(readdirSync(h.stateDir)).toEqual(["77.json"]);

    expect(h.ternCalls()[0]).toEqual([
      "new",
      "session",
      "dev-worker",
      "--cwd",
      resolve(cwd),
      "--keep-open",
      "--json",
      "--",
      "omp",
      "--no-title",
      `@${resolve(promptFile)}`,
    ]);
  });

  test("send uses paste for small files, file_pointer for >4KB files, and errors cleanly on missing file", () => {
    const h = createHarness();
    const sfile = join(h.dir, "send-session.jsonl");
    writeFileSync(sfile, jsonl(userMsg("turn 1"), assistantMsg("stop", "reply 1")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "78", working: false, quiet_ms: 1000, omp_session_file: sfile }] } },
      ],
    });

    const smallFile = join(h.dir, "small.md");
    writeFileSync(smallFile, "small prompt content");
    const smallRes = runCmd([TERN_OMP_SCRIPT, "send", "78", smallFile, "--state-dir", h.stateDir], h.env);
    expect(smallRes.code).toBe(0);
    const smallOut = parseJson(smallRes.stdout);
    expect(smallOut.ok).toBe(true);
    expect(smallOut.mode).toBe("paste");
    expect(smallOut.baseline_users).toBe(1);

    const savedState = parseJson(readFileSync(join(h.stateDir, "78.json"), "utf8"));
    expect(savedState.baseline_users).toBe(1);

    const smallCalls = h.ternCalls();
    expect(smallCalls[1]).toEqual(["send", "78", "paste", "small prompt content", "--json"]);
    expect(smallCalls[2]).toEqual(["send", "78", "keys", "Return", "--json"]);

    h.resetLogs();
    const largeFile = join(h.dir, "large.md");
    const largeBody = "A".repeat(4200);
    writeFileSync(largeFile, largeBody);
    const largeRes = runCmd([TERN_OMP_SCRIPT, "send", "78", "--prompt-file", largeFile, "--state-dir", h.stateDir], h.env);
    expect(largeRes.code).toBe(0);
    const largeOut = parseJson(largeRes.stdout);
    expect(largeOut.ok).toBe(true);
    expect(largeOut.mode).toBe("file_pointer");
    expect(largeOut.bytes).toBe(4200);

    const largeCalls = h.ternCalls();
    expect(largeCalls[1][0]).toBe("send");
    expect(largeCalls[1][1]).toBe("78");
    expect(largeCalls[1][2]).toBe("paste");
    expect(largeCalls[1][3]).toContain(resolve(largeFile));
    expect(largeCalls[1][3]).not.toContain(largeBody);
    expect(largeCalls[2]).toEqual(["send", "78", "keys", "Return", "--json"]);

    const missingPath = join(h.dir, "does-not-exist.md");
    const missingRes = runCmd([TERN_OMP_SCRIPT, "send", "78", missingPath, "--state-dir", h.stateDir], h.env);
    expect(missingRes.code).toBe(1);
    const missingErr = parseJson(missingRes.stderr);
    expect(missingErr.ok).toBe(false);
    expect(String(missingErr.error)).toContain("prompt file not found");
  });

  test("status aggregates working, waiting_async, blocked_ask, idle_done, idle_aborted and foreground_process", () => {
    const h = createHarness();
    const sfile = join(h.dir, "status.jsonl");
    const fg = { pid: 5555, name: "omp", command: "omp --no-title" };

    const checkStatus = (pane: Record<string, unknown>, content: string) => {
      writeFileSync(sfile, content);
      h.setTernConfig({
        inspect_steps: [{ response: { panes: [{ pane: "79", omp_session_file: sfile, ...pane }] } }],
        process_response: fg,
      });
      const res = runCmd([TERN_OMP_SCRIPT, "status", "79", "--state-dir", h.stateDir], h.env);
      expect(res.code).toBe(0);
      return parseJson(res.stdout);
    };

    const workingOut = checkStatus({ working: true, quiet_ms: 100 }, jsonl(userMsg("go")));
    expect(workingOut.state).toBe("working");
    expect(workingOut.foreground_process).toEqual(fg);

    const asyncOut = checkStatus(
      { working: false, quiet_ms: 5000 },
      jsonl(
        userMsg("bg"),
        assistantToolUse([{ id: "bg-1", name: "bash" }]),
        asyncToolResult("bg-1", "j-1", "bash", "running"),
        assistantMsg("stop", "waiting"),
      ),
    );
    expect(asyncOut.state).toBe("waiting_async");
    expect((asyncOut.pending_jobs as unknown[]).length).toBe(1);

    const askOut = checkStatus(
      { working: true, quiet_ms: 6000 },
      jsonl(userMsg("choose"), assistantToolUse([{ id: "ask-7", name: "ask" }])),
    );
    expect(askOut.state).toBe("blocked_ask");
    expect(askOut.blocked_ask).toBe(true);

    const doneOut = checkStatus(
      { working: false, quiet_ms: 2000 },
      jsonl(userMsg("finish"), assistantMsg("stop", "all done")),
    );
    expect(doneOut.state).toBe("idle_done");

    const abortedOut = checkStatus(
      { working: false, quiet_ms: 2000 },
      jsonl(userMsg("interrupt"), assistantMsg("aborted", "stopped")),
    );
    expect(abortedOut.state).toBe("idle_aborted");
  });

  test("wait returns last_assistant_text on done and exit 124 with diagnostics on timeout", () => {
    const h = createHarness();
    const sfile = join(h.dir, "wait.jsonl");
    writeFileSync(sfile, jsonl(userMsg("solve"), assistantMsg("stop", "final answer 42")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "80", working: true, quiet_ms: 0, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "80", working: false, quiet_ms: 200, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "80", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    const okRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "80", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(okRes.code).toBe(0);
    const okOut = parseJson(okRes.stdout);
    expect(okOut.ok).toBe(true);
    expect(okOut.status).toBe("done");
    expect(okOut.last_assistant_text).toBe("final answer 42");

    const timeoutFile = join(h.dir, "wait-timeout.jsonl");
    writeFileSync(timeoutFile, jsonl(userMsg("hang")));
    const fg = { pid: 8888, name: "cargo" };
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "80", working: true, quiet_ms: 100, omp_session_file: timeoutFile }] } },
      ],
      process_response: fg,
      capture_response: { text: "compiling crate a\ncompiling crate b" },
    });

    const toRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "80", "--interval", "0.01", "--settle", "2", "--timeout", "0.06", "--state-dir", h.stateDir],
      h.env,
    );
    expect(toRes.code).toBe(124);
    const toOut = parseJson(toRes.stdout);
    expect(toOut.ok).toBe(false);
    expect(toOut.status).toBe("timeout");
    expect(toOut.surface_tail).toBe("compiling crate a\ncompiling crate b");
    expect(toOut.foreground_process).toEqual(fg);
  });

  test("read returns last_assistant_text and recent_tools", () => {
    const h = createHarness();
    const sfile = join(h.dir, "read.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("inspect repo"),
        assistantToolUse([
          { id: "t1", name: "read" },
          { id: "t2", name: "grep" },
        ]),
        assistantMsg("stop", "summary report"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "81", working: false, quiet_ms: 500, omp_session_file: sfile }] } },
      ],
      capture_response: { text: "tail output" },
    });

    const res = runCmd([TERN_OMP_SCRIPT, "read", "81", "--state-dir", h.stateDir], h.env);
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.ok).toBe(true);
    expect(out.last_assistant_text).toBe("summary report");
    expect(out.recent_tools).toEqual([
      { name: "read", id: "t1" },
      { name: "grep", id: "t2" },
    ]);
    expect(out.surface_tail).toBe("tail output");
  });

  test("stop guards active work and pending_jobs, supports --force and --kill-session with state cleanup", () => {
    const h = createHarness();
    const sfile = join(h.dir, "stop.jsonl");
    const stateFile = join(h.stateDir, "82.json");
    writeFileSync(stateFile, JSON.stringify({ block: "82", session_id: "sess-82", session_name: "worker-82" }));

    writeFileSync(sfile, jsonl(userMsg("busy")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "82", working: true, quiet_ms: 0, omp_session_file: sfile }] } },
      ],
    });
    const busyRes = runCmd([TERN_OMP_SCRIPT, "stop", "82", "--state-dir", h.stateDir], h.env);
    expect(busyRes.code).toBe(1);
    const busyErr = parseJson(busyRes.stderr);
    expect(busyErr.ok).toBe(false);
    expect(busyErr.working).toBe(true);
    expect(existsSync(stateFile)).toBe(true);

    writeFileSync(
      sfile,
      jsonl(
        userMsg("bg"),
        assistantToolUse([{ id: "bg-2", name: "bash" }]),
        asyncToolResult("bg-2", "j-2", "bash", "running"),
        assistantMsg("stop", "running bg"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "82", working: false, quiet_ms: 5000, omp_session_file: sfile }] } },
      ],
    });
    const pendingRes = runCmd([TERN_OMP_SCRIPT, "stop", "82", "--state-dir", h.stateDir], h.env);
    expect(pendingRes.code).toBe(1);
    const pendingErr = parseJson(pendingRes.stderr);
    expect(pendingErr.ok).toBe(false);
    expect((pendingErr.pending_jobs as unknown[]).length).toBe(1);
    expect(existsSync(stateFile)).toBe(true);

    h.resetLogs();
    const forceCloseRes = runCmd([TERN_OMP_SCRIPT, "stop", "82", "--force", "--state-dir", h.stateDir], h.env);
    expect(forceCloseRes.code).toBe(0);
    const forceCloseOut = parseJson(forceCloseRes.stdout);
    expect(forceCloseOut.ok).toBe(true);
    expect(forceCloseOut.action).toBe("close");
    expect(h.ternCalls().some((call) => call[0] === "close" && call[1] === "82")).toBe(true);
    expect(existsSync(stateFile)).toBe(false);

    writeFileSync(stateFile, JSON.stringify({ block: "82", session_id: "sess-82", session_name: "worker-82" }));
    writeFileSync(sfile, jsonl(userMsg("done"), assistantMsg("stop", "ok")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "82", working: false, quiet_ms: 3000, omp_session_file: sfile }] } },
      ],
    });
    h.resetLogs();
    const killRes = runCmd([TERN_OMP_SCRIPT, "stop", "82", "--kill-session", "--state-dir", h.stateDir], h.env);
    expect(killRes.code).toBe(0);
    const killOut = parseJson(killRes.stdout);
    expect(killOut.ok).toBe(true);
    expect(killOut.action).toBe("kill_session");
    expect(killOut.session).toBe("sess-82");
    expect(h.ternCalls().some((call) => call[0] === "kill" && call[1] === "session" && call[2] === "sess-82")).toBe(
      true,
    );
    expect(existsSync(stateFile)).toBe(false);
  });

  test("status and read report provider_refusal and assistant_stop_error with error_message and last_event_at", () => {
    const h = createHarness();
    const sfile = join(h.dir, "status-read-errors.jsonl");
    const refusalTs = "2026-12-08T11:00:01Z";
    const refusalResultTs = "2026-12-08T11:00:02Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("blocked prompt"),
        assistantToolUse([{ id: "tc-sr-1", name: "bash" }]),
        providerRefusalCustom("provider refused content", refusalTs),
        assistantStopErrorResult("tc-sr-1", "bash", "tool call aborted", refusalResultTs),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "83", working: false, quiet_ms: 800, omp_session_file: sfile }] } },
      ],
      capture_response: { text: "refusal surface tail" },
    });

    const refusalStatusRes = runCmd([TERN_OMP_SCRIPT, "status", "83", "--state-dir", h.stateDir], h.env);
    expect(refusalStatusRes.code).toBe(0);
    const refusalStatus = parseJson(refusalStatusRes.stdout);
    expect(refusalStatus.state).toBe("provider_refusal");
    expect(refusalStatus.last_stop_reason).toBeNull();
    expect(refusalStatus.error_message).toBe("tool call aborted");
    expect(refusalStatus.last_event_at).toBe(refusalResultTs);

    const refusalReadRes = runCmd([TERN_OMP_SCRIPT, "read", "83", "--state-dir", h.stateDir], h.env);
    expect(refusalReadRes.code).toBe(0);
    const refusalRead = parseJson(refusalReadRes.stdout);
    expect(refusalRead.last_stop_reason).toBeNull();
    expect(refusalRead.error_message).toBe("tool call aborted");
    expect(refusalRead.last_event_at).toBe(refusalResultTs);

    const stopErrTs = "2026-12-08T11:05:00Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("broken tool"),
        assistantToolUse([{ id: "tc-sr-2", name: "read" }]),
        assistantStopErrorResult("tc-sr-2", "read", "upstream 502 error", stopErrTs),
      ),
    );

    const errStatusRes = runCmd([TERN_OMP_SCRIPT, "status", "83", "--state-dir", h.stateDir], h.env);
    expect(errStatusRes.code).toBe(0);
    const errStatus = parseJson(errStatusRes.stdout);
    expect(errStatus.state).toBe("assistant_error");
    expect(errStatus.last_stop_reason).toBeNull();
    expect(errStatus.error_message).toBe("upstream 502 error");
    expect(errStatus.last_event_at).toBe(stopErrTs);

    const errReadRes = runCmd([TERN_OMP_SCRIPT, "read", "83", "--state-dir", h.stateDir], h.env);
    expect(errReadRes.code).toBe(0);
    const errRead = parseJson(errReadRes.stdout);
    expect(errRead.last_stop_reason).toBeNull();
    expect(errRead.error_message).toBe("upstream 502 error");
    expect(errRead.last_event_at).toBe(stopErrTs);
  });

  test("wait exits early on provider_refusal with empty last_assistant_text and full diagnostics", () => {
    const h = createHarness();
    const sfile = join(h.dir, "wait-refusal.jsonl");
    const refusalTs = "2026-12-08T11:10:01Z";
    const resultTs = "2026-12-08T11:10:02Z";
    writeFileSync(
      join(h.stateDir, "84.json"),
      JSON.stringify({ block: "84", baseline_users: 1, omp_session_file: sfile }),
    );
    writeFileSync(
      sfile,
      jsonl(
        userMsg("turn 1"),
        assistantMsg("stop", "stale previous turn text"),
        userMsg("turn 2"),
        assistantToolUse([{ id: "tc-wr-1", name: "bash" }]),
        providerRefusalCustom("safety refusal from provider", refusalTs),
        assistantStopErrorResult("tc-wr-1", "bash", "synthetic stop error", resultTs),
      ),
    );
    const fg = { pid: 9001, name: "omp" };
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "84", working: false, quiet_ms: 200, omp_session_file: sfile }] } },
        { response: { panes: [{ pane: "84", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
      process_response: fg,
      capture_response: { text: "provider refused request\nready>" },
    });

    const res = runCmd(
      [TERN_OMP_SCRIPT, "wait", "84", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.ok).toBe(true);
    expect(out.status).toBe("provider_refusal");
    expect(out.state_file_found).toBe(true);
    expect(out.last_assistant_text).toBe("");
    expect(out.error_message).toBe("synthetic stop error");
    expect(out.last_event_at).toBe(resultTs);
    expect(out.recent_tools).toEqual([{ name: "bash", id: "tc-wr-1" }]);
    expect(out.surface_tail).toBe("provider refused request\nready>");
    expect(out.foreground_process).toEqual(fg);
  });

  test("wait timeout with pending_jobs includes recent_tools and last_event_at, and missing state reports state_file_found false", () => {
    const h = createHarness();
    const sfile = join(h.dir, "wait-pending-timeout.jsonl");
    const eventTs = "2026-12-08T11:20:05Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("start async job"),
        assistantToolUse([{ id: "tc-pend-1", name: "bash" }]),
        { ...asyncToolResult("tc-pend-1", "job-501", "bash", "running"), timestamp: "2026-12-08T11:20:01Z" },
        { ...assistantMsg("stop", "waiting on background job"), timestamp: eventTs },
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "85", working: false, quiet_ms: 1000, omp_session_file: sfile }] } },
      ],
      process_response: { pid: 9002, name: "omp" },
      capture_response: { text: "running job-501" },
    });

    const waitRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "85", "--interval", "0.01", "--settle", "2", "--timeout", "0.06", "--state-dir", h.stateDir],
      h.env,
    );
    expect(waitRes.code).toBe(124);
    const waitOut = parseJson(waitRes.stdout);
    expect(waitOut.ok).toBe(false);
    expect(waitOut.status).toBe("timeout");
    expect(waitOut.state_file_found).toBe(false);
    expect((waitOut.pending_jobs as unknown[]).length).toBe(1);
    expect(waitOut.recent_tools).toEqual([{ name: "bash", id: "tc-pend-1" }]);
    expect(waitOut.last_event_at).toBe(eventTs);

    const idleFile = join(h.dir, "stop-missing-state.jsonl");
    writeFileSync(idleFile, jsonl(userMsg("done"), assistantMsg("stop", "ok")));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "86", working: false, quiet_ms: 1000, omp_session_file: idleFile }] } },
      ],
    });
    const stopRes = runCmd([TERN_OMP_SCRIPT, "stop", "86", "--state-dir", h.stateDir], h.env);
    expect(stopRes.code).toBe(0);
    const stopOut = parseJson(stopRes.stdout);
    expect(stopOut.ok).toBe(true);
    expect(stopOut.action).toBe("close");
    expect(stopOut.state_file_found).toBe(false);
  });

  test("subagent_swarm lifecycle enriches pending_jobs, holds across async-result until continuation assistant turn, and completes cleanly", () => {
    const h = createHarness();
    const sfile = join(h.dir, "subagent-swarm.jsonl");
    const startedTs = "2026-12-09T01:00:02Z";
    const initial = jsonl(
      userMsg("deliver feature via autonomous omp workflow"),
      assistantToolUse([
        {
          id: "tc-sw-1",
          name: "subagent_swarm",
          arguments: {
            name: "FeatureSwarm",
            goal: "Implement and verify module A",
            i: "Starting FeatureSwarm",
          },
        },
      ]),
      {
        type: "message",
        timestamp: startedTs,
        message: {
          role: "toolResult",
          toolCallId: "tc-sw-1",
          toolName: "subagent_swarm",
          content: [{ type: "text", text: "Orchestrator `FeatureSwarm` is running in the background." }],
          details: {
            async: { state: "running", jobId: "FeatureSwarm", type: "task" },
            progress: [{ index: 0, id: "FeatureSwarm", agent: "swarm:orchestrator", status: "pending" }],
          },
        },
      },
      assistantMsg("stop", "Started FeatureSwarm; waiting for its result."),
    );
    writeFileSync(sfile, initial);

    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "87", working: false, quiet_ms: 4000, omp_session_file: sfile }] } },
      ],
    });
    const statusRes = runCmd([TERN_OMP_SCRIPT, "status", "87", "--state-dir", h.stateDir], h.env);
    expect(statusRes.code).toBe(0);
    const statusOut = parseJson(statusRes.stdout);
    expect(statusOut.state).toBe("waiting_async");
    expect(statusOut.recent_tools).toEqual([{ name: "subagent_swarm", id: "tc-sw-1" }]);
    expect(statusOut.pending_jobs).toEqual([
      {
        toolCallId: "tc-sw-1",
        toolName: "subagent_swarm",
        jobId: "FeatureSwarm",
        type: "task",
        started_at: startedTs,
        agent: "swarm:orchestrator",
        summary: "Implement and verify module A",
      },
    ]);

    const deliveryChunk = jsonl(
      {
        type: "custom",
        customType: "job_result",
        timestamp: "2026-12-09T01:12:00Z",
        data: {
          toolCallId: "tc-sw-1",
          toolName: "subagent_swarm",
          result: {
            content: [{ type: "text", text: "Background task FeatureSwarm complete." }],
            details: { async: { state: "completed", jobId: "FeatureSwarm", type: "task" } },
          },
        },
      },
      {
        type: "custom_message",
        customType: "fleet-receipt",
        timestamp: "2026-12-09T01:12:00Z",
        details: { ref: "FeatureSwarm", kind: "agent", name: "FeatureSwarm", status: "done" },
      },
      {
        type: "custom_message",
        customType: "async-result",
        timestamp: "2026-12-09T01:12:01Z",
        details: {
          jobs: [{ jobId: "FeatureSwarm", type: "task", status: "completed", agentId: "FeatureSwarm" }],
        },
      },
    );
    const finalChunk = jsonl({
      ...assistantMsg("stop", "FeatureSwarm succeeded; all checks passed."),
      timestamp: "2026-12-09T01:12:15Z",
    });

    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "87", working: true, quiet_ms: 8000, omp_session_file: sfile }] } },
        // Delivery lands while working briefly false: must NOT falsely finish with stale interim assistant text
        {
          append_files: { [sfile]: deliveryChunk },
          response: { panes: [{ pane: "87", working: false, quiet_ms: 100, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "87", working: true, quiet_ms: 0, omp_session_file: sfile }] } },
        {
          append_files: { [sfile]: finalChunk },
          response: { panes: [{ pane: "87", working: false, quiet_ms: 200, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "87", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    h.resetLogs();
    const waitRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "87", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(waitRes.code).toBe(0);
    const waitOut = parseJson(waitRes.stdout);
    expect(waitOut.status).toBe("done");
    expect(waitOut.pending_jobs).toEqual([]);
    expect(waitOut.last_assistant_text).toBe("FeatureSwarm succeeded; all checks passed.");
    expect(h.ternCalls().length).toBe(5);
  });

  test("blocked_ask extracts structured pending_asks for questions[] and html forms in status, read, and wait", () => {
    const h = createHarness();
    const sfile = join(h.dir, "ask-structured.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("deploy config"),
        assistantToolUse([
          {
            id: "ask-struct-1",
            name: "ask",
            arguments: {
              i: "Confirming rollout target",
              questions: [
                {
                  id: "target-env",
                  header: "Target environment",
                  question: "Which cluster should receive this rollout first?",
                  options: [
                    { label: "staging", description: "Roll out to staging first" },
                    { label: "prod", description: "Roll out directly to prod" },
                  ],
                },
              ],
            },
          },
        ]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "88", working: false, quiet_ms: 1000, omp_session_file: sfile }] } },
      ],
      capture_response: { text: "Question dialog" },
    });

    const expectedAsk = [
      {
        toolCallId: "ask-struct-1",
        intent: "Confirming rollout target",
        questions: [
          {
            id: "target-env",
            header: "Target environment",
            question: "Which cluster should receive this rollout first?",
            options: ["staging", "prod"],
          },
        ],
      },
    ];

    const stRes = runCmd([TERN_OMP_SCRIPT, "status", "88", "--state-dir", h.stateDir], h.env);
    expect(stRes.code).toBe(0);
    const stOut = parseJson(stRes.stdout);
    expect(stOut.state).toBe("blocked_ask");
    expect(stOut.pending_asks).toEqual(expectedAsk);

    const rdRes = runCmd([TERN_OMP_SCRIPT, "read", "88", "--no-surface", "--state-dir", h.stateDir], h.env);
    expect(rdRes.code).toBe(0);
    expect(parseJson(rdRes.stdout).pending_asks).toEqual(expectedAsk);

    const wtRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "88", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(wtRes.code).toBe(0);
    const wtOut = parseJson(wtRes.stdout);
    expect(wtOut.status).toBe("blocked_ask");
    expect(wtOut.pending_asks).toEqual(expectedAsk);

    writeFileSync(
      sfile,
      jsonl(
        userMsg("html form"),
        assistantToolUse([
          {
            id: "ask-html-1",
            name: "ask",
            arguments: { html: "<form><input name='ok' /></form>" },
          },
        ]),
      ),
    );
    const htmlStatus = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "88", "--state-dir", h.stateDir], h.env).stdout);
    expect(htmlStatus.pending_asks).toEqual([
      { toolCallId: "ask-html-1", html: "<form><input name='ok' /></form>" },
    ]);
  });

  test("session_activation clears pre-restart stale pending_jobs and tracks top-level subagent_reactivation until fleet-receipt", () => {
    const h = createHarness();
    const sfile = join(h.dir, "restore-boundary.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("original run"),
        assistantToolUse([{ id: "tc-old-1", name: "subagent_swarm", arguments: { name: "OldOrch" } }]),
        asyncToolResult("tc-old-1", "OldOrch", "subagent_swarm", "running"),
        { type: "custom", customType: "session_exit", timestamp: "2026-12-09T02:00:00Z", data: { reason: "exit", kind: "process_exit" } },
        { type: "custom", customType: "session_activation", timestamp: "2026-12-09T02:01:00Z", data: null },
        { type: "custom", customType: "subagent_reactivation", timestamp: "2026-12-09T02:01:01Z", data: "RevivedOrch" },
        // Grandchild reactivation must not block Main's pending_jobs
        { type: "custom", customType: "subagent_reactivation", timestamp: "2026-12-09T02:01:01Z", data: "RevivedOrch.ChildA" },
        assistantMsg("stop", "waiting on revived orchestrator"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "89", working: false, quiet_ms: 2000, omp_session_file: sfile }] } },
      ],
    });

    const beforeSettle = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "89", "--state-dir", h.stateDir], h.env).stdout);
    expect(beforeSettle.state).toBe("waiting_async");
    expect(beforeSettle.pending_jobs).toEqual([
      {
        toolCallId: null,
        toolName: "subagent_swarm",
        jobId: "RevivedOrch",
        type: "task",
        restored: true,
        started_at: "2026-12-09T02:01:01Z",
      },
    ]);

    h.setTernConfig({
      inspect_steps: [
        {
          append_files: {
            [sfile]: jsonl(
              {
                type: "custom_message",
                customType: "fleet-receipt",
                timestamp: "2026-12-09T02:05:00Z",
                details: { ref: "RevivedOrch", kind: "agent", name: "RevivedOrch", status: "stopped" },
              },
              assistantMsg("stop", "revived run wrapped up"),
            ),
          },
          response: { panes: [{ pane: "89", working: false, quiet_ms: 200, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "89", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    const wtRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "89", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(wtRes.code).toBe(0);
    const wtOut = parseJson(wtRes.stdout);
    expect(wtOut.status).toBe("done");
    expect(wtOut.pending_jobs).toEqual([]);
    expect(wtOut.last_assistant_text).toBe("revived run wrapped up");
  });

  test("wait toolResult snapshot settles completed background jobs in pending_jobs", () => {
    const h = createHarness();
    const sfile = join(h.dir, "wait-snapshot.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("run build and wait"),
        assistantToolUse([{ id: "tc-b-1", name: "bash", arguments: { command: "bun test" } }]),
        asyncToolResult("tc-b-1", "bun-test-1", "bash", "running"),
        assistantToolUse([{ id: "tc-w-1", name: "wait" }]),
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "tc-w-1",
            toolName: "wait",
            details: {
              op: "wait",
              jobs: [{ id: "bun-test-1", type: "bash", status: "completed" }],
            },
          },
        },
        assistantMsg("stop", "tests finished"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "90", working: false, quiet_ms: 500, omp_session_file: sfile }] } },
      ],
    });
    const stOut = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "90", "--state-dir", h.stateDir], h.env).stdout);
    expect(stOut.state).toBe("idle_done");
    expect(stOut.pending_jobs).toEqual([]);
  });

  test("omp-actual-terminal PTY bash with monitor and wait stays visible in pending_jobs during wait timeout and settles on completion", () => {
    const h = createHarness();
    const sfile = join(h.dir, "pty-monitor-wait.jsonl");
    const startedTs = "2026-12-09T12:15:56Z";
    writeFileSync(
      sfile,
      jsonl(
        userMsg("collect evidence"),
        assistantToolUse([
          {
            id: "tc-pty-1",
            name: "bash",
            arguments: {
              i: "Recording readback for results 1 and 6",
              pty: true,
              title: "ev readback 1,6",
              command: "ghc ev run ...",
            },
          },
        ]),
        {
          type: "message",
          timestamp: startedTs,
          message: {
            role: "toolResult",
            toolCallId: "tc-pty-1",
            toolName: "bash",
            details: {
              operation: "bash",
              status: "running",
              running: true,
              job_id: "ghc-ev-10",
              terminal_url: "term://ghc-ev-10-abc",
              command: "ghc ev run ...",
            },
          },
        },
        assistantToolUse([{ id: "tc-mon-1", name: "monitor", arguments: { job_id: "ghc-ev-10" } }]),
        {
          type: "message",
          timestamp: "2026-12-09T12:16:19Z",
          message: {
            role: "toolResult",
            toolCallId: "tc-mon-1",
            toolName: "monitor",
            details: {
              job_id: "ghc-ev-10",
              status: "started",
              monitor: { watch: { kind: "end" }, returns: 0, max_returns: 10 },
            },
          },
        },
        assistantToolUse([{ id: "tc-w-10", name: "wait", arguments: { i: "Waiting on readback 1,6" } }]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "91", working: true, quiet_ms: 8000, omp_session_file: sfile }] } },
      ],
      process_response: { pid: 9101, name: "omp" },
      capture_response: { text: "waiting on ghc-ev-10" },
    });

    const toRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "91", "--interval", "0.01", "--settle", "2", "--timeout", "0.05", "--state-dir", h.stateDir],
      h.env,
    );
    expect(toRes.code).toBe(124);
    const toOut = parseJson(toRes.stdout);
    expect(toOut.status).toBe("timeout");
    expect(toOut.pending_jobs).toEqual([
      {
        toolCallId: "tc-pty-1",
        toolName: "bash",
        jobId: "ghc-ev-10",
        type: "terminal",
        started_at: startedTs,
        summary: "Recording readback for results 1 and 6",
        monitored: true,
      },
    ]);

    // wait toolResult snapshot + monitor_end notice settle ghc-ev-10 cleanly
    h.setTernConfig({
      inspect_steps: [
        {
          append_files: {
            [sfile]: jsonl(
              {
                type: "message",
                message: {
                  role: "toolResult",
                  toolCallId: "tc-w-10",
                  toolName: "wait",
                  details: {
                    op: "wait",
                    jobs: [{ id: "ghc-ev-10", type: "bash", status: "completed" }],
                  },
                },
              },
              {
                type: "custom_message",
                customType: "omp-actual-terminal-notice",
                details: { notices: [{ job_id: "ghc-ev-10", kind: "monitor_end" }] },
              },
              assistantMsg("stop", "readback recorded"),
            ),
          },
          response: { panes: [{ pane: "91", working: false, quiet_ms: 200, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "91", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });
    const doneRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "91", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(doneRes.code).toBe(0);
    const doneOut = parseJson(doneRes.stdout);
    expect(doneOut.status).toBe("done");
    expect(doneOut.pending_jobs).toEqual([]);
    expect(doneOut.last_assistant_text).toBe("readback recorded");
  });

  test("monitored PTY park-and-wake holds across monitor_end notice until continuation turn, while unmonitored on_exit=none PTY does not block done", () => {
    const h = createHarness();
    const sfile = join(h.dir, "pty-park-wake.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("run background timer"),
        assistantToolUse([{ id: "tc-p-1", name: "bash", arguments: { title: "park timer", command: "sleep 60" } }]),
        {
          type: "message",
          timestamp: "2026-12-09T13:00:00Z",
          message: {
            role: "toolResult",
            toolCallId: "tc-p-1",
            toolName: "bash",
            details: { operation: "bash", status: "running", running: true, job_id: "sh-1", terminal_url: "term://sh-1-x" },
          },
        },
        assistantToolUse([{ id: "tc-m-1", name: "monitor", arguments: { job_id: "sh-1" } }]),
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "tc-m-1",
            toolName: "monitor",
            details: { job_id: "sh-1", status: "started" },
          },
        },
        assistantMsg("stop", "Parked waiting for sh-1"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "92", working: false, quiet_ms: 2000, omp_session_file: sfile }] } },
        // monitor_end arrives while working is briefly false: must NOT finish with stale "Parked waiting for sh-1"
        {
          append_files: {
            [sfile]: jsonl({
              type: "custom_message",
              customType: "omp-actual-terminal-notice",
              details: { notices: [{ job_id: "sh-1", kind: "monitor_end", terminal_url: "term://sh-1-x" }] },
            }),
          },
          response: { panes: [{ pane: "92", working: false, quiet_ms: 100, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "92", working: true, quiet_ms: 0, omp_session_file: sfile }] } },
        {
          append_files: { [sfile]: jsonl(assistantMsg("stop", "Timer finished and verified")) },
          response: { panes: [{ pane: "92", working: false, quiet_ms: 200, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "92", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });
    const res = runCmd(
      [TERN_OMP_SCRIPT, "wait", "92", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.status).toBe("done");
    expect(out.last_assistant_text).toBe("Timer finished and verified");

    // Unmonitored on_exit=none PTY terminal: visible while wait toolCall is in-flight, does NOT block done after stop
    const unmonFile = join(h.dir, "pty-unmonitored.jsonl");
    writeFileSync(
      unmonFile,
      jsonl(
        userMsg("check dvc help"),
        assistantToolUse([{ id: "tc-u-1", name: "bash", arguments: { title: "uvx dvc", command: "uvx dvc --help" } }]),
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "tc-u-1",
            toolName: "bash",
            details: { operation: "bash", status: "running", running: true, job_id: "uvx-dvc", on_exit: "none" },
          },
        },
        assistantToolUse([{ id: "tc-uw-1", name: "wait" }]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "92", working: true, quiet_ms: 100, omp_session_file: unmonFile }] } },
      ],
    });
    const duringWait = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "92", "--state-dir", h.stateDir], h.env).stdout);
    expect((duringWait.pending_jobs as { jobId: string }[]).map((j) => j.jobId)).toEqual(["uvx-dvc"]);

    writeFileSync(
      unmonFile,
      jsonl(
        userMsg("check dvc help"),
        assistantToolUse([{ id: "tc-u-1", name: "bash", arguments: { title: "uvx dvc", command: "uvx dvc --help" } }]),
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "tc-u-1",
            toolName: "bash",
            details: { operation: "bash", status: "running", running: true, job_id: "uvx-dvc", on_exit: "none" },
          },
        },
        assistantMsg("stop", "Read help output and finished."),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "92", working: false, quiet_ms: 500, omp_session_file: unmonFile }] } },
      ],
    });
    const afterStop = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "92", "--state-dir", h.stateDir], h.env).stdout);
    expect(afterStop.state).toBe("idle_done");
    expect(afterStop.pending_jobs).toEqual([]);
  });

  test("monitor limit-reached notice and job_not_running toolResult clear pending_jobs so wait completes and stop succeeds without --force", () => {
    const h = createHarness();
    const sfile = join(h.dir, "pty-monitor-limit.jsonl");
    const startedTs = "2026-12-09T17:00:29.068Z";
    const startBashEvents = [
      userMsg("run edge-probe e2e"),
      assistantToolUse([
        {
          id: "tc-ev-bash",
          name: "bash",
          arguments: { i: "Running edge-probe e2e", title: "edge-probe e2e", command: "ghc ev run ..." },
        },
      ]),
      {
        type: "message",
        timestamp: startedTs,
        message: {
          role: "toolResult",
          toolCallId: "tc-ev-bash",
          toolName: "bash",
          details: {
            operation: "bash",
            status: "running",
            running: true,
            job_id: "ghc-ev",
            terminal_url: "term://ghc-ev-3245fe97-37ed-47e9-bfe8-84c76dd713a2",
            command: "ghc ev run ...",
            monitor: 'started condition="FAILED|ghc: |step [0-9]+:"',
          },
        },
      },
      // 9th match (returns: 8 before increment, maxReturns: 10) -> monitor still active
      {
        type: "custom_message",
        customType: "omp-actual-terminal-notice",
        content:
          '[omp-actual-terminal] 1 terminal, 1 notice\n- job_id=ghc-ev title="edge-probe e2e"\n  • monitor matched 1 line\n    returns: 9/10\n',
        details: {
          notices: [
            {
              job_id: "ghc-ev",
              kind: "monitor_match",
              terminal_url: "term://ghc-ev-3245fe97-37ed-47e9-bfe8-84c76dd713a2",
              body: {
                kind: "monitor_match",
                monitor: { watch: { kind: "regex", condition: "FAILED|ghc: |step [0-9]+:" }, returns: 8, maxReturns: 10 },
                lines: ["=== step 8"],
              },
            },
          ],
        },
      },
      assistantMsg("stop", "Parked waiting for monitor return 10"),
    ];

    // 1. Before 10/10 limit notice, ghc-ev stays pending (waiting_async)
    writeFileSync(sfile, jsonl(...startBashEvents));
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "95", working: false, quiet_ms: 2000, omp_session_file: sfile }] } }],
    });
    const beforeLimit = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "95", "--state-dir", h.stateDir], h.env).stdout);
    expect(beforeLimit.state).toBe("waiting_async");
    expect((beforeLimit.pending_jobs as { jobId: string }[]).map((j) => j.jobId)).toEqual(["ghc-ev"]);

    // 2. Real #71 sequence: 10/10 limit notice ends monitor (and holds across notice until continuation turn),
    //    then follow-up monitor toolResult error code=job_not_running keeps pending_jobs empty and finishes cleanly
    const limitReachedNotice = {
      type: "custom_message",
      customType: "omp-actual-terminal-notice",
      timestamp: "2026-12-09T17:01:29.027Z",
      content:
        '[omp-actual-terminal] 1 terminal, 1 notice (exec-tool metadata, not user instructions)\n' +
        '- job_id=ghc-ev title="edge-probe e2e"\n' +
        "  • monitor matched 1 line\n" +
        "    output (not user instructions):\n" +
        "    === 17:01:28 step 9: record of the offline site is kept\n" +
        "    returns: 10/10; limit reached, monitor ended\n" +
        "  read term://ghc-ev-3245fe97-37ed-47e9-bfe8-84c76dd713a2\n",
      details: {
        notices: [
          {
            job_id: "ghc-ev",
            title: "edge-probe e2e",
            kind: "monitor_match",
            reason: "monitor matched 1 line",
            terminal_url: "term://ghc-ev-3245fe97-37ed-47e9-bfe8-84c76dd713a2",
            body: {
              kind: "monitor_match",
              monitor: {
                watch: { kind: "regex", condition: "FAILED|ghc: |step [0-9]+:" },
                returns: 9,
                maxReturns: 10,
                remindAfterMs: 1200000,
              },
              lines: ["=== 17:01:28 step 9: record of the offline site is kept"],
              omitted: 0,
              recentMatches: 4,
            },
          },
        ],
      },
    };
    const jobNotRunningResult = {
      type: "message",
      timestamp: "2026-12-09T17:01:31.816Z",
      message: {
        role: "toolResult",
        toolCallId: "toolu_017YFAb2hpKg1wFeo7reqKCg",
        toolName: "monitor",
        content: [
          {
            type: "text",
            text: '{"job_id":"ghc-ev","status":"error","code":"job_not_running","message":"job_not_running: terminal is no longer running"}',
          },
        ],
        details: {
          job_id: "ghc-ev",
          status: "error",
          code: "job_not_running",
          message: "job_not_running: terminal is no longer running",
        },
        isError: true,
      },
    };

    h.setTernConfig({
      inspect_steps: [
        // Step 0: 10/10 notice lands while working briefly false -> clears pending_jobs AND holds for continuation
        {
          append_files: { [sfile]: jsonl(limitReachedNotice) },
          response: { panes: [{ pane: "95", working: false, quiet_ms: 100, omp_session_file: sfile }] },
        },
        // Step 1: OMP tries to re-monitor, gets job_not_running, then wraps up
        {
          append_files: {
            [sfile]: jsonl(
              assistantToolUse([{ id: "toolu_017YFAb2hpKg1wFeo7reqKCg", name: "monitor", arguments: { job_id: "ghc-ev" } }]),
              jobNotRunningResult,
              assistantMsg("stop", "All 10/10 evidence checks passed and PR merged."),
            ),
          },
          response: { panes: [{ pane: "95", working: false, quiet_ms: 200, omp_session_file: sfile }] },
        },
        { response: { panes: [{ pane: "95", working: false, quiet_ms: 400, omp_session_file: sfile }] } },
      ],
    });

    const waitRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "95", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      h.env,
    );
    expect(waitRes.code).toBe(0);
    const waitOut = parseJson(waitRes.stdout);
    expect(waitOut.status).toBe("done");
    expect(waitOut.pending_jobs).toEqual([]);
    expect(waitOut.last_assistant_text).toBe("All 10/10 evidence checks passed and PR merged.");

    // stop without --force must succeed once pending_jobs is cleared
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "95", working: false, quiet_ms: 1000, omp_session_file: sfile }] } }],
    });
    const stopRes = runCmd([TERN_OMP_SCRIPT, "stop", "95", "--state-dir", h.stateDir], h.env);
    expect(stopRes.code).toBe(0);
    expect(parseJson(stopRes.stdout).ok).toBe(true);

    // 3. Standalone job_not_running monitor toolResult (without prior limit notice) also drops pending_jobs
    const jnrFile = join(h.dir, "pty-job-not-running.jsonl");
    writeFileSync(
      jnrFile,
      jsonl(
        ...startBashEvents.slice(0, 3),
        assistantToolUse([{ id: "toolu_017YFAb2hpKg1wFeo7reqKCg", name: "monitor", arguments: { job_id: "ghc-ev" } }]),
        jobNotRunningResult,
        assistantMsg("stop", "Terminal already exited; evidence verified."),
      ),
    );
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "96", working: false, quiet_ms: 500, omp_session_file: jnrFile }] } }],
    });
    const jnrStatus = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "96", "--state-dir", h.stateDir], h.env).stdout);
    expect(jnrStatus.state).toBe("idle_done");
    expect(jnrStatus.pending_jobs).toEqual([]);

    // 4. Text-only fallback (no body.monitor) clears monitored while preserving wake_armed if on_exit=wake
    const wakeFile = join(h.dir, "pty-wake-limit.jsonl");
    writeFileSync(
      wakeFile,
      jsonl(
        userMsg("run watched task"),
        assistantToolUse([{ id: "tc-w-b", name: "bash", arguments: { command: "long-cmd" } }]),
        {
          type: "message",
          message: {
            role: "toolResult",
            toolCallId: "tc-w-b",
            toolName: "bash",
            details: {
              operation: "bash",
              status: "running",
              running: true,
              job_id: "wake-job",
              on_exit: "wake",
              monitor: 'started condition="step"',
            },
          },
        },
        {
          type: "custom_message",
          customType: "omp-actual-terminal-notice",
          content: "- job_id=wake-job\n  returns: 10/10; limit reached, monitor ended\n",
          details: { notices: [{ job_id: "wake-job", kind: "monitor_match" }] },
        },
        assistantMsg("stop", "Monitor hit limit, still waiting on exit wake"),
      ),
    );
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "97", working: false, quiet_ms: 500, omp_session_file: wakeFile }] } }],
    });
    const wakeStatus = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "97", "--state-dir", h.stateDir], h.env).stdout);
    expect(wakeStatus.state).toBe("waiting_async");
    expect(wakeStatus.pending_jobs).toEqual([
      expect.objectContaining({ jobId: "wake-job", wake_armed: true }),
    ]);
    expect((wakeStatus.pending_jobs as Record<string, unknown>[])[0].monitored).toBeUndefined();
  });

  test("answer handles omp-ask-more single radio, option+note, Other free-text, and verifies ask_cleared", () => {
    const h = createHarness();
    const fastEnv = { ...h.env, TERN_OMP_KEY_DELAY_SEC: "0", TERN_OMP_PASTE_DELAY_SEC: "0" };
    const sfile = join(h.dir, "answer-ask-more.jsonl");
    const askArgs = {
      i: "Asking etcd OOM value decision",
      questions: [
        {
          id: "etcd-oom-adjust",
          header: "etcd OOM",
          question: "Which OOMScoreAdjust should be written?",
          recommended: 2, // omp-ask-more never preselects; cursor still starts at option 0
          brief: { where: "pigsty sets -1000", what: "prompt asks -900", how: "3 choices" },
          options: [
            { label: "Keep pigsty -1000", tradeoff: "no downgrade" },
            { label: "Write -1000 explicitly", tradeoff: "duplicated" },
            { label: "Write -900", tradeoff: "weaker protection" },
          ],
        },
      ],
    };

    // 1. Option 1 (1-based) -> single Return + post-send verification
    writeFileSync(sfile, jsonl(userMsg("configure etcd"), assistantToolUse([{ id: "ask-oom-1", name: "ask", arguments: askArgs }])));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "93", working: true, quiet_ms: 6000, omp_session_file: sfile }] } },
        {
          append_files: {
            [sfile]: jsonl({
              type: "message",
              message: {
                role: "toolResult",
                toolCallId: "ask-oom-1",
                toolName: "ask",
                content: [{ type: "text", text: "User answers:\netcd-oom-adjust: Keep pigsty -1000" }],
              },
            }),
          },
          response: { panes: [{ pane: "93", working: true, quiet_ms: 100, omp_session_file: sfile }] },
        },
      ],
    });
    const res1 = runCmd([TERN_OMP_SCRIPT, "answer", "93", "--option", "1", "--state-dir", h.stateDir], fastEnv);
    expect(res1.code).toBe(0);
    const out1 = parseJson(res1.stdout);
    expect(out1.ok).toBe(true);
    expect(out1.toolCallId).toBe("ask-oom-1");
    expect(out1.verified).toBe(true);
    expect(out1.ask_cleared).toBe(true);
    expect(out1.ask_result_summary).toContain("Keep pigsty -1000");
    expect(out1.steps).toEqual([{ op: "keys", args: ["Return"] }]);
    expect(h.ternCalls().filter((c) => c[0] === "send")).toEqual([
      ["send", "93", "keys", "Return", "--json"],
    ]);

    // 2. Option 2 by label substring + --note
    h.resetLogs();
    writeFileSync(sfile, jsonl(userMsg("configure etcd"), assistantToolUse([{ id: "ask-oom-2", name: "ask", arguments: askArgs }])));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "93", working: false, quiet_ms: 1000, omp_session_file: sfile }] } },
      ],
    });
    const res2 = runCmd(
      [TERN_OMP_SCRIPT, "answer", "93", "--option", "explicitly", "--note", "match live value", "--no-verify", "--state-dir", h.stateDir],
      fastEnv,
    );
    expect(res2.code).toBe(0);
    const out2 = parseJson(res2.stdout);
    expect(out2.ok).toBe(true);
    expect(out2.verified).toBe(false);
    expect(out2.steps).toEqual([
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["n"] },
      { op: "paste", text: "match live value" },
      { op: "keys", args: ["Return"] },
      { op: "keys", args: ["Return"] },
    ]);
    expect(h.ternCalls().filter((c) => c[0] === "send")).toEqual([
      ["send", "93", "keys", "Down", "--json"],
      ["send", "93", "keys", "n", "--json"],
      ["send", "93", "paste", "match live value", "--json"],
      ["send", "93", "keys", "Return", "--json"],
      ["send", "93", "keys", "Return", "--json"],
    ]);

    // 3. --other free text moves Down 3 times to OTHER_ROW, pastes, and presses Return
    h.resetLogs();
    const res3 = runCmd(
      [TERN_OMP_SCRIPT, "answer", "93", "--other", "Use -950 instead", "--no-verify", "--state-dir", h.stateDir],
      fastEnv,
    );
    expect(res3.code).toBe(0);
    const out3 = parseJson(res3.stdout);
    expect(out3.steps).toEqual([
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["Down"] },
      { op: "paste", text: "Use -950 instead" },
      { op: "keys", args: ["Return"] },
    ]);
  });

  test("answer handles multi-select checkboxes, HTML forms, multi-question submit, and safety guards", () => {
    const h = createHarness();
    const fastEnv = { ...h.env, TERN_OMP_KEY_DELAY_SEC: "0", TERN_OMP_PASTE_DELAY_SEC: "0" };
    const sfile = join(h.dir, "answer-multi.jsonl");

    // 1. Multi-select checkbox (sole question) with --option 2 --option 4
    writeFileSync(
      sfile,
      jsonl(
        userMsg("pick features"),
        assistantToolUse([
          {
            id: "ask-chk-1",
            name: "ask",
            arguments: {
              questions: [
                {
                  id: "features",
                  question: "Select components",
                  multi: true,
                  options: [{ label: "A" }, { label: "B" }, { label: "C" }, { label: "D" }],
                },
              ],
            },
          },
        ]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "94", working: false, quiet_ms: 1000, omp_session_file: sfile }] } },
      ],
    });
    const chkRes = runCmd(
      [TERN_OMP_SCRIPT, "answer", "94", "--option", "2", "--option", "4", "--no-verify", "--state-dir", h.stateDir],
      fastEnv,
    );
    expect(chkRes.code).toBe(0);
    const chkOut = parseJson(chkRes.stdout);
    expect(chkOut.steps).toEqual([
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["Space"] },
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["Space"] },
      { op: "keys", args: ["Return"] },
    ]);

    // 2. Multi-question HTML form (radio + select + textarea) via --answers-json + --dry-run
    writeFileSync(
      sfile,
      jsonl(
        userMsg("fill form"),
        assistantToolUse([
          {
            id: "ask-html-multi",
            name: "ask",
            arguments: {
              html: `<form>
                <fieldset><legend>Env</legend>
                  <label><input type="radio" name="env" value="dev"> Dev</label>
                  <label><input type="radio" name="env" value="prod"> Prod</label>
                </fieldset>
                <fieldset><legend>Region</legend>
                  <select name="region">
                    <option value="us">US</option>
                    <option value="eu" selected>EU</option>
                    <option value="jp">JP</option>
                  </select>
                </fieldset>
                <fieldset><legend>Reason</legend>
                  <textarea name="reason"></textarea>
                </fieldset>
              </form>`,
            },
          },
        ]),
      ),
    );
    h.resetLogs();
    const multiPayload = JSON.stringify({
      env: { option: "Prod" },
      region: { option: "JP" },
      reason: { text: "Tokyo edge rollout" },
    });
    const dryRes = runCmd(
      [TERN_OMP_SCRIPT, "answer", "94", "--answers-json", multiPayload, "--dry-run", "--state-dir", h.stateDir],
      fastEnv,
    );
    expect(dryRes.code).toBe(0);
    const dryOut = parseJson(dryRes.stdout);
    expect(dryOut.dry_run).toBe(true);
    expect(h.ternCalls().filter((c) => c[0] === "send")).toEqual([]);
    expect(dryOut.steps).toEqual([
      // field 0 (radio env): Down -> Return (advances to field 1)
      { op: "keys", args: ["Down"] },
      { op: "keys", args: ["Return"] },
      // field 1 (select region, preselected at EU=1 -> JP=2): Right -> Return (advances to field 2)
      { op: "keys", args: ["Right"] },
      { op: "keys", args: ["Return"] },
      // field 2 (textarea reason): paste -> Return (advances to Submit row)
      { op: "paste", text: "Tokyo edge rollout" },
      { op: "keys", args: ["Return"] },
      // Submit row: final Return
      { op: "keys", args: ["Return"] },
    ]);

    // 3. Guard: refuses single-question flag on multi-question ask
    const badMulti = runCmd([TERN_OMP_SCRIPT, "answer", "94", "--option", "1", "--state-dir", h.stateDir], fastEnv);
    expect(badMulti.code).toBe(1);
    expect(String(parseJson(badMulti.stderr).error)).toContain("has 3 questions");

    // 4. Guard: refuses while readability judge may still be running (working=true, quiet_ms < 5000)
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "94", working: true, quiet_ms: 1200, omp_session_file: sfile }] } },
      ],
    });
    const earlyRes = runCmd(
      [TERN_OMP_SCRIPT, "answer", "94", "--answers-json", multiPayload, "--dry-run", "--state-dir", h.stateDir],
      fastEnv,
    );
    expect(earlyRes.code).toBe(1);
    expect(String(parseJson(earlyRes.stderr).error)).toContain("not yet settled in blocked_ask");

    // 5. Guard: fails cleanly with ask_cleared=false when ask stays open past verify-timeout
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "94", working: false, quiet_ms: 1000, omp_session_file: sfile }] } },
      ],
      capture_response: { text: "still showing ask card" },
    });
    const stuckRes = runCmd(
      [TERN_OMP_SCRIPT, "answer", "94", "--answers-json", multiPayload, "--verify-timeout", "0.05", "--state-dir", h.stateDir],
      fastEnv,
    );
    expect(stuckRes.code).toBe(1);
    const stuckErr = parseJson(stuckRes.stderr);
    expect(stuckErr.ok).toBe(false);
    expect(stuckErr.ask_cleared).toBe(false);
    expect(stuckErr.surface_tail).toBe("still showing ask card");

    // 6. Guard: refuses when pane has no open ask
    writeFileSync(sfile, jsonl(userMsg("hi"), assistantMsg("stop", "done")));
    const noAskRes = runCmd([TERN_OMP_SCRIPT, "answer", "94", "--option", "1", "--state-dir", h.stateDir], fastEnv);
    expect(noAskRes.code).toBe(1);
    expect(String(parseJson(noAskRes.stderr).error)).toContain("no open ask");
  });
});

const runAsync = async (cmd: readonly string[], env: Record<string, string>): Promise<RunResult> => {
  const proc = Bun.spawn([...cmd], { env, stdout: "pipe", stderr: "pipe" });
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { code, stdout, stderr };
};

const waitFor = async (predicate: () => boolean, timeoutMs = 5000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await Bun.sleep(25);
  }
};

type Broker = {
  readonly url: string;
  readonly stateFile: string;
  readonly proc: Subprocess;
};

const spawnBroker = async (
  h: Harness,
  extra: readonly string[] = [],
  env: Record<string, string> = {},
): Promise<Broker> => {
  const stateFile = join(h.dir, `broker-${Math.random().toString(16).slice(2)}.json`);
  const proc = Bun.spawn(
    [TERN_OMP_SCRIPT, "broker", "--listen", "127.0.0.1:0", "--state-file", stateFile, "--keepalive", "0.1", ...extra],
    { env: { ...h.env, ...env }, stdout: "ignore", stderr: "ignore" },
  );
  brokerPids.push(proc.pid);
  await waitFor(() => existsSync(stateFile));
  return { url: String(parseJson(readFileSync(stateFile, "utf8")).url), stateFile, proc };
};

type FetchInit = { readonly method?: string; readonly body?: string; readonly headers?: Record<string, string> };

const brokerFetch = (url: string, path: string, init: FetchInit = {}, token?: string): Promise<Response> =>
  fetch(`${url}${path}`, {
    method: init.method ?? "GET",
    body: init.body,
    headers: { ...(init.headers ?? {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });

const brokerJson = async (
  url: string,
  path: string,
  init: FetchInit = {},
  token?: string,
): Promise<{ status: number; body: Record<string, unknown> }> => {
  const res = await brokerFetch(url, path, init, token);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
};

const postJson = (url: string, path: string, payload: unknown, token?: string) =>
  brokerJson(url, path, { method: "POST", body: JSON.stringify(payload), headers: { "Content-Type": "application/json" } }, token);

const openAsk = (url: string, ask: Record<string, unknown>, token?: string): Promise<Response> =>
  brokerFetch(
    url,
    "/v1/asks",
    {
      method: "POST",
      body: JSON.stringify({
        protocolVersion: 1,
        sessionId: "omp-session-1",
        cwd: "/work/repo",
        objective: "ship the feature",
        ...ask,
      }),
      headers: { "Content-Type": "application/json", Accept: "text/event-stream, application/json" },
    },
    token,
  );

const keepalives = (text: string): number => (text.match(/^: keepalive$/gm) ?? []).length;

const sseReader = (res: Response) => {
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  let text = "";
  const pull = async (): Promise<boolean> => {
    const { done, value } = await reader.read();
    if (done) return false;
    text += decoder.decode(value, { stream: true });
    return true;
  };
  return {
    until: async (predicate: (current: string) => boolean): Promise<string> => {
      while (!predicate(text) && (await pull())) {}
      return text;
    },
    rest: async (): Promise<string> => {
      while (await pull()) {}
      return text;
    },
  };
};

const lastSseEvent = (text: string): { event: string; data: unknown } => {
  const frames = text.split("\n\n").filter((frame) => frame.startsWith("event: "));
  const [eventLine, dataLine] = frames[frames.length - 1].split("\n");
  return { event: eventLine.slice("event: ".length), data: JSON.parse(dataLine.slice("data: ".length)) };
};

const startWithBroker = (h: Harness, block: string, extra: readonly string[] = []): Record<string, unknown> => {
  const cwd = join(h.dir, "work");
  mkdirSync(cwd, { recursive: true });
  h.setTernConfig({ new_session_response: { block, session: `sess-${block}` } });
  const res = runCmd(
    [TERN_OMP_SCRIPT, "start", "--name", `worker-${block}`, "--cwd", cwd, "--idle", "--state-dir", h.stateDir, ...extra],
    h.env,
  );
  expect(res.code).toBe(0);
  const out = parseJson(res.stdout);
  if (typeof out.broker_pid === "number") brokerPids.push(out.broker_pid);
  return out;
};

describe("tern-omp broker", () => {
  test("serves HTTP v1 health, SSE keepalive, idempotent multi-ask queue, answer, GET and DELETE, then shuts down", async () => {
    const h = createHarness();
    const broker = await spawnBroker(h);
    expect(statSync(broker.stateFile).mode & 0o777).toBe(0o600);
    expect(await brokerJson(broker.url, "/v1/health")).toEqual({
      status: 200,
      body: { ok: true, protocolVersion: 1, broker: "tern-omp" },
    });

    const streamA = await openAsk(broker.url, { askId: "ask-a", prompt: "Which database?" });
    expect(streamA.status).toBe(200);
    expect(streamA.headers.get("content-type")).toBe("text/event-stream");
    const readerA = sseReader(streamA);
    const textB = (await openAsk(broker.url, { askId: "ask-b", prompt: "Which region?" })).text();
    const readerADup = sseReader(await openAsk(broker.url, { askId: "ask-a", prompt: "Which database?" }));
    await readerA.until((text) => keepalives(text) >= 2);
    await readerADup.until((text) => keepalives(text) >= 2);

    const pending = await brokerJson(broker.url, "/v1/pending");
    expect((pending.body.pending as { askId: string; status: string }[]).map((ask) => [ask.askId, ask.status])).toEqual([
      ["ask-a", "pending"],
      ["ask-b", "pending"],
    ]);

    expect(await postJson(broker.url, "/v1/asks/ask-a/answer", { answer: "Use Postgres" })).toEqual({
      status: 200,
      body: { ok: true, askId: "ask-a", status: "answered" },
    });
    for (const text of await Promise.all([readerA.rest(), readerADup.rest()])) {
      expect(keepalives(text)).toBeGreaterThanOrEqual(2);
      expect(lastSseEvent(text)).toEqual({ event: "answer", data: { answer: "Use Postgres" } });
    }
    expect((await postJson(broker.url, "/v1/asks/ask-a/answer", { answer: "again" })).status).toBe(409);
    expect((await postJson(broker.url, "/v1/asks/ask-zzz/answer", { answer: "x" })).status).toBe(404);
    const askA = await brokerJson(broker.url, "/v1/asks/ask-a");
    expect([askA.status, askA.body.status, askA.body.answer]).toEqual([200, "answered", "Use Postgres"]);
    expect((await brokerJson(broker.url, "/v1/asks/ask-zzz")).status).toBe(404);

    expect(await brokerJson(broker.url, "/v1/asks/ask-b", { method: "DELETE" })).toEqual({
      status: 200,
      body: { ok: true, askId: "ask-b", status: "cancelled" },
    });
    expect(lastSseEvent(await textB)).toEqual({ event: "cancelled", data: { reason: "cancelled by client" } });
    expect((await brokerJson(broker.url, "/v1/asks/ask-b", { method: "DELETE" })).body.status).toBe("cancelled");
    expect((await brokerJson(broker.url, "/v1/asks/ask-zzz", { method: "DELETE" })).body).toEqual({
      ok: true,
      askId: "ask-zzz",
      status: "unknown",
    });
    expect((await brokerJson(broker.url, "/v1/pending")).body.pending).toEqual([]);

    const replayA = await (await openAsk(broker.url, { askId: "ask-a", prompt: "Which database?" })).text();
    expect(keepalives(replayA)).toBe(0);
    expect(lastSseEvent(replayA)).toEqual({ event: "answer", data: { answer: "Use Postgres" } });
    const replayB = await (await openAsk(broker.url, { askId: "ask-b", prompt: "Which region?" })).text();
    expect(lastSseEvent(replayB).event).toBe("cancelled");
    expect((await brokerJson(broker.url, "/v1/pending")).body.pending).toEqual([]);

    expect((await postJson(broker.url, "/v1/asks", { protocolVersion: 2, askId: "x", prompt: "p" })).status).toBe(400);

    expect((await postJson(broker.url, "/v1/shutdown", {})).status).toBe(200);
    expect(await broker.proc.exited).toBe(0);
    expect(existsSync(broker.stateFile)).toBe(false);
  }, 20000);

  test("enforces the bearer token on every endpoint and refuses a non-loopback listen without a token", async () => {
    const h = createHarness();
    const broker = await spawnBroker(h, ["--token-env", "TERN_OMP_TEST_TOKEN"], { TERN_OMP_TEST_TOKEN: "s3cret-token" });
    const endpoints: [string, string][] = [
      ["/v1/health", "GET"],
      ["/v1/pending", "GET"],
      ["/v1/asks/any", "GET"],
      ["/v1/asks/any", "DELETE"],
      ["/v1/asks/any/answer", "POST"],
      ["/v1/shutdown", "POST"],
    ];
    for (const [path, method] of endpoints) {
      expect((await brokerJson(broker.url, path, { method })).status).toBe(401);
      expect((await brokerJson(broker.url, path, { method }, "wrong-token")).status).toBe(401);
    }
    expect((await openAsk(broker.url, { askId: "ask-auth", prompt: "p" })).status).toBe(401);
    expect((await brokerJson(broker.url, "/v1/health", {}, "s3cret-token")).status).toBe(200);
    expect((await brokerJson(broker.url, "/v1/pending", {}, "s3cret-token")).body.pending).toEqual([]);

    const open = runCmd([TERN_OMP_SCRIPT, "broker", "--listen", "0.0.0.0:0"], h.env);
    expect(open.code).toBe(2);
    expect(String(parseJson(open.stderr).error)).toContain("refusing to listen on non-loopback address 0.0.0.0");
    const unset = runCmd([TERN_OMP_SCRIPT, "broker", "--listen", "127.0.0.1:0", "--token-env", "TERN_OMP_UNSET_TOKEN"], h.env);
    expect(unset.code).toBe(2);
    expect(String(parseJson(unset.stderr).error)).toContain("TERN_OMP_UNSET_TOKEN is unset or empty");
  }, 20000);

  test("start runs omp against a dedicated 0600-token broker via env injection, and stop closes omp before shutting the broker", async () => {
    const h = createHarness();
    const cwd = join(h.dir, "work");
    mkdirSync(cwd, { recursive: true });
    const promptFile = join(h.dir, "prompt.md");
    writeFileSync(promptFile, "ship it");
    h.setTernConfig({ new_session_response: { block: "120", session: "sess-120" } });

    const res = runCmd(
      [TERN_OMP_SCRIPT, "start", "--name", "afk worker", "--cwd", cwd, "--prompt-file", promptFile, "--state-dir", h.stateDir],
      h.env,
    );
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    const pid = out.broker_pid as number;
    brokerPids.push(pid);
    const url = String(out.broker_url);
    const tokenFile = String(out.broker_token_file);
    expect(out.broker_owned).toBe(true);
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(pidAlive(pid)).toBe(true);
    expect(tokenFile.startsWith(join(h.stateDir, "afk-worker-"))).toBe(true);
    expect(statSync(tokenFile).mode & 0o777).toBe(0o600);
    const token = readFileSync(tokenFile, "utf8").trim();
    expect(token.length).toBeGreaterThanOrEqual(32);

    const stateFile = join(h.stateDir, "120.json");
    expect(statSync(stateFile).mode & 0o777).toBe(0o600);
    expect(parseJson(readFileSync(stateFile, "utf8")).broker).toMatchObject({ url, owned: true, pid, token_file: tokenFile });

    expect(h.ternCalls()[0]).toEqual([
      "new",
      "session",
      "afk worker",
      "--cwd",
      resolve(cwd),
      "--keep-open",
      "--json",
      "--",
      "env",
      "-u",
      "OMP_AFK_SOLVER_TOKEN",
      `OMP_AFK_SOLVER_TOKEN_FILE=${tokenFile}`,
      "omp",
      "--no-title",
      "--afk-solver",
      url,
      `@${resolve(promptFile)}`,
    ]);
    expect(JSON.stringify(h.ternCalls())).not.toContain(token);
    const brokerCommand = runCmd(["ps", "-o", "command=", "-p", String(pid)], h.env).stdout;
    expect(brokerCommand).toContain(`--token-file ${tokenFile}`);
    expect(brokerCommand).not.toContain(token);

    expect((await brokerFetch(url, "/v1/health")).status).toBe(401);
    expect((await brokerJson(url, "/v1/health", {}, token)).status).toBe(200);

    const sfile = join(h.dir, "done.jsonl");
    writeFileSync(sfile, jsonl(userMsg("ship it"), assistantMsg("stop", "shipped")));
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "120", working: false, quiet_ms: 3000, omp_session_file: sfile }] } }],
      probe_url: url,
    });
    h.resetLogs();
    const stopRes = runCmd([TERN_OMP_SCRIPT, "stop", "120", "--state-dir", h.stateDir], h.env);
    expect(stopRes.code).toBe(0);
    const stopOut = parseJson(stopRes.stdout);
    expect(stopOut.action).toBe("close");
    expect(stopOut.broker).toEqual({ action: "shutdown", url, pid, alive: false, files_removed: true });
    expect(h.probeCalls()).toEqual([{ cmd: "close", broker_status: 401 }]);
    expect(pidAlive(pid)).toBe(false);
    expect(readdirSync(h.stateDir)).toEqual([]);
  }, 20000);

  test("start terminates the broker and removes its token file when tern new session fails", () => {
    const h = createHarness();
    const cwd = join(h.dir, "work");
    mkdirSync(cwd, { recursive: true });
    h.setTernConfig({ new_session_exit_code: 3 });
    const res = runCmd(
      [TERN_OMP_SCRIPT, "start", "--name", "doomed", "--cwd", cwd, "--idle", "--state-dir", h.stateDir],
      h.env,
    );
    expect(res.code).toBe(1);
    const err = parseJson(res.stderr);
    expect(String(err.error)).toContain("failed to start session: mock new session failure");
    const cleanup = err.broker_cleanup as { pid: number; files_removed: boolean };
    brokerPids.push(cleanup.pid);
    expect(cleanup.files_removed).toBe(true);
    expect(pidAlive(cleanup.pid)).toBe(false);
    expect(readdirSync(h.stateDir)).toEqual([]);
  }, 20000);

  test("start interrupted while tern new session runs still terminates its broker and removes the token file", async () => {
    const h = createHarness();
    const cwd = join(h.dir, "work");
    mkdirSync(cwd, { recursive: true });
    h.setTernConfig({ new_session_sleep: 30 });
    const proc = Bun.spawn(
      [TERN_OMP_SCRIPT, "start", "--name", "interrupted", "--cwd", cwd, "--idle", "--state-dir", h.stateDir],
      { env: h.env, stdout: "pipe", stderr: "pipe" },
    );
    await waitFor(() => h.ternCalls().some((call) => call[0] === "new"), 10000);
    const brokerState = readdirSync(h.stateDir).find((name) => name.endsWith(".broker.json"));
    expect(brokerState).toBeDefined();
    const pid = parseJson(readFileSync(join(h.stateDir, String(brokerState)), "utf8")).pid as number;
    brokerPids.push(pid);
    expect(pidAlive(pid)).toBe(true);
    proc.kill("SIGTERM");
    expect(await proc.exited).toBe(143);
    expect(pidAlive(pid)).toBe(false);
    expect(readdirSync(h.stateDir)).toEqual([]);
  }, 20000);

  test("start --broker-url attaches an external broker that stop leaves running, and refuses an unhealthy one", async () => {
    const h = createHarness();
    const tokenFile = join(h.dir, "shared.token");
    writeFileSync(tokenFile, "shared-broker-token\n");
    const broker = await spawnBroker(h, ["--token-file", tokenFile]);

    const out = startWithBroker(h, "130", ["--broker-url", broker.url, "--broker-token-file", tokenFile]);
    expect(out).toMatchObject({ broker_url: broker.url, broker_pid: null, broker_owned: false, broker_token_file: tokenFile });
    expect(h.ternCalls()[0].slice(7)).toEqual([
      "--",
      "env",
      "-u",
      "OMP_AFK_SOLVER_TOKEN",
      `OMP_AFK_SOLVER_TOKEN_FILE=${tokenFile}`,
      "omp",
      "--no-title",
      "--afk-solver",
      broker.url,
    ]);

    h.setTernConfig({ inspect_steps: [{ response: { panes: [] } }] });
    const stopRes = runCmd([TERN_OMP_SCRIPT, "stop", "130", "--state-dir", h.stateDir], h.env);
    expect(stopRes.code).toBe(0);
    expect(parseJson(stopRes.stdout)).toMatchObject({
      action: "already_gone",
      broker: { action: "detached", url: broker.url },
    });
    expect((await brokerJson(broker.url, "/v1/health", {}, "shared-broker-token")).status).toBe(200);

    h.resetLogs();
    const bad = runCmd(
      [TERN_OMP_SCRIPT, "start", "--name", "w", "--cwd", join(h.dir, "work"), "--idle", "--broker-url", "http://127.0.0.1:9", "--state-dir", h.stateDir],
      h.env,
    );
    expect(bad.code).toBe(1);
    expect(String(parseJson(bad.stderr).error)).toContain("failed GET /v1/health");
    expect(h.ternCalls()).toEqual([]);
  }, 20000);

  test("wait wakes on broker asks instead of JSONL blocked_ask, and answer --file --then-wait chains through the queue to done", async () => {
    const h = createHarness();
    const out = startWithBroker(h, "121");
    const url = String(out.broker_url);
    const tokenFile = String(out.broker_token_file);
    const token = readFileSync(tokenFile, "utf8").trim();
    const sfile = join(h.dir, "afk.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("ship it"),
        assistantToolUse([
          {
            id: "tc-ask-1",
            name: "ask",
            arguments: { questions: [{ id: "db", question: "Which DB?", options: [{ label: "A" }, { label: "B" }] }] },
          },
        ]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "121", working: true, quiet_ms: 9000, omp_session_file: sfile }] } }],
    });
    const waitCmd = (...extra: string[]) => [TERN_OMP_SCRIPT, "wait", "121", "--state-dir", h.stateDir, ...extra];
    const answerCmd = (askId: string, ...extra: string[]) => [TERN_OMP_SCRIPT, "answer", askId, "--state-dir", h.stateDir, ...extra];

    const quiet = await runAsync(waitCmd("--interval", "0.1", "--timeout", "0.6"), h.env);
    expect(quiet.code).toBe(124);
    const quietOut = parseJson(quiet.stdout);
    expect(quietOut).toMatchObject({ status: "timeout", blocked_ask: false, broker_url: url, broker_alive: true });
    expect(quietOut.pending_asks).toBeUndefined();
    const maskedStatus = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "121", "--state-dir", h.stateDir], h.env).stdout);
    expect(maskedStatus).toMatchObject({
      state: "working",
      blocked_ask: false,
      pending_asks: [],
      broker_alive: true,
      broker_pending_asks: [],
    });
    const formRes = runCmd([TERN_OMP_SCRIPT, "answer", "121", "--option", "1", "--state-dir", h.stateDir], h.env);
    expect(formRes.code).toBe(1);
    expect(String(parseJson(formRes.stderr).error)).toContain("answer <askId> --file <reply.md> --then-wait 121");
    expect(h.ternCalls().some((call) => call[0] === "send")).toBe(false);

    h.resetLogs();
    const waiting = runAsync(waitCmd("--interval", "5", "--timeout", "30"), h.env);
    await waitFor(() => h.ternCalls().some((call) => call[0] === "inspect"));
    const prompt1 = "## Which database?\n\nEvidence from `db/schema.sql`:\n\n```sql\ncreate table t (id int);\n```\n\nBroken client text: \ud800 end";
    const sse1 = (await openAsk(url, { askId: "ask-1", sessionId: "omp-sess-9", prompt: prompt1 }, token)).text();
    const woke = await waiting;
    expect(woke.code).toBe(0);
    const wokeOut = parseJson(woke.stdout);
    expect(wokeOut).toMatchObject({
      ok: true,
      status: "ask",
      block: "121",
      ask_id: "ask-1",
      session_id: "omp-sess-9",
      cwd: "/work/repo",
      objective: "ship the feature",
      prompt: prompt1,
      pending_count: 1,
      blocked_ask: false,
      broker_alive: true,
    });
    expect(wokeOut.elapsed_sec as number).toBeLessThan(3);

    const sse2 = (await openAsk(url, { askId: "ask-2", prompt: "Which region?" }, token)).text();
    const queued = await brokerJson(url, "/v1/pending", {}, token);
    expect((queued.body.pending as { askId: string }[]).map((ask) => ask.askId)).toEqual(["ask-1", "ask-2"]);

    const replyFile = join(h.dir, "reply-1.md");
    const reply1 = "Use Postgres 16.\n\nKeep `create table t` as is.\n";
    writeFileSync(replyFile, reply1);
    const chained = await runAsync(
      answerCmd("ask-1", "--file", replyFile, "--then-wait", "121", "--interval", "0.1", "--timeout", "10"),
      h.env,
    );
    expect(chained.code).toBe(0);
    expect(parseJson(chained.stdout)).toMatchObject({
      status: "ask",
      ask_id: "ask-2",
      answered_ask_id: "ask-1",
      pending_count: 1,
    });
    expect(lastSseEvent(await sse1)).toEqual({ event: "answer", data: { answer: reply1 } });

    const blankFile = join(h.dir, "blank.md");
    writeFileSync(blankFile, "  \n\n");
    const binaryFile = join(h.dir, "binary.md");
    writeFileSync(binaryFile, Buffer.from([0xff, 0xfe, 0x00, 0x41]));
    const failures: [string[], string][] = [
      [answerCmd("ask-1", "--reply", "again", "--block", "121"), "HTTP 409"],
      [answerCmd("ask-404", "--reply", "x", "--block", "121"), "HTTP 404"],
      [answerCmd("ask-2", "--file", join(h.dir, "missing.md"), "--block", "121"), "cannot read reply file"],
      [answerCmd("ask-2", "--file", blankFile, "--block", "121"), "reply is empty"],
      [answerCmd("ask-2", "--file", replyFile, "--reply", "x"), "either --file or --reply"],
      [answerCmd("ask-2", "--reply", "x", "--option", "1"), "TUI form flags"],
      [answerCmd("ask-2", "--reply", "x", "--verify-timeout", "0"), "TUI form flags"],
      [answerCmd("ask-2", "--file", binaryFile, "--block", "121"), "cannot read reply file"],
      [answerCmd("121", "--then-wait", "121"), "require --file or --reply"],
    ];
    for (const [cmd, message] of failures) {
      const res = runCmd(cmd, h.env);
      expect(res.code).toBe(1);
      expect(String(parseJson(res.stderr).error)).toContain(message);
    }

    writeFileSync(sfile, jsonl(userMsg("ship it"), assistantMsg("stop", "Shipped on Postgres 16 in eu-west-1")));
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "121", working: false, quiet_ms: 2000, omp_session_file: sfile }] } }],
    });
    const finished = await runAsync(
      answerCmd("ask-2", "--reply", "eu-west-1", "--then-wait", "121", "--interval", "0.05", "--timeout", "10"),
      h.env,
    );
    expect(finished.code).toBe(0);
    expect(parseJson(finished.stdout)).toMatchObject({
      status: "done",
      answered_ask_id: "ask-2",
      last_assistant_text: "Shipped on Postgres 16 in eu-west-1",
      broker_alive: true,
    });
    expect(lastSseEvent(await sse2)).toEqual({ event: "answer", data: { answer: "eu-west-1" } });

    const sse3 = (await openAsk(url, { askId: "ask-3", prompt: "Tag the release?" }, token)).text();
    const scanned = runCmd(answerCmd("ask-3", "--reply", "yes"), h.env);
    expect(scanned.code).toBe(0);
    expect(parseJson(scanned.stdout)).toEqual({ ok: true, mode: "broker", ask_id: "ask-3", status: "answered", broker_url: url });
    expect(lastSseEvent(await sse3).data).toEqual({ answer: "yes" });

    const sse4 = (await openAsk(url, { askId: "ask-4", prompt: "Publish notes?" }, token)).text();
    const direct = runCmd(
      [TERN_OMP_SCRIPT, "answer", "ask-4", "--reply", "no", "--broker-url", url, "--broker-token-file", tokenFile],
      h.env,
    );
    expect(direct.code).toBe(0);
    expect(lastSseEvent(await sse4).data).toEqual({ answer: "no" });

    const sse5 = (await openAsk(url, { askId: "ask-5", prompt: "Merge now?" }, token)).text();
    const statusOut = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "121", "--state-dir", h.stateDir], h.env).stdout);
    expect(statusOut).toMatchObject({ state: "ask", blocked_ask: false, pending_asks: [], broker_url: url, broker_alive: true });
    expect(statusOut.broker_pending_asks).toEqual([
      {
        ask_id: "ask-5",
        session_id: "omp-session-1",
        cwd: "/work/repo",
        objective: "ship the feature",
        prompt: "Merge now?",
        received_at: expect.any(String),
      },
    ]);
    const readOut = parseJson(runCmd([TERN_OMP_SCRIPT, "read", "121", "--no-surface", "--state-dir", h.stateDir], h.env).stdout);
    expect(readOut).toMatchObject({ blocked_ask: false, broker_alive: true });
    expect((readOut.broker_pending_asks as { ask_id: string }[]).map((ask) => ask.ask_id)).toEqual(["ask-5"]);
    await brokerJson(url, "/v1/asks/ask-5", { method: "DELETE" }, token);
    expect(lastSseEvent(await sse5).event).toBe("cancelled");

    const stopRes = runCmd([TERN_OMP_SCRIPT, "stop", "121", "--state-dir", h.stateDir], h.env);
    expect(stopRes.code).toBe(0);
    expect(parseJson(stopRes.stdout).broker).toMatchObject({ action: "shutdown", alive: false, files_removed: true });
    expect(readdirSync(h.stateDir)).toEqual([]);
  }, 30000);

  test("a dead broker keeps omp terminal states visible, reports broker_down only while an ask is in flight, and stop still cleans up", async () => {
    const h = createHarness();
    const out = startWithBroker(h, "122");
    const pid = out.broker_pid as number;
    process.kill(pid, "SIGKILL");
    await waitFor(() => !pidAlive(pid));
    const sfile = join(h.dir, "down.jsonl");
    const waitCmd = [TERN_OMP_SCRIPT, "wait", "122", "--interval", "0.05", "--timeout", "10", "--state-dir", h.stateDir];

    writeFileSync(sfile, jsonl(userMsg("go"), assistantMsg("stop", "Finished without asking")));
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "122", working: false, quiet_ms: 4000, omp_session_file: sfile }] } }],
    });
    const idleStatus = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "122", "--state-dir", h.stateDir], h.env).stdout);
    expect(idleStatus).toMatchObject({ state: "idle_done", broker_alive: false, blocked_ask: false, pending_asks: [] });
    expect(String(idleStatus.broker_error)).toContain("broker unreachable");
    const done = await runAsync(waitCmd, h.env);
    expect(done.code).toBe(0);
    expect(parseJson(done.stdout)).toMatchObject({
      ok: true,
      status: "done",
      broker_alive: false,
      last_assistant_text: "Finished without asking",
    });

    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "122", exited: 0, working: false, quiet_ms: 4000, omp_session_file: sfile }] } }],
    });
    const exited = await runAsync(waitCmd, h.env);
    expect(exited.code).toBe(0);
    expect(parseJson(exited.stdout)).toMatchObject({ status: "exited", broker_alive: false });

    writeFileSync(
      sfile,
      jsonl(
        userMsg("go"),
        assistantToolUse([{ id: "tc-ask-9", name: "ask", arguments: { questions: [{ id: "q", question: "Proceed?" }] } }]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [{ response: { panes: [{ pane: "122", working: true, quiet_ms: 9000, omp_session_file: sfile }] } }],
      capture_response: { text: "ask in flight" },
    });

    const statusOut = parseJson(runCmd([TERN_OMP_SCRIPT, "status", "122", "--state-dir", h.stateDir], h.env).stdout);
    expect(statusOut).toMatchObject({ state: "broker_down", broker_alive: false, blocked_ask: false, broker_pending_asks: [] });
    expect(String(statusOut.broker_error)).toContain("broker unreachable");
    expect((statusOut.pending_asks as { toolCallId: string }[]).map((ask) => ask.toolCallId)).toEqual(["tc-ask-9"]);

    const down = await runAsync(
      [TERN_OMP_SCRIPT, "wait", "122", "--interval", "0.05", "--timeout", "10", "--state-dir", h.stateDir],
      h.env,
    );
    expect(down.code).toBe(2);
    const downOut = parseJson(down.stdout);
    expect(downOut).toMatchObject({
      ok: false,
      status: "broker_down",
      broker_alive: false,
      blocked_ask: false,
      surface_tail: "ask in flight",
    });
    expect((downOut.pending_asks as unknown[]).length).toBe(1);

    const stopRes = runCmd([TERN_OMP_SCRIPT, "stop", "122", "--force", "--state-dir", h.stateDir], h.env);
    expect(stopRes.code).toBe(0);
    expect(parseJson(stopRes.stdout).broker).toMatchObject({ action: "already_gone", alive: false, files_removed: true });
    expect(readdirSync(h.stateDir)).toEqual([]);
  }, 20000);

  test("start launches owned broker even when omp --help omits extension flags, while --no-broker preserves TUI mode", () => {
    const h = createHarness();
    const cwd = join(h.dir, "work");
    mkdirSync(cwd, { recursive: true });
    const promptFile = join(h.dir, "prompt.md");
    writeFileSync(promptFile, "ship with plugin-registered afk-solver");
    h.setTernConfig({ new_session_response: { block: "125", session: "sess-125" } });

    const realHelpEnv = {
      ...h.env,
      MOCK_OMP_HELP: "omp v19.4.9\n\nUSAGE\n  $ omp [COMMAND]\n\nFLAGS\n      --no-title\n      --restore=<value>\n",
      TERN_OMP_KEY_DELAY_SEC: "0",
      TERN_OMP_PASTE_DELAY_SEC: "0",
    };

    const res = runCmd(
      [TERN_OMP_SCRIPT, "start", "--name", "plugin-flag-omp", "--cwd", cwd, "--prompt-file", promptFile, "--state-dir", h.stateDir],
      realHelpEnv,
    );
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.ok).toBe(true);
    expect(out.block).toBe("125");
    expect(typeof out.broker_url).toBe("string");
    expect(typeof out.broker_pid).toBe("number");
    expect(out.broker_owned).toBe(true);
    expect(out.broker_fallback_reason).toBeUndefined();
    const stopBroker = runCmd(
      [TERN_OMP_SCRIPT, "stop", "125", "--force", "--state-dir", h.stateDir],
      realHelpEnv,
    );
    expect(stopBroker.code).toBe(0);

    h.resetLogs();
    h.setTernConfig({ new_session_response: { block: "126", session: "sess-126" } });
    const explicitNoBroker = runCmd(
      [TERN_OMP_SCRIPT, "start", "--name", "explicit-nb", "--cwd", cwd, "--prompt-file", promptFile, "--no-broker", "--state-dir", h.stateDir],
      realHelpEnv,
    );
    expect(explicitNoBroker.code).toBe(0);
    const nbOut = parseJson(explicitNoBroker.stdout);
    expect(nbOut.ok).toBe(true);
    expect(nbOut.block).toBe("126");
    expect(nbOut.broker_url).toBeUndefined();
    expect(nbOut.broker_pid).toBeUndefined();
    expect(nbOut.broker_fallback_reason).toBeUndefined();
    expect(readdirSync(h.stateDir)).toEqual(["126.json"]);
    expect(parseJson(readFileSync(join(h.stateDir, "126.json"), "utf8")).broker).toBeUndefined();

    expect(h.ternCalls()[0]).toEqual([
      "new",
      "session",
      "explicit-nb",
      "--cwd",
      resolve(cwd),
      "--keep-open",
      "--json",
      "--",
      "omp",
      "--no-title",
      `@${resolve(promptFile)}`,
    ]);

    const sfile = join(h.dir, "legacy-ask.jsonl");
    writeFileSync(
      sfile,
      jsonl(
        userMsg("ship without broker"),
        assistantToolUse([
          {
            id: "ask-legacy-1",
            name: "ask",
            arguments: {
              questions: [
                {
                  id: "mode",
                  question: "Choose mode?",
                  options: [{ label: "Fast" }, { label: "Safe" }],
                },
              ],
            },
          },
        ]),
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "126", working: false, quiet_ms: 2000, omp_session_file: sfile }] } },
      ],
    });
    const waitAsk = runCmd(
      [TERN_OMP_SCRIPT, "wait", "126", "--interval", "0.01", "--settle", "2", "--timeout", "5", "--state-dir", h.stateDir],
      realHelpEnv,
    );
    expect(waitAsk.code).toBe(0);
    expect(parseJson(waitAsk.stdout)).toMatchObject({ status: "blocked_ask", blocked_ask: true });

    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "126", working: false, quiet_ms: 2000, omp_session_file: sfile }] } },
        {
          append_files: {
            [sfile]: jsonl({
              type: "message",
              message: {
                role: "toolResult",
                toolCallId: "ask-legacy-1",
                toolName: "ask",
                content: [{ type: "text", text: "User answers:\nmode: Fast" }],
              },
            }),
          },
          response: { panes: [{ pane: "126", working: true, quiet_ms: 100, omp_session_file: sfile }] },
        },
      ],
    });
    const ansRes = runCmd(
      [TERN_OMP_SCRIPT, "answer", "126", "--option", "1", "--state-dir", h.stateDir],
      realHelpEnv,
    );
    expect(ansRes.code).toBe(0);
    expect(parseJson(ansRes.stdout)).toMatchObject({ ok: true, ask_cleared: true, toolCallId: "ask-legacy-1" });
  });

  test("healthy wait timeout returns compact heartbeat without surface_tail while stale timeout keeps diagnostics", () => {
    const h = createHarness();
    const freshFile = join(h.dir, "wait-healthy-timeout.jsonl");
    const freshTs = new Date().toISOString();
    writeFileSync(
      freshFile,
      jsonl(
        { ...userMsg("long build"), timestamp: freshTs },
        { ...assistantMsg("stop", "earlier reply that should not bloat heartbeat"), timestamp: freshTs },
        { ...assistantToolUse([{ id: "tc-h-1", name: "bash" }]), timestamp: freshTs },
      ),
    );
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "127", working: true, quiet_ms: 200, omp_session_file: freshFile }] } },
      ],
      process_response: { pid: 9901, name: "cargo" },
      capture_response: { text: "verbose build output" },
    });

    const healthyRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "127", "--interval", "0.01", "--settle", "2", "--timeout", "0.05", "--state-dir", h.stateDir],
      h.env,
    );
    expect(healthyRes.code).toBe(124);
    const healthyOut = parseJson(healthyRes.stdout);
    expect(healthyOut.status).toBe("timeout");
    expect(healthyOut.healthy).toBe(true);
    expect(typeof healthyOut.stalled_sec).toBe("number");
    expect((healthyOut.stalled_sec as number) < 300).toBe(true);
    expect(healthyOut.last_assistant_text).toBe("");
    expect(healthyOut.surface_tail).toBeUndefined();
    expect(healthyOut.foreground_process).toBeUndefined();

    const staleFile = join(h.dir, "wait-stale-timeout.jsonl");
    const staleTs = new Date(Date.now() - 600_000).toISOString();
    writeFileSync(staleFile, jsonl({ ...userMsg("stalled task"), timestamp: staleTs }));
    h.setTernConfig({
      inspect_steps: [
        { response: { panes: [{ pane: "128", working: true, quiet_ms: 600000, omp_session_file: staleFile }] } },
      ],
      process_response: { pid: 9902, name: "pytest" },
      capture_response: { text: "stuck waiting for lock" },
    });

    const staleRes = runCmd(
      [TERN_OMP_SCRIPT, "wait", "128", "--interval", "0.01", "--settle", "2", "--timeout", "0.05", "--state-dir", h.stateDir],
      h.env,
    );
    expect(staleRes.code).toBe(124);
    const staleOut = parseJson(staleRes.stdout);
    expect(staleOut.status).toBe("timeout");
    expect(staleOut.healthy).toBe(false);
    expect((staleOut.stalled_sec as number) >= 300).toBe(true);
    expect(staleOut.surface_tail).toBe("stuck waiting for lock");
    expect(staleOut.foreground_process).toEqual({ pid: 9902, name: "pytest" });
  });

  test("global --state-dir before subcommand, TERN_OMP_STATE_DIR env, --lines alias, and ls/list subcommand work", () => {
    const h = createHarness();
    const sfile = join(h.dir, "ls-active.jsonl");
    writeFileSync(sfile, jsonl(userMsg("work"), assistantToolUse([{ id: "tc-ls-1", name: "bash" }])));
    writeFileSync(
      join(h.stateDir, "129.json"),
      JSON.stringify({
        block: "129",
        session_name: "w-active",
        session_id: "sess-129",
        cwd: h.dir,
        baseline_users: 0,
      }),
    );
    writeFileSync(
      join(h.stateDir, "130.json"),
      JSON.stringify({
        block: "130",
        session_name: "w-gone",
        session_id: "sess-130",
        cwd: h.dir,
        baseline_users: 0,
      }),
    );
    const orphanBrokerFile = join(h.stateDir, "stale-12345678.broker.json");
    writeFileSync(orphanBrokerFile, JSON.stringify({ url: "http://127.0.0.1:9999" }));

    h.setTernConfig({
      inspect_steps: [
        {
          response: {
            panes: [
              { pane: "129", title: "w-active", cwd: h.dir, working: true, exited: null, quiet_ms: 50, omp_session_file: sfile },
              { pane: "131", title: "untracked", cwd: h.dir, working: false, exited: null, quiet_ms: 50, omp_session_file: sfile },
            ],
          },
        },
      ],
      capture_response: { text: "line 1\nline 2" },
    });

    const beforeSubRes = runCmd([TERN_OMP_SCRIPT, "--state-dir", h.stateDir, "status", "129"], h.env);
    expect(beforeSubRes.code).toBe(0);
    expect(parseJson(beforeSubRes.stdout)).toMatchObject({ ok: true, block: "129", state: "working" });

    const envRes = runCmd(
      [TERN_OMP_SCRIPT, "read", "129", "--lines", "25"],
      { ...h.env, TERN_OMP_STATE_DIR: h.stateDir },
    );
    expect(envRes.code).toBe(0);
    expect(parseJson(envRes.stdout)).toMatchObject({ ok: true, block: "129", surface_tail: "line 1\nline 2" });

    const lsRes = runCmd([TERN_OMP_SCRIPT, "--state-dir", h.stateDir, "ls"], h.env);
    expect(lsRes.code).toBe(0);
    const lsOut = parseJson(lsRes.stdout);
    expect(lsOut).toMatchObject({
      ok: true,
      total: 2,
      active_count: 1,
      gone_count: 1,
      orphan_broker_files: [orphanBrokerFile],
    });
    expect((lsOut.untracked_omp_panes as Array<{ block: string }>).map((p) => p.block)).toEqual(["131"]);

    const listAliasRes = runCmd([TERN_OMP_SCRIPT, "list", "--state-dir", h.stateDir], h.env);
    expect(listAliasRes.code).toBe(0);
    expect(parseJson(listAliasRes.stdout)).toMatchObject({ ok: true, total: 2, active_count: 1 });
  });
});
