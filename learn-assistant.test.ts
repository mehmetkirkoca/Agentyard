import {
  assistantShellArgs,
  ASSISTANT_INSTRUCTIONS,
  buildAssistantCommand,
  buildContextMessage,
  CONTEXT_CLOSING,
  localDateStamp,
  oneLine,
  ptySize,
  resolveLearnContext,
  shellQuote,
  toSingleLine,
} from "./learn-assistant";
import {parseConcept} from "./learn-model";
import {PersistedSession, Project, SessionType} from "./types";

function session(over: Partial<PersistedSession> & {codingAgent?: string} = {}): PersistedSession {
  const {codingAgent = "claude", ...rest} = over;
  return {
    id: "s1",
    number: 1,
    name: "fix backlog",
    config: {projectDir: "/repo", sessionType: SessionType.LOCAL, codingAgent, skipPermissions: false},
    createdAt: 0,
    sessionUuid: "uuid-1",
    projectId: "p1",
    ...rest,
  };
}

const projects: Project[] = [{id: "p1", name: "Agentyard", dirs: ["/repo"]}];

describe("shellQuote", () => {
  it("single-quotes and escapes quotes, keeping real newlines", () => {
    expect(shellQuote("a'b\nc")).toBe("'a'\\''b\nc'");
  });
});

describe("buildAssistantCommand", () => {
  it("builds the exact claude command line", () => {
    const cmd = buildAssistantCommand({instructionsPath: "/h/.agentyard/learn/assistant-instructions.md", contextMessage: "m"});
    expect(cmd).toBe("claude --safe-mode --permission-mode acceptEdits --append-system-prompt-file '/h/.agentyard/learn/assistant-instructions.md' 'm'");
    expect(cmd).not.toMatch(/--dangerously-skip-permissions|--add-dir|--bare/);
  });

  it("quotes a message with quotes and newlines as one argument", () => {
    const cmd = buildAssistantCommand({instructionsPath: "/i.md", contextMessage: "it's\nok"});
    expect(cmd.endsWith(" 'it'\\''s\nok'")).toBe(true);
  });
});

describe("assistantShellArgs", () => {
  it("runs the command through an interactive login shell with exec", () => {
    expect(assistantShellArgs("claude 'm'")).toEqual(["-l", "-i", "-c", "exec claude 'm'"]);
  });
});

describe("buildContextMessage", () => {
  it("lists name, project, directory and transcript for a Claude session", () => {
    const msg = buildContextMessage({sessionId: "s1", sessionName: "fix backlog", project: "Agentyard", cwd: "/repo", transcript: "/t/uuid-1.jsonl"});
    expect(msg).toContain("fix backlog");
    expect(msg).toContain("Agentyard");
    expect(msg).toContain("/repo");
    expect(msg).toContain("Transcript: /t/uuid-1.jsonl");
    expect(msg.endsWith(CONTEXT_CLOSING)).toBe(true);
  });

  it("says there is no transcript for a session without one", () => {
    const msg = buildContextMessage({sessionId: "s1", sessionName: "gem", project: "Agentyard", cwd: "/repo"});
    expect(msg).toContain("gem");
    expect(msg).toContain("Agentyard");
    expect(msg).toContain("/repo");
    expect(msg).toContain("Transcript: yok");
    expect(msg.endsWith(CONTEXT_CLOSING)).toBe(true);
  });

  it("leaves out an unknown name, project or directory instead of writing a placeholder", () => {
    const msg = buildContextMessage({sessionId: "s1", sessionName: " ", project: undefined, cwd: ""});
    expect(msg).not.toMatch(/Kaynak session:|Proje:|Çalışma dizini:/);
    expect(msg).not.toContain("(adsız)");
    expect(msg).toBe(["Agentyard Learn bağlamı.", "Transcript: yok", CONTEXT_CLOSING].join("\n"));
  });

  it("says only that there is no source session when the id is null", () => {
    const msg = buildContextMessage({sessionId: null});
    expect(msg).toContain("Kaynak session yok");
    expect(msg).not.toMatch(/Proje:|Çalışma dizini:|Transcript:/);
    expect(msg.endsWith(CONTEXT_CLOSING)).toBe(true);
  });

  it("collapses whitespace and newlines inside the name and project", () => {
    const msg = buildContextMessage({sessionId: "s1", sessionName: "a\n\n b", project: "p\tq", cwd: "/r"});
    expect(msg).toContain("Kaynak session: a b\n");
    expect(msg).toContain("Proje: p q\n");
  });

  it("ends with a sentence asking for a short acknowledgement and no file reads", () => {
    expect(CONTEXT_CLOSING).toMatch(/bağlam bildirimi/);
    expect(CONTEXT_CLOSING).toMatch(/kısa bir onay/);
    expect(CONTEXT_CLOSING).toMatch(/henüz.*okuma/);
  });
});

