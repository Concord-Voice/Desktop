import fs from "node:fs";
import path from "node:path";
import type { ConcordAgentRole } from "./fleet-matrix.js";

/** Claude pins read from the agent file the host would load, so the bridge cannot drift from it. */
export interface ClaudeAgentProfile {
  /** Agent name passed to `claude --agent`. */
  agent: string;
  model: string;
  effort: string | null;
  maxTurns: number | null;
}

/** Roles that run as another role's agent file; the bridge adds its own admission gate on top. */
const AGENT_FILE_ALIASES: Partial<Record<ConcordAgentRole, string>> = { "red-team-critical": "red-team" };

const NAME = /^[a-z][a-z0-9-]*$/;
/** `effort` reaches the runner argv, so only the levels Claude Code accepts pass. */
const EFFORTS = new Set(["low", "medium", "high", "xhigh", "max"]);

function frontmatter(text: string): Map<string, string> | null {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(text);
  if (!match) return null;
  const fields = new Map<string, string>();
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([A-Za-z]+):\s*(.*?)\s*$/.exec(line);
    if (field) fields.set(field[1], field[2].replace(/^["']|["']$/g, ""));
  }
  return fields;
}

/**
 * Read the Claude agent file for `role` under `<repoRoot>/.claude/agents/`, preferring the
 * `fleet-<name>` alias when the checkout has one. Returns null when no regular file declares
 * both a matching `name:` and a `model:`; the caller then treats Claude as unsupported.
 */
export function readClaudeAgentProfile(repoRoot: string, role: ConcordAgentRole): ClaudeAgentProfile | null {
  const base = AGENT_FILE_ALIASES[role] ?? role;
  for (const agent of [`fleet-${base}`, base]) {
    const file = path.join(repoRoot, ".claude", "agents", `${agent}.md`);
    // One open, then fstat and read the same descriptor: a symlink fails the open, and the
    // file checked is the file read. Windows has no O_NOFOLLOW; fstat still refuses non-files.
    let text: string;
    let fd: number | undefined;
    try {
      fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
      if (!fs.fstatSync(fd).isFile()) continue;
      text = fs.readFileSync(fd, "utf8");
    } catch {
      continue;
    } finally {
      if (fd !== undefined) fs.closeSync(fd);
    }
    const fields = frontmatter(text);
    const model = fields?.get("model");
    if (!fields || fields.get("name") !== agent || !model || !NAME.test(model)) continue;
    const effort = fields.get("effort") || null;
    if (effort !== null && !EFFORTS.has(effort)) continue;
    const turns = Number(fields.get("maxTurns"));
    return {
      agent,
      model,
      effort,
      maxTurns: Number.isSafeInteger(turns) && turns > 0 ? turns : null,
    };
  }
  return null;
}
