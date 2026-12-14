import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { readClaudeAgentProfile } from "../src/config/agent-profile.js";
import { makeTmpRepo, removeTmp, writeAgentFile } from "./helpers.js";

describe("readClaudeAgentProfile", () => {
  let repo: string;
  beforeEach(() => {
    repo = makeTmpRepo();
  });
  afterEach(() => removeTmp(repo));

  it("prefers the fleet alias, then the base file, and reads its pins", () => {
    writeAgentFile(repo, "code-reviewer", "model: opus\neffort: high\nmaxTurns: 30");
    expect(readClaudeAgentProfile(repo, "code-reviewer")).toEqual({ agent: "code-reviewer", model: "opus", effort: "high", maxTurns: 30 });
    writeAgentFile(repo, "fleet-code-reviewer", "model: sonnet");
    expect(readClaudeAgentProfile(repo, "code-reviewer")).toEqual({ agent: "fleet-code-reviewer", model: "sonnet", effort: null, maxTurns: null });
  });

  it("maps red-team-critical to the red-team file", () => {
    writeAgentFile(repo, "red-team");
    expect(readClaudeAgentProfile(repo, "red-team-critical")?.agent).toBe("red-team");
  });

  it("returns null with no file, no model, a mismatched name, or a symlink", () => {
    expect(readClaudeAgentProfile(repo, "architect")).toBeNull();
    writeAgentFile(repo, "architect", "effort: high");
    expect(readClaudeAgentProfile(repo, "architect")).toBeNull();
    const dir = path.join(repo, ".claude/agents");
    fs.writeFileSync(path.join(dir, "architect.md"), "---\nname: other\nmodel: opus\n---\n");
    expect(readClaudeAgentProfile(repo, "architect")).toBeNull();
    fs.writeFileSync(path.join(repo, "target.md"), "---\nname: architect\nmodel: opus\n---\n");
    fs.rmSync(path.join(dir, "architect.md"));
    fs.symlinkSync(path.join(repo, "target.md"), path.join(dir, "architect.md"));
    expect(readClaudeAgentProfile(repo, "architect")).toBeNull();
  });

  it("accepts only the known effort levels, because effort reaches argv", () => {
    for (const effort of ["low", "medium", "high", "xhigh", "max"]) {
      writeAgentFile(repo, "architect", `model: opus\neffort: ${effort}`);
      expect(readClaudeAgentProfile(repo, "architect")?.effort).toBe(effort);
    }
    for (const effort of ["extreme", "HIGH", "--dangerously-skip-permissions", "high --verbose", "high;x"]) {
      writeAgentFile(repo, "architect", `model: opus\neffort: ${effort}`);
      expect(readClaudeAgentProfile(repo, "architect")).toBeNull();
    }
  });
});