describe("toSingleLine", () => {
  it("joins lines and drops control characters so a terminal does not submit early", () => {
    const line = toSingleLine("a\nb\r\nc\x1b[2J\x03");
    expect(line).toBe("a · b · c[2J");
    expect(line).not.toMatch(/[\r\n\x00-\x1f]/);
  });
});

describe("oneLine", () => {
  it("collapses any run of whitespace to one space and trims", () => {
    expect(oneLine("  a \n\t b  ")).toBe("a b");
    expect(oneLine(undefined)).toBe("");
  });
});

describe("resolveLearnContext", () => {
  const transcriptOf = (s: PersistedSession) => `/t/${s.sessionUuid}.jsonl`;

  it("resolves a Claude session with its project, worktree and transcript", () => {
    const ctx = resolveLearnContext("s1", [session({worktreePath: "/wt"})], projects, transcriptOf);
    expect(ctx).toEqual({sessionId: "s1", sessionName: "fix backlog", project: "Agentyard", cwd: "/wt", transcript: "/t/uuid-1.jsonl"});
  });

  it("uses the project directory and no transcript for another agent", () => {
    const ctx = resolveLearnContext("s1", [session({codingAgent: "gemini"})], projects, transcriptOf);
    expect(ctx).toEqual({sessionId: "s1", sessionName: "fix backlog", project: "Agentyard", cwd: "/repo", transcript: undefined});
  });

  it("collapses whitespace in the session and project names", () => {
    const ctx = resolveLearnContext("s1", [session({name: "a\nb"})], [{id: "p1", name: "x\r\ny", dirs: []}], transcriptOf);
    expect(ctx.sessionName).toBe("a b");
    expect(ctx.project).toBe("x y");
  });

  it("leaves the project out when the session has none", () => {
    const ctx = resolveLearnContext("s1", [session({projectId: "gone"})], projects, transcriptOf);
    expect(ctx.project).toBeUndefined();
  });

  it("gives a null context for an unknown, null or non-string id", () => {
    for (const id of ["nope", null, 42, undefined]) {
      expect(resolveLearnContext(id, [session()], projects, transcriptOf)).toEqual({sessionId: null});
    }
  });
});

describe("ptySize", () => {
  it("clamps to at least 2 and floors", () => {
    expect(ptySize(1, 0)).toEqual({cols: 2, rows: 2});
    expect(ptySize(120.7, 40.2)).toEqual({cols: 120, rows: 40});
  });

  it("caps at 1000 columns and 500 rows", () => {
    expect(ptySize(5000, 9000)).toEqual({cols: 1000, rows: 500});
    expect(ptySize(1000, 500)).toEqual({cols: 1000, rows: 500});
  });

  it("falls back to 80x24 for non-numbers", () => {
    expect(ptySize("100", null)).toEqual({cols: 80, rows: 24});
    expect(ptySize(NaN, Infinity)).toEqual({cols: 80, rows: 24});
  });
});

describe("localDateStamp", () => {
  it("formats the local date as YYYY-MM-DD", () => {
    expect(localDateStamp(new Date(2026, 0, 5, 23, 59))).toBe("2026-01-05");
  });
});

describe("ASSISTANT_INSTRUCTIONS", () => {
  it("covers the folder layout, frontmatter and the rules", () => {
    for (const key of ["status", "related", "reading-list.md", "sınav", "created", "session", "project", "frontmatter"]) {
      expect(ASSISTANT_INSTRUCTIONS).toContain(key);
    }
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/[Kk]alıcı olması gereken her şeyi dosyaya yaz/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/`status` alanını kullanıcı istemedikçe değiştirme/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/Türkçe karakter/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/IT terimlerini İngilizce/);
  });

  it("tells the assistant to keep notes flat, related unquoted on one line and unknown fields out", () => {
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/doğrudan bir konu klasörünün altına/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/iç içe klasör/);
    expect(ASSISTANT_INSTRUCTIONS).toContain("`related: [backlog, tcp-handshake]`");
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/tırnak/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/[Bb]ilinmeyen bir alanı yazma/);
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/yer tutucu/);
    // The context message drops unknown lines; the instructions say so
    expect(ASSISTANT_INSTRUCTIONS).toMatch(/bilinmeyen bilginin satırı/);
  });

  it("embeds a frontmatter example that parseConcept reads as intended", () => {
    const example = /```markdown\n([\s\S]*?)```/.exec(ASSISTANT_INSTRUCTIONS)?.[1];
    expect(example).toBeDefined();
    const parsed = parseConcept(example ?? "");
    expect(parsed.meta).toEqual({
      status: "new", session: "nginx 502 hatası", project: "api-gateway",
      created: "2026-12-08", related: ["backlog", "tcp-handshake"],
    });
    expect(parsed.title).toBe("accept queue");
    expect(example).not.toMatch(/[<>]/);
  });

  it("has no ASCII Turkish", () => {
    expect(ASSISTANT_INSTRUCTIONS).not.toMatch(/\b(icin|degil|calis)/);
  });
});
