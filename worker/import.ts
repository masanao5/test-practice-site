/**
 * 教材の取込（設計書 6.2 / 6.3 / 8.4）。
 * 出題時の計算を避けるため、英単語の選択肢は取込時に作って保存する（M1）。
 * 再取込は「追加・変更・削除・変化なし」の差分を出し、確認後に確定する（M4）。
 *
 * このファイルは D1 に触らない純粋関数だけを置く（単体テストで固定するため）。
 */

export interface ImportItem {
  /** 英単語の語番号。(book_id, no) が照合キー（8.4 の優先順位1） */
  no?: number;
  /** 固定ID列。あれば最優先で照合する（8.4 の優先順位2） */
  uid?: string;
  /** 固定IDがない教材の照合に使う（8.4 の優先順位3） */
  group_no?: number;
  prompt: string;
  answer: string;
  pos?: string;
  example?: string;
  gen?: string;
  reading?: string;
  sentence?: string;
  distractors?: string[];
}

export interface ImportBook {
  id: string;
  subject: string;
  kind: string;
  title: string;
  version?: number;
  items: ImportItem[];
}

export interface ExistingItem {
  id: string;
  no: number | null;
  prompt: string;
  answer: string;
  group_no?: number | null;
}

export const IMPORT_MAX_ITEMS = 2000;
export const IMPORT_MAX_TEXT = 500;

/** 照合キー。英単語は語番号、それ以外は uid、最後は (group_no, prompt)（8.4） */
export function matchKey(item: { no?: number | null; uid?: string; group_no?: number | null; prompt: string }, subject: string): string {
  if (item.uid) return `uid:${item.uid}`;
  if (subject === "english" && item.no != null) return `no:${item.no}`;
  return `gp:${item.group_no ?? 0}:${item.prompt}`;
}

/** レーベンシュタイン距離。短い教材データの類似度に使う */
export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}

/**
 * 英単語の選択肢候補を作る（設計書 6.2）。
 * 同じ品詞・近い綴り・近い長さを優先。同じ意味（同義語）は候補から外す。
 * 最大64語を保存し、出題時にこの中から選ぶ。
 */
export function makeDistractors(items: ImportItem[], index: number, max = 64): string[] {
  const target = items[index];
  const targetAnswer = meaningKey(target.answer);
  const targetPrompt = target.prompt.toLowerCase();
  const scored: Array<{ answer: string; score: number }> = [];
  const seen = new Set<string>([targetAnswer]);

  for (let i = 0; i < items.length; i++) {
    if (i === index) continue;
    const other = items[i];
    const answer = normalizeMeaning(other.answer);
    if (!answer || seen.has(meaningKey(other.answer))) continue; // 同義語・同じ語幹は候補にしない
    seen.add(meaningKey(other.answer));

    const prompt = other.prompt.toLowerCase();
    const dist = levenshtein(targetPrompt, prompt);
    let score = Math.max(0, 20 - dist * 2); // 綴りが近いほど高い
    score += Math.max(0, 10 - Math.abs(prompt.length - targetPrompt.length) * 2);
    if (target.pos && other.pos === target.pos) score += 8;
    // 前方一致（achieve → achievement）は語形が同じなので近い綴りとして優遇する
    if (sharedPrefix(targetPrompt, prompt) >= 4) score += 20;
    scored.push({ answer, score });
  }
  scored.sort((a, b) => b.score - a.score || a.answer.localeCompare(b.answer, "ja"));
  return scored.slice(0, max).map((s) => s.answer);
}

/**
 * 英単語の選択肢候補を「項目IDの配列」で作る（設計書 6.2）。
 * 文言を修正しても候補側の表記が食い違わないよう、意味文字列ではなく項目IDを保存する。
 */
