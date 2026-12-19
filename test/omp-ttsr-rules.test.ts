import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const REPO = resolve(import.meta.dir, "..");
const OMP_RULES = join(REPO, "rules", "omp");
const SHARED_RULES = join(REPO, "rules", "shared");
const INLINE_FLAG_PREFIX = /^\(\?([ims]+)\)/;

type ParsedRule = {
  readonly conditions: readonly RegExp[];
  readonly scope: readonly string[];
  readonly globs: readonly string[];
  readonly question: string | undefined;
  readonly harnesses: readonly string[] | undefined;
};

const toList = (value: unknown): readonly string[] =>
  typeof value === "string" ? [value] : Array.isArray(value) ? value.map(String) : [];

const compileCondition = (pattern: string): RegExp => {
  const match = INLINE_FLAG_PREFIX.exec(pattern);
  const source = match === null ? pattern : pattern.slice(match[0].length);
  const flags = match === null ? "" : [...new Set(match[1])].join("");
  return new RegExp(source, flags);
};

const parseRule = (file: string): ParsedRule => {
  const text = readFileSync(file, "utf8");
  const end = text.indexOf("\n---\n", 3);
  if (!text.startsWith("---\n") || end < 0) throw new Error(`${file}: missing frontmatter`);
  const fm = Bun.YAML.parse(text.slice(4, end)) as Record<string, unknown>;
  return {
    conditions: toList(fm.condition).map(compileCondition),
    scope: toList(fm.scope),
    globs: toList(fm.globs),
    question: typeof fm.question === "string" ? fm.question : undefined,
    harnesses: Array.isArray(fm.harnesses) ? fm.harnesses.map(String) : undefined,
  };
};

const matchesAnyGlob = (patterns: readonly string[], filePath: string | undefined): boolean => {
  if (patterns.length === 0) return true;
  if (filePath === undefined) return false;
  const basename = filePath.slice(filePath.lastIndexOf("/") + 1);
  return patterns.some((pattern) => {
    const glob = new Bun.Glob(pattern);
    return glob.match(filePath) || (basename !== filePath && glob.match(basename));
  });
};

const matchesScope = (
  scopes: readonly string[],
  source: "text" | "tool",
  tool: string | undefined,
  filePath: string | undefined,
): boolean => {
  if (scopes.length === 0) return true;
  if (source === "text") return scopes.includes("text");
  return scopes.some((token) => {
    if (token === "tool") return true;
    const match = /^tool:([a-z0-9_-]+)(?:\(([^)]+)\))?$/i.exec(token);
    if (match === null) return false;
    if (match[1]?.toLowerCase() !== tool?.toLowerCase()) return false;
    return match[2] === undefined ? true : matchesAnyGlob([match[2]], filePath);
  });
};

const triggers = (
  ruleName: string,
  input: {
    readonly source: "text" | "tool";
    readonly tool?: string;
    readonly path?: string;
    readonly text: string;
  },
): boolean => {
  const rule = parseRule(join(OMP_RULES, `${ruleName}.md`));
  if (!matchesScope(rule.scope, input.source, input.tool, input.path)) return false;
  if (!matchesAnyGlob(rule.globs, input.path)) return false;
  return rule.conditions.some((regex) => regex.test(input.text));
};

describe("shared rules migrated to omp TTSR", () => {
  test.each([
    "macos-privacy-tools",
    "global-toolchains-via-mise",
    "orbstack-shared-resources",
    "user-skill-edit-via-source-repo",
  ])("%s excludes omp from rules/shared and defines TTSR in rules/omp", (name) => {
    const shared = parseRule(join(SHARED_RULES, `${name}.md`));
    const omp = parseRule(join(OMP_RULES, `${name}.md`));
    expect(shared.harnesses).toEqual(["claude", "agy"]);
    expect(omp.conditions.length).toBeGreaterThan(0);
  });
});

