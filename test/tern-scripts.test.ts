import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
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
  readonly resetLogs: () => void;
};

const FAKE_TERN_PY = [
  "#!/usr/bin/env python3",
  "import json, os, sys",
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
  "if cmd == 'new':",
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
  writeFileSync(ternBin, FAKE_TERN_PY);
  writeFileSync(raftBin, FAKE_RAFT_PY);
  chmodSync(ternBin, 0o755);
  chmodSync(raftBin, 0o755);

  const configPath = join(dir, "tern-config.json");
  const ternLogPath = join(dir, "tern-calls.jsonl");
  const ternCounterPath = join(dir, "tern-counter.txt");
  const raftLogPath = join(dir, "raft-calls.jsonl");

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
  };

  return {
    dir,
    binDir,
    stateDir,
    env,
    setTernConfig,
    ternCalls: () => readCalls(ternLogPath),
    raftCalls: () => readCalls(raftLogPath),
    resetLogs,
  };
};

afterEach(() => {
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
      [TERN_OMP_SCRIPT, "start", "--name", "dev-worker", "--cwd", cwd, "--prompt-file", promptFile, "--state-dir", h.stateDir],
      h.env,
    );
    expect(res.code).toBe(0);
    const out = parseJson(res.stdout);
    expect(out.ok).toBe(true);
    expect(out.block).toBe("77");
    expect(out.session_id).toBe("sess-77");

    const stateFile = join(h.stateDir, "77.json");
    expect(existsSync(stateFile)).toBe(true);
    const state = parseJson(readFileSync(stateFile, "utf8"));
    expect(state.block).toBe("77");
    expect(state.session_id).toBe("sess-77");
    expect(state.baseline_users).toBe(0);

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