export function makeDistractorIds(
  items: ImportItem[],
  index: number,
  idOf: (item: ImportItem, i: number) => string,
  max = 64,
): string[] {
  const target = items[index];
  const targetAnswer = meaningKey(target.answer);
  const targetPrompt = target.prompt.toLowerCase();
  const scored: Array<{ id: string; answer: string; score: number }> = [];
  const seen = new Set<string>([targetAnswer]);

  for (let i = 0; i < items.length; i++) {
    if (i === index) continue;
    const other = items[i];
    const answer = normalizeMeaning(other.answer);
    if (!answer || seen.has(meaningKey(other.answer))) continue;
    seen.add(meaningKey(other.answer));

    const prompt = other.prompt.toLowerCase();
    const dist = levenshtein(targetPrompt, prompt);
    let score = Math.max(0, 20 - dist * 2);
    score += Math.max(0, 10 - Math.abs(prompt.length - targetPrompt.length) * 2);
    if (target.pos && other.pos === target.pos) score += 8;
    if (sharedPrefix(targetPrompt, prompt) >= 4) score += 20;
    scored.push({ id: idOf(other, i), answer, score });
  }
  scored.sort((a, b) => b.score - a.score || a.answer.localeCompare(b.answer, "ja"));
  return scored.slice(0, max).map((s) => s.id);
}

/**
 * 意味の比較用キー。送り仮名の違い（達成 / 達成する）を同じ語として扱う。
 * これを候補から外さないと、正解とほぼ同じ意味の選択肢が並んでしまう。
 */
function meaningKey(s: string): string {
  return normalizeMeaning(s)
    .replace(/(する|した|がある|な)$/u, "")
    .trim();
}

function normalizeMeaning(s: string): string {
  return s
    .split("；")
    .map((x) => x.trim())
    .filter(Boolean)
    .sort()
    .join("；");
}

/** 先頭から何文字一致するか（achieve と achievement の近さを見る） */
function sharedPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return i;
}

export interface DiffResult {
  added: ImportItem[];
  changed: Array<{ before: ExistingItem; after: ImportItem }>;
  removed: ExistingItem[];
  unchanged: number;
  /** 答えだけが変わった項目（8.4: 学習状態を引き継ぐか確認する） */
  answerChanged: Array<{ before: ExistingItem; after: ImportItem }>;
}

export function diffBook(existing: ExistingItem[], incoming: ImportItem[], subject: string): DiffResult {
  const byKey = new Map<string, ExistingItem>();
  for (const e of existing) byKey.set(matchKey(e, subject), e);

  const added: ImportItem[] = [];
  const changed: Array<{ before: ExistingItem; after: ImportItem }> = [];
  const answerChanged: Array<{ before: ExistingItem; after: ImportItem }> = [];
  let unchanged = 0;
  const used = new Set<string>();

  for (const item of incoming) {
    const key = matchKey(item, subject);
    const before = byKey.get(key);
    if (!before) {
      added.push(item);
      continue;
    }
    used.add(key);
    if (before.prompt === item.prompt && before.answer === item.answer) {
      unchanged += 1;
    } else {
      changed.push({ before, after: item });
      if (before.prompt === item.prompt && before.answer !== item.answer) answerChanged.push({ before, after: item });
    }
  }

  const removed = existing.filter((e) => !used.has(matchKey(e, subject)));
  return { added, changed, removed, unchanged, answerChanged };
}

