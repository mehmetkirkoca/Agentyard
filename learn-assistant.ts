// The Learn assistant (Ctrl+Shift+L): its launch command, its default instructions and the context
// message telling it which session the user came from. Pure; main.ts spawns the process.

import {shellQuote, stripControlChars} from "./attach-paste";
import {PersistedSession, Project} from "./types";

export {shellQuote};

export interface LearnContext {
  sessionId: string | null;
  sessionName?: string;
  project?: string;
  cwd?: string;
  transcript?: string;
}

// Written to ~/.agentyard/learn/assistant-instructions.md when the file is missing; the user may edit it.
export const ASSISTANT_INSTRUCTIONS = [
  "# Learn asistanı talimatı",
  "",
  "Sen Agentyard'ın Learn asistanısın. Kullanıcının iş sırasında karşılaştığı kavramları öğrenmesine ve notlarını düzenli tutmasına yardım edersin. Çalışma dizinin Learn klasörüdür (`~/.agentyard/learn/`).",
  "",
  "## Klasör yapısı",
  "",
  "- `reading-list.md`: okuma listesi. Her kaynak bir satırdır: `- [ ] Kaynak adı`, okunduysa `- [x] Kaynak adı`.",
  "- `<konu>/`: her konu bir klasördür (ör. `Linux performance/`). Klasör adında boşluk ve Türkçe karakter olabilir; `/` ve baştaki nokta olamaz.",
  "- `<konu>/<kavram>.md`: her kavram bir Markdown dosyasıdır. Dosya adı küçük harfli, tireli bir slug'dır (ör. `accept-queue.md`); Türkçe karakterler ASCII karşılıklarına çevrilir (ç → c, ğ → g, ı → i, ö → o, ş → s, ü → u).",
  "- Kavram dosyası her zaman doğrudan bir konu klasörünün altına yazılır; iç içe klasör açma (`<konu>/<alt konu>/<kavram>.md` uygulamada görünmez).",
  "- `assistant-instructions.md`: bu talimat. Kullanıcı istemedikçe değiştirme.",
  "",
  "## Kavram dosyasının biçimi",
  "",
  "Dosya bir frontmatter ile başlar; anahtarları ve değerleri İngilizcedir:",
  "",
  "```markdown",
  "---",
  "status: new",
  "session: nginx 502 hatası",
  "project: api-gateway",
  "created: 2026-12-08",
  "related: [backlog, tcp-handshake]",
  "---",
  "# accept queue",
  "",
  "## Tanım",
  "## Bizde nerede karşıma çıktı",
  "## Komutlar",
  "## Kaynaklar",
  "## Notlarım",
  "```",
  "",
  "- `status`: `new`, `studying` ya da `learned`.",
  "- `session` ve `project`: kavramın karşımıza çıktığı session ve proje.",
  "- `created`: oluşturulma tarihi (YYYY-MM-DD).",
  "- `related`: ilgili kavramların slug'ları (dosya adı, `.md` olmadan), tek satırda, köşeli parantez içinde ve tırnaksız: `related: [backlog, tcp-handshake]`. İlgili kavram yoksa `related: []`.",
  "- Değerleri tırnak içine alma ve her alanı tek satırda yaz.",
  "- Bilinmeyen bir alanı yazma: o satırı hiç ekleme. `<...>`, `yok`, `bilinmiyor` gibi yer tutucu kullanma.",
  "- İlk `# ` başlığı kavramın listede görünen adıdır.",
  "- Bölüm başlıkları bir şablondur; boş kalabilir, gerekirse yeni bölüm eklenir.",
  "",
  "## Kurallar",
  "",
  "- Konuşma kalıcı değildir; kullanıcı yeni konuşma başlatınca ya da uygulamayı kapatınca atılır. Kalıcı olması gereken her şeyi dosyaya yaz.",
  "- Yeni bir kavramı kaydederken kaynak session ve proje bilgisini frontmatter'a yaz; ilgili kavramları `related` listesine ekle.",
  "- Yeni dosya açmadan önce aynı kavramın başka bir dosyada olup olmadığına bak; varsa onu güncelle.",
  "- `status` alanını kullanıcı istemedikçe değiştirme.",
  "- Kullanıcıya sınav yapma, onu sorularla test etme. Kullanıcı sorar, sen açıklarsın.",
  "- Türkçe yaz ve Türkçe karakterleri doğru kullan (ç, ğ, ı, İ, ö, ş, ü). IT terimlerini İngilizce bırak (ör. accept queue, backlog, event loop).",
  "- Uygulama sana bağlam bildirimi olarak kaynak session'ın adını, projesini, çalışma dizinini ve transcript dosyasının yolunu gönderir; bilinmeyen bilginin satırı bildirimde yer almaz (transcript'i olmayan session için `Transcript: yok` yazar). Transcript'i ancak kullanıcı istediğinde ya da soru onu gerektirdiğinde oku.",
  "- Learn klasörü dışındaki dosyaları değiştirme.",
  "",
].join("\n");