describe("omp TTSR rule matching", () => {
  type Case = {
    readonly rule: string;
    readonly label: string;
    readonly source: "text" | "tool";
    readonly tool?: string;
    readonly path?: string;
    readonly text: string;
    readonly expected: boolean;
  };

  const cases: readonly Case[] = [
    {
      rule: "macos-privacy-tools",
      label: "launchctl bootstrap",
      source: "tool",
      tool: "bash",
      text: '{"command":"launchctl bootstrap gui/501 ~/Library/LaunchAgents/a.plist"}',
      expected: true,
    },
    {
      rule: "macos-privacy-tools",
      label: "xattr quarantine",
      source: "tool",
      tool: "bash",
      text: '{"command":"xattr -dr com.apple.quarantine /Applications/Foo.app"}',
      expected: true,
    },
    {
      rule: "macos-privacy-tools",
      label: "plist ProgramArguments edit",
      source: "tool",
      tool: "write",
      path: "/Users/mouriya/Library/LaunchAgents/a.plist",
      text: "<plist><dict><key>ProgramArguments</key></dict></plist>",
      expected: true,
    },
    {
      rule: "macos-privacy-tools",
      label: "prose excluded",
      source: "text",
      text: "launchctl and TCC.db",
      expected: false,
    },
    {
      rule: "global-toolchains-via-mise",
      label: "brew install node",
      source: "tool",
      tool: "bash",
      text: '{"command":"brew install node"}',
      expected: true,
    },
    {
      rule: "global-toolchains-via-mise",
      label: "mise use -g",
      source: "tool",
      tool: "bash",
      text: '{"command":"mise use -g go@1.24"}',
      expected: true,
    },
    {
      rule: "global-toolchains-via-mise",
      label: "brew install CLI app allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"brew install ripgrep jq"}',
      expected: false,
    },
    {
      rule: "mise-global-config-edit",
      label: "global mise config edit",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/.config/mise/config.toml",
      text: 'go = "1.24"',
      expected: true,
    },
    {
      rule: "mise-global-config-edit",
      label: "project mise.toml allowed",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/app/mise.toml",
      text: 'go = "1.24"',
      expected: false,
    },
    {
      rule: "orbstack-shared-resources",
      label: "local docker compose up",
      source: "tool",
      tool: "bash",
      text: '{"command":"cd app && docker compose -f compose.yml up -d"}',
      expected: true,
    },
    {
      rule: "orbstack-shared-resources",
      label: "orb create",
      source: "tool",
      tool: "bash",
      text: '{"command":"orb create ubuntu dev"}',
      expected: true,
    },
    {
      rule: "orbstack-shared-resources",
      label: "ssh remote cd && docker compose up excluded",
      source: "tool",
      tool: "bash",
      text: '{"command":"ssh vm1 \\"cd /app && docker compose up -d\\""}',
      expected: false,
    },
    {
      rule: "orbstack-shared-resources",
      label: "docker ps read-only excluded",
      source: "tool",
      tool: "bash",
      text: '{"command":"docker ps -a && orb list"}',
      expected: false,
    },
    {
      rule: "user-skill-edit-via-source-repo",
      label: "edit deploy clone blocked",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/.local/share/agent-skills/repo/skills/shared/a/SKILL.md",
      text: "body",
      expected: true,
    },
    {
      rule: "user-skill-edit-via-source-repo",
      label: "edit source repo allowed",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/skills/skills/shared/a/SKILL.md",
      text: "body",
      expected: false,
    },
    {
      rule: "user-skill-bash-via-source-repo",
      label: "cd deploy clone && git commit blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"cd ~/.local/share/agent-skills/repo && git commit -m x"}',
      expected: true,
    },
    {
      rule: "user-skill-bash-via-source-repo",
      label: "cp into generated omp rules blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"cp a.md ~/.local/state/agent-skills/omp/rules/a.md"}',
      expected: true,
    },
    {
      rule: "user-skill-bash-via-source-repo",
      label: "running skills-sync allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"~/.local/share/agent-skills/repo/bin/skills-sync"}',
      expected: false,
    },
    {
      rule: "user-skill-bash-via-source-repo",
      label: "git rev-parse in deploy clone allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"git -C ~/.local/share/agent-skills/repo rev-parse HEAD"}',
      expected: false,
    },
    {
      rule: "no-sops-decrypt",
      label: "sops -d blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"sops -d secrets.enc.yaml"}',
      expected: true,
    },
    {
      rule: "no-sops-decrypt",
      label: "sops decrypt blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"sops decrypt secrets.enc.yaml"}',
      expected: true,
    },
    {
      rule: "no-sops-decrypt",
      label: "sops exec-env allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"sops exec-env secrets.enc.yaml \\"tofu plan\\""}',
      expected: false,
    },
    {
      rule: "no-macos-keychain",
      label: "security find-generic-password blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"security find-generic-password -s gh -w"}',
      expected: true,
    },
    {
      rule: "no-macos-keychain",
      label: "python keyring blocked",
      source: "tool",
      tool: "eval",
      text: '{"code":"import keyring; keyring.get_password(\\"a\\",\\"b\\")"}',
      expected: true,
    },
    {
      rule: "no-macos-keychain",
      label: "security verify-cert allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"security verify-cert -c cert.pem"}',
      expected: false,
    },
    {
      rule: "no-draft-pr",
      label: "gh pr create --draft blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh pr create --draft --title x"}',
      expected: true,
    },
    {
      rule: "no-draft-pr",
      label: "github pr_create draft true blocked",
      source: "tool",
      tool: "github",
      text: '{"op":"pr_create","draft":true,"title":"x"}',
      expected: true,
    },
    {
      rule: "no-draft-pr",
      label: "normal gh pr create allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh pr create --title x --body y"}',
      expected: false,
    },
    {
      rule: "land-pr-via-ghc",
      label: "gh pr merge blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh pr merge 42 --squash"}',
      expected: true,
    },
    {
      rule: "land-pr-via-ghc",
      label: "ghc land allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"ghc land 42"}',
      expected: false,
    },
    {
      rule: "no-unconfirmed-mouriya-emma-switch",
      label: "switch to Mouriya-Emma blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh auth switch -u Mouriya-Emma"}',
      expected: true,
    },
    {
      rule: "no-unconfirmed-mouriya-emma-switch",
      label: "switch to RiriAgent allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh auth switch -u RiriAgent"}',
      expected: false,
    },
    {
      rule: "use-wt-instead-of-git-worktree-add",
      label: "git worktree add blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"git worktree add ../wt -b feat/a"}',
      expected: true,
    },
    {
      rule: "use-wt-instead-of-git-worktree-add",
      label: "git worktree list allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"git worktree list"}',
      expected: false,
    },
    {
      rule: "omomp-no-legacy-packages-or-declare-module",
      label: "declare module in omomp blocked",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/omomp/omp-ask-ng/src/index.ts",
      text: 'declare module "@oh-my-pi/pi-coding-agent" {}',
      expected: true,
    },
    {
      rule: "omomp-no-legacy-packages-or-declare-module",
      label: "outside omomp ignored",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/other/src/index.ts",
      text: 'import { Type } from "@sinclair/typebox";',
      expected: false,
    },
    {
      rule: "omomp-no-unsafe-shell-or-path-apis",
      label: "shell: true in omomp blocked",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/omomp/omp-foo/src/run.ts",
      text: 'spawn("ls", [], { shell: true })',
      expected: true,
    },
    {
      rule: "omomp-no-unsafe-shell-or-path-apis",
      label: "outside omomp ignored",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/other/src/run.ts",
      text: 'spawn("ls", [], { shell: true })',
      expected: false,
    },
    {
      rule: "omomp-no-shared-repo-issues",
      label: "gh issue create on shared blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh issue create --repo oh-my-omp/shared --title x"}',
      expected: true,
    },
    {
      rule: "omomp-no-shared-repo-issues",
      label: "gh pr create on shared allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"gh pr create --repo oh-my-omp/shared --title x"}',
      expected: false,
    },
    {
      rule: "omomp-no-pinned-deps",
      label: "pinned dep in omomp package.json blocked",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/omomp/omp-foo/package.json",
      text: '"@oh-my-pi/pi-coding-agent": "^0.5.0"',
      expected: true,
    },
    {
      rule: "omomp-no-pinned-deps",
      label: "version and latest allowed",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/omomp/omp-foo/package.json",
      text: '"version": "0.1.0",\n"@oh-my-pi/pi-coding-agent": "latest",\n"zod": "*"',
      expected: false,
    },
    {
      rule: "omp-e2e-model-and-pty",
      label: "skip futureppo-pool blocked",
      source: "tool",
      tool: "bash",
      text: '{"command":"omp --model anthropic/claude-haiku-5-5"}',
      expected: true,
    },
    {
      rule: "omp-e2e-model-and-pty",
      label: "futureppo-pool allowed",
      source: "tool",
      tool: "bash",
      text: '{"command":"omp --model futureppo-pool/nemotron-3-ultra-550b-a55b"}',
      expected: false,
    },
    {
      rule: "no-code-comments-check",
      label: "explanatory comment prefilter hits",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/app/src/foo.ts",
      text: "  // explain why we do this\nconst x = 1;",
      expected: true,
    },
    {
      rule: "no-code-comments-check",
      label: "biome-ignore directive excluded",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/app/src/foo.ts",
      text: "  // biome-ignore lint/suspicious/noExplicitAny: boundary\nconst url = 'https://example.com';",
      expected: false,
    },
    {
      rule: "no-code-comments-check",
      label: "rust attribute and python shebang excluded",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/app/src/lib.rs",
      text: "#![allow(dead_code)]\n#[derive(Debug)]\nstruct Foo;",
      expected: false,
    },
    {
      rule: "no-legacy-content-in-docs-check",
      label: "strikethrough in markdown prefilter hits",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/app/docs/guide.md",
      text: "~~旧命令~~ 改用新命令",
      expected: true,
    },
    {
      rule: "no-legacy-content-in-docs-check",
      label: "clean markdown excluded",
      source: "tool",
      tool: "edit",
      path: "/Users/mouriya/Ext/code/app/docs/guide.md",
      text: "直接替换后的说明正文。",
      expected: false,
    },
    {
      rule: "runtime-verification-before-done",
      label: "completion claim prefilter hits",
      source: "text",
      text: "改动已完成，全部通过。",
      expected: true,
    },
    {
      rule: "runtime-verification-before-done",
      label: "status investigation excluded",
      source: "text",
      text: "正在查看日志并定位原因。",
      expected: false,
    },
    {
      rule: "github-issue-pr-link-in-reply",
      label: "bare issue number hits",
      source: "text",
      text: "已经修复 issue #123。",
      expected: true,
    },
    {
      rule: "github-issue-pr-link-in-reply",
      label: "linked issue number excluded",
      source: "text",
      text: "已经修复 [issue #123](https://github.com/Pepgent/Pepgent/issues/123) 与 [#42](https://github.com/Pepgent/Pepgent/pull/42)。",
      expected: false,
    },
    {
      rule: "github-issue-pr-link-in-reply",
      label: "hex color and line anchor excluded",
      source: "text",
      text: "背景色 #123456，参见 [a.ts](file:///tmp/a.ts#L10-L20)。",
      expected: false,
    },
    {
      rule: "ssot-serve-lan-access",
      label: "installed ssot serve",
      source: "tool",
      tool: "bash",
      text: '{"command":"ssot serve design --reading strict"}',
      expected: true,
    },
    {
      rule: "ssot-serve-lan-access",
      label: "ssot.ts serve from source",
      source: "tool",
      tool: "bash",
      text: '{"command":"bun skills/ssot/scripts/ssot.ts serve /tmp/x/design"}',
      expected: true,
    },
    {
      rule: "ssot-serve-lan-access",
      label: "other ssot subcommand excluded",
      source: "tool",
      tool: "bash",
      text: '{"command":"ssot render design && ssot check design"}',
      expected: false,
    },
    {
      rule: "ssot-serve-lan-access",
      label: "prose mention excluded",
      source: "text",
      text: "接下来运行 ssot serve 查看页面。",
      expected: false,
    },
  ];

  test.each(cases)("$rule: $label -> $expected", (c) => {
    expect(triggers(c.rule, { source: c.source, tool: c.tool, path: c.path, text: c.text })).toBe(c.expected);
  });
});