/** 取込本文の検査（9.2: 想定外の項目は拒否、文字数・件数に上限） */
export function validateImportBook(body: unknown): { ok: true; book: ImportBook } | { ok: false; message: string } {
  if (!body || typeof body !== "object") return { ok: false, message: "本文が不正です" };
  const b = body as Record<string, unknown>;
  const book = b.book as Record<string, unknown> | undefined;
  if (!book || typeof book !== "object") return { ok: false, message: "book がありません" };
  const id = typeof book.id === "string" ? book.id.trim() : "";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { ok: false, message: "教材IDは英数字・-・_の64文字までです" };
  const subject = typeof book.subject === "string" ? book.subject : "";
  if (!["english", "kanji", "math", "my"].includes(subject)) return { ok: false, message: "教科が不正です" };
  const kind = typeof book.kind === "string" ? book.kind : "";
  if (!["wordbook", "drill", "my"].includes(kind)) return { ok: false, message: "種類が不正です" };
  const title = typeof book.title === "string" ? book.title.trim() : "";
  if (!title || title.length > 100) return { ok: false, message: "題名は1〜100文字です" };

  const rawItems = book.items;
  if (!Array.isArray(rawItems) || rawItems.length === 0) return { ok: false, message: "items が空です" };
  if (rawItems.length > IMPORT_MAX_ITEMS) return { ok: false, message: `項目は${IMPORT_MAX_ITEMS}件までです` };

  const items: ImportItem[] = [];
  const seen = new Set<string>();
  for (const raw of rawItems) {
    if (!raw || typeof raw !== "object") return { ok: false, message: "項目の形が不正です" };
    const it = raw as Record<string, unknown>;
    const prompt = typeof it.prompt === "string" ? it.prompt.trim() : "";
    const answer = typeof it.answer === "string" ? it.answer.trim() : "";
    if (!prompt || !answer) return { ok: false, message: "問題文と答えは必須です" };
    if (prompt.length > IMPORT_MAX_TEXT || answer.length > IMPORT_MAX_TEXT) {
      return { ok: false, message: `問題文と答えは${IMPORT_MAX_TEXT}文字までです` };
    }
    const no = typeof it.no === "number" && Number.isInteger(it.no) && it.no > 0 && it.no <= 100000 ? it.no : undefined;
    if (subject === "english" && no === undefined && typeof it.uid !== "string") {
      return { ok: false, message: "英単語は no（語番号）か uid が必要です" };
    }
    const item: ImportItem = { prompt, answer };
    if (no !== undefined) item.no = no;
    if (typeof it.uid === "string" && it.uid.length <= 64) item.uid = it.uid;
    if (typeof it.group_no === "number" && Number.isInteger(it.group_no)) item.group_no = it.group_no;
    if (typeof it.pos === "string") item.pos = it.pos.slice(0, 20);
    if (typeof it.example === "string") item.example = it.example.slice(0, IMPORT_MAX_TEXT);
    if (typeof it.reading === "string") item.reading = it.reading.slice(0, IMPORT_MAX_TEXT);
    if (typeof it.sentence === "string") item.sentence = it.sentence.slice(0, IMPORT_MAX_TEXT);
    if (typeof it.gen === "string") item.gen = it.gen.slice(0, IMPORT_MAX_TEXT);
    if (Array.isArray(it.distractors)) {
      item.distractors = it.distractors.filter((d): d is string => typeof d === "string").slice(0, 64);
    }
    const key = matchKey(item, subject);
    if (seen.has(key)) return { ok: false, message: `同じ項目が2回あります: ${no ?? prompt}` };
    seen.add(key);
    items.push(item);
  }
  return { ok: true, book: { id, subject, kind, title, version: typeof book.version === "number" ? book.version : 1, items } };
}

export interface DiffSummary {
  added: number;
  changed: number;
  removed: number;
  unchanged: number;
  answerChanged: number;
  samples: {
    added: string[];
    changed: string[];
    removed: string[];
  };
}

export function summarizeDiff(diff: DiffResult): DiffSummary {
  const sample = (before: { prompt: string; answer: string }, after?: { prompt: string; answer: string }) => {
    if (!after) return before.prompt;
    return before.answer !== after.answer ? `${before.prompt}（${before.answer} → ${after.answer}）` : before.prompt;
  };
  return {
    added: diff.added.length,
    changed: diff.changed.length,
    removed: diff.removed.length,
    unchanged: diff.unchanged,
    answerChanged: diff.answerChanged.length,
    samples: {
      added: diff.added.slice(0, 5).map((x) => x.prompt),
      changed: diff.changed.slice(0, 5).map((x) => sample(x.before, x.after)),
      removed: diff.removed.slice(0, 5).map((x) => x.prompt),
    },
  };
}