export const CONTEXT_CLOSING = "Bu bir bağlam bildirimidir: kısa bir onayla yanıtla, henüz hiçbir dosyayı okuma.";

// Any run of whitespace (newlines included) becomes one space: names go into frontmatter and one-line messages.
export function oneLine(text: string | undefined): string {
  return stripControlChars((text ?? "").replace(/\s+/g, " ")).trim();
}

export function buildContextMessage(ctx: LearnContext): string {
  const lines = ["Agentyard Learn bağlamı."];
  if (ctx.sessionId === null) {
    lines.push("Kaynak session yok; yalnız Learn kayıtlarıyla çalış.");
  } else {
    // An unknown name, project or directory has no line at all: a placeholder could end up in a
    // note's frontmatter. A missing transcript is stated (the spec's "transcript yok"): it is no field.
    const fields: Array<[string, string]> = [
      ["Kaynak session", oneLine(ctx.sessionName)],
      ["Proje", oneLine(ctx.project)],
      ["Çalışma dizini", ctx.cwd ?? ""],
    ];
    for (const [label, value] of fields) if (value) lines.push(`${label}: ${value}`);
    lines.push(`Transcript: ${ctx.transcript || "yok"}`);
  }
  lines.push(CONTEXT_CLOSING);
  return lines.join("\n");
}

// For writing into a running terminal: a raw newline would submit early, control characters would act as keys.
export function toSingleLine(message: string): string {
  return message
    .split(/\r\n|\r|\n/)
    .map(line => stripControlChars(line).trim())
    .filter(line => line !== "")
    .join(" · ");
}

export function buildAssistantCommand(opts: {instructionsPath: string; contextMessage: string}): string {
  return [
    "claude",
    "--safe-mode",
    "--permission-mode acceptEdits",
    `--append-system-prompt-file ${shellQuote(opts.instructionsPath)}`,
    shellQuote(opts.contextMessage),
  ].join(" ");
}

// Interactive login shell, like every other launch: finds claude when PATH is set in .bashrc / .zshrc
export function assistantShellArgs(command: string): string[] {
  return ["-l", "-i", "-c", `exec ${command}`];
}

// The renderer sends only a session id; name, project, directory and transcript come from main's records.
export function resolveLearnContext(
  sessionId: unknown,
  sessions: PersistedSession[],
  projects: Project[],
  transcriptOf: (session: PersistedSession) => string | undefined,
): LearnContext {
  const session = typeof sessionId === "string" ? sessions.find(s => s.id === sessionId) : undefined;
  if (!session) return {sessionId: null};
  const project = projects.find(p => p.id === session.projectId);
  return {
    sessionId: session.id,
    sessionName: oneLine(session.name),
    project: project ? oneLine(project.name) : undefined,
    cwd: session.worktreePath || session.config.projectDir,
    transcript: session.config.codingAgent === "claude" ? transcriptOf(session) : undefined,
  };
}

const sizeOf = (v: unknown, fallback: number, max: number) =>
  (typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(2, Math.floor(v))) : fallback);

export function ptySize(cols: unknown, rows: unknown): {cols: number; rows: number} {
  return {cols: sizeOf(cols, 80, 1000), rows: sizeOf(rows, 24, 500)};
}

export function localDateStamp(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
