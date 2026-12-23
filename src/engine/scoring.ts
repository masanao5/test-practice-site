import {
  emptyState,
  FAST_MS,
  Item,
  ItemState,
  MAX_ANSWER_MS,
  MIN_ANSWER_MS,
  QuestionMode,
  RECENT_WINDOW_SEC,
  SLOW_MS,
} from "./types";

export { emptyState };

const DAY_MS = 86_400_000;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** 経過日数。nowMs と last(ms) から。null は「未出題」扱いで Infinity を返す */
function elapsedDays(nowMs: number, lastMs: number | null): number {
  if (lastMs === null) return Infinity;
  return Math.max(0, (nowMs - lastMs) / DAY_MS);
}

export interface WeightInput {
  state: ItemState;
  mode: QuestionMode;
  nowMs: number;
}

/**
 * 設計書 5.3 の重み。
 * w = 未出題 × 誤答 × 経過 × 直近 × 遅さ × 速さ
 */
export function computeWeight(state: ItemState, mode: QuestionMode, nowMs: number): number {
  if (state.asked === 0) return 4;

  const sinceWrong = elapsedDays(nowMs, state.lastWrong);
  const errEff = Number.isFinite(sinceWrong) ? state.err * Math.pow(0.5, sinceWrong / 7) : 0;
  const errFactor = clamp(1 + 3 * errEff, 1, 12);

  const sinceAsked = elapsedDays(nowMs, state.lastAsked);
  const elapsedFactor = Number.isFinite(sinceAsked) ? clamp(1 + sinceAsked / 10, 1, 4) : 1;

  const recent = state.lastAsked !== null && nowMs - state.lastAsked <= RECENT_WINDOW_SEC * 1000 ? 0.05 : 1;

  const fast = FAST_MS[mode];
  const slow = SLOW_MS[mode];
  let slowFactor = 1;
  if (state.msEma !== null && Number.isFinite(fast) && slow > fast) {
    slowFactor = 1 + 2 * clamp((state.msEma - fast) / (slow - fast), 0, 1);
  }
  let fastFactor = 1;
  if (state.msEma !== null && Number.isFinite(fast) && state.msEma <= fast && state.streak > 0) {
    fastFactor = Math.max(0.25, 1 / (1 + 0.35 * state.streak));
  }

  const w = errFactor * elapsedFactor * recent * slowFactor * fastFactor;
  return Number.isFinite(w) ? w : 0;
}

/** 重み付き抽出。直前の問題は除外（候補が1つだけなら例外） */
export function pickWeighted(
  candidates: Array<{ item: Item; state: ItemState }>,
  mode: QuestionMode,
  nowMs: number,
  avoidId: string | null,
  rng: () => number = Math.random,
): { item: Item; state: ItemState; weight: number } | null {
  const usable = candidates.filter((c) => c.item.id !== avoidId);
  const pool = usable.length > 0 ? usable : candidates;
  if (pool.length === 0) return null;

  const weights = pool.map((c) => Math.max(1e-9, computeWeight(c.state, mode, nowMs)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return { ...pool[i], weight: weights[i] };
  }
  const last = pool.length - 1;
  return { ...pool[last], weight: weights[last] };
}

/** 候補それぞれの出題方式で重みを計算して抽出する（設計書 5.3 / 5.5） */
export function pickWeightedByMode(
  candidates: Array<{ item: Item; state: ItemState }>,
  modeOf: (state: ItemState) => QuestionMode,
  nowMs: number,
  avoidId: string | null,
  rng: () => number = Math.random,
): { item: Item; state: ItemState; weight: number } | null {
  const usable = candidates.filter((c) => c.item.id !== avoidId);
  const pool = usable.length > 0 ? usable : candidates;
  if (pool.length === 0) return null;

  const weights = pool.map((c) => Math.max(1e-9, computeWeight(c.state, modeOf(c.state), nowMs)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = rng() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return { ...pool[i], weight: weights[i] };
  }
  const last = pool.length - 1;
  return { ...pool[last], weight: weights[last] };
}

export interface AnswerRecord {
  state: ItemState;
  mode: QuestionMode;
  correct: boolean;
  ms: number;
  /** 再出題（初回ではない）の解答か */
  isRetry: boolean;
  /** 書き込み型の△（あやふや）。誤答を半分として扱う */
  partial?: boolean;
  /** 5.7 総時間の整合が取れないとき、解答時間を評価に使わない */
  ignoreTime?: boolean;
}

/**
 * 設計書 5.7「総時間の整合」。1回の送信内の解答時間の合計が、実際の経過時間
 * ×1.05 を超えるなら、解答時間の項目を破棄する（正誤は記録する）。
 * 経過時間は「最初の解答から最後の解答までの間＋最後の解答にかかった時間」で見積もる。
 */
export function timeSuspicious(events: Array<{ clientAt: number; ms: number; mode: QuestionMode }>): boolean {
  const timed = events.filter((e) => e.mode !== "writing");
  if (timed.length < 2) return false;
  const sum = timed.reduce((a, e) => a + clampAnswerMs(e.ms), 0);
  const first = timed.reduce((best, e) => (e.clientAt < best.clientAt ? e : best), timed[0]);
  const lastEnd = timed.reduce(
    (best, e) => Math.max(best, e.clientAt),
    timed[0].clientAt,
  );
  // クライアントの clientAt は「解答を終えた時刻」。最初に解き始めた時刻から
  // 最後に解き終えた時刻までを、実際の経過時間とする（5.7）。
  const span = Math.max(0, lastEnd - (first.clientAt - clampAnswerMs(first.ms)));
  // 通信の遅れや時計のずれのぶん、2秒だけ余裕を持たせる
  return sum > span * 1.05 + 2000;
}

/** 1.2秒未満の連打を無効とみなす */
export const isTooFast = (ms: number) => ms < MIN_ANSWER_MS;
export const clampAnswerMs = (ms: number) => clamp(Number.isFinite(ms) ? ms : 0, 0, MAX_ANSWER_MS);

const todayStr = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const EMA_ALPHA = 0.3;

/**
 * 状態更新。設計書 5.4/5.5:
 * - 再出題の結果は asked/correct/err/streak/level に反映しない
 * - 誤答で1段階下がる（L1は据え置き）
 * - 選択式で別の日に2回連続正解 → L2, 入力式で2回連続正解 → L3
 */
export function applyAnswer(rec: AnswerRecord, nowMs: number): ItemState {
  const s: ItemState = { ...rec.state };

  if (rec.isRetry) {
    // 復習のみ。最終出題時刻のみ更新する
    s.lastAsked = nowMs;
    return s;
  }

  s.asked += 1;
  if (rec.correct) s.correct += 1;

  // 書き込み型は時間を評価に使わず、習熟段階も動かさない（設計書 5.8）
  if (rec.mode === "writing") {
    if (rec.correct) {
      s.streak = 0;
    } else {
      s.err += rec.partial ? 0.5 : 1;
      s.lastWrong = nowMs;
      s.streak = 0;
    }
    s.lastAsked = nowMs;
    return s;
  }

  // 5.7 総時間の整合が取れないときは、解答時間の項目（ms_ema・速さ・遅さ）だけを
  // 破棄する。正誤・誤答・習熟段階（初回はL1、誤答で下がる）は記録する。
  if (rec.ignoreTime) {
    if (!rec.correct) {
      s.err += 1;
      s.lastWrong = nowMs;
      s.streak = 0;
      s.typedOkStreak = 0;
      s.okDays = 0;
      if (s.level > 1) s.level = (s.level - 1) as ItemState["level"];
    }
    if (s.level === 0) s.level = 1 as ItemState["level"];
    s.lastAsked = nowMs;
    return s;
  }

  const ms = clampAnswerMs(rec.ms);
  s.msEma = s.msEma === null ? ms : s.msEma * (1 - EMA_ALPHA) + ms * EMA_ALPHA;

  const today = todayStr(nowMs);
  if (rec.correct) {
    // 5.5: 「別の日に2回連続で正解」を okDays で数える
    if (s.lastOkDay !== today) {
      s.okDays = s.okDays + 1;
      s.lastOkDay = today;
    }
    const fast = FAST_MS[rec.mode];
    // streak は「速く正解した連続回数」。遅い正解が挟まったら途切れる
    if (ms <= fast) {
      s.streak = s.streak + 1;
    } else {
      s.streak = 0;
    }
    // 入力式の連続正解回数（速度を問わない。L2→L3判定用）
    if (rec.mode === "typed") {
      s.typedOkStreak = (s.typedOkStreak ?? 0) + 1;
    }
    // L1→L2: 選択式で別の日に2回連続正解（5.5）
    if (rec.mode === "choice" && s.okDays >= 2 && s.level <= 1) s.level = 2 as ItemState["level"];
    // L2→L3: 入力式で2回連続正解（速度・日にちの条件は無い）
    if (rec.mode === "typed" && (s.typedOkStreak ?? 0) >= 2 && s.level === 2) s.level = 3 as ItemState["level"];
  } else {
    s.err += 1;
    s.lastWrong = nowMs;
    s.streak = 0;
    s.typedOkStreak = 0;
    // 誤答で「別の日の連続正解」も途切れる（5.5 の連続の意味）
    s.okDays = 0;
    if (s.level > 1) s.level = (s.level - 1) as ItemState["level"];
  }

  // 5.5: L0→L1 は初回の出題後（正誤を問わない）
  if (s.level === 0) s.level = 1 as ItemState["level"];
  s.lastAsked = nowMs;
  return s;
}

/** 習熟段階から出題方式を決める（入力式オフなら L1 止まり） */
export function modeForLevel(level: number, typedEnabled: boolean): QuestionMode {
  if (!typedEnabled) return "choice";
  return level >= 2 ? "typed" : "choice";
}

/**
 * 教科・向きを含めた出題方式（設計書 6.3）。
 * 漢字は「読み→書き」が書き込み（自己採点）、「書き→読み」は入力式。
 * 書き込み型は習熟段階を使わない。
 */
export function modeForItem(
  subject: string,
  dir: "fwd" | "rev",
  level: number,
  typedEnabled: boolean,
): QuestionMode {
  if (subject === "kanji") {
    if (dir === "fwd") return "writing";
    return typedEnabled ? "typed" : "choice";
  }
  return modeForLevel(level, typedEnabled);
}

export interface OrientedProblem {
  /** 画面に出す問い */
  prompt: string;
  /** 正解（記録・判定に使う） */
  answer: string;
  /** 事前生成の選択肢候補（あれば） */
  distractors?: string[];
  /** 選択肢の材料にする同種の答えばかりの配列 */
  answerPool: string[];
}

/** 項目ID参照（`bookId:no` または `no`）を配列内の項目に解決する（設計書 6.2） */
export function resolveItemRef(ref: string, byId: Map<string, Item>): Item | undefined {
  const direct = byId.get(ref);
  if (direct) return direct;
  const idx = ref.lastIndexOf(":");
  if (idx >= 0) return byId.get(ref.slice(idx + 1));
  return undefined;
}

/** 設計書 6.2: 事前候補配列が項目ID参照なら指定側の文言へ解決する */
function resolveDistractors(
  refs: string[] | undefined,
  byId: Map<string, Item>,
  pick: (item: Item) => string,
  keepLegacyStrings: boolean,
): string[] | undefined {
  if (!refs || refs.length === 0) return undefined;
  const resolved: string[] = [];
  let matchedAny = false;
  for (const r of refs) {
    const found = resolveItemRef(r, byId);
    if (found) {
      matchedAny = true;
      resolved.push(pick(found));
    } else if (keepLegacyStrings) {
      resolved.push(r);
    }
  }
  if (matchedAny) return resolved;
  return keepLegacyStrings ? refs : undefined;
}

/**
 * 設計書 6.1 / 6.2 / 6.3: 出題の向きを反映する。
 * 英単語の「日→英」は日本語の意味を見せて英語を答える。
 * 項目IDで保存された選択肢候補は、日→英でも英語の見出し語側に解決して使う。
 * 漢字の「書き→読み」は熟語を見せて読みを答える。
 */
export function orientProblem(item: Item, subject: string, dir: "fwd" | "rev", all: Item[]): OrientedProblem {
  const byId = new Map(all.map((i) => [i.id, i]));
  if (dir !== "rev" || (subject !== "english" && subject !== "kanji")) {
    const distractors = subject === "english"
      ? resolveDistractors(item.distractors, byId, (i) => i.answer, true)
      : item.distractors;
    return { prompt: item.prompt, answer: item.answer, distractors, answerPool: all.map((i) => i.answer) };
  }
  if (subject === "english") {
    // 項目IDの候補があれば英語の見出し語へ解決する。旧来の意味文字列はそのまま使わない
    const distractors = resolveDistractors(item.distractors, byId, (i) => i.prompt, false);
    return {
      prompt: item.answer,
      answer: item.prompt,
      distractors,
      answerPool: all.map((i) => i.prompt),
    };
  }
  // 漢字の書き→読み。熟語を見せて読みを答える
  const reading = item.reading ?? item.prompt;
  return {
    prompt: item.answer,
    answer: reading,
    distractors: undefined,
    answerPool: all.map((i) => i.reading ?? i.prompt),
  };
}

export interface SetPlanInput {
  size: number;
  candidates: Array<{ item: Item; state: ItemState }>;
  mode: QuestionMode;
  nowMs: number;
  rng?: () => number;
}

export interface PlannedProblem {
  item: Item;
  /** 何問目に出すか（1始まり） */
  position: number;
  /** 再出題か */
  retry: boolean;
  retryOf?: string;
}

/**
 * セットを組む。誤答の再出題は「2〜4問後」に割り込ませ、最大2回。
 * 残りが足りなければ最大2問まで延長。
 */
export function planSet(input: SetPlanInput): PlannedProblem[] {
  const { size, candidates, mode, nowMs } = input;
  const rng = input.rng ?? Math.random;
  const byId = new Map(candidates.map((c) => [c.item.id, c]));
  const chosen: PlannedProblem[] = [];
  const usedIds = new Set<string>();
  let lastId: string | null = null;

  // 初回出題分
  const initialTarget = size;
  let guard = 0;
  while (chosen.filter((c) => !c.retry).length < initialTarget && guard++ < 10_000) {
    const remaining = candidates.filter((c) => !usedIds.has(c.item.id));
    const pool = remaining.length > 0 ? remaining : candidates;
    const picked = pickWeighted(pool, mode, nowMs, lastId, rng);
    if (!picked) break;
    if (pool.length < initialTarget && usedIds.has(picked.item.id)) break;
    usedIds.add(picked.item.id);
    chosen.push({ item: picked.item, position: chosen.length + 1, retry: false });
    lastId = picked.item.id;
  }

  // 再出題の挿入予定（誤答したものだけ）
  const retryQueue: Array<{ id: string; dueAt: number; times: number }> = [];

  // 問題を並べ直す: 初回の列に、再出題予定を差し込む
  const finalPlan: PlannedProblem[] = [];
  const initialQueue = chosen.slice();

  let extended = 0;
  while (initialQueue.length > 0 || retryQueue.length > 0) {
    // 期限が来た再出題を優先
    const due = retryQueue.findIndex((r) => r.dueAt <= finalPlan.length + 1);
    if (due >= 0) {
      const r = retryQueue.splice(due, 1)[0];
      const c = byId.get(r.id)!;
      finalPlan.push({ item: c.item, position: finalPlan.length + 1, retry: true, retryOf: r.id });
      lastId = r.id;
      continue;
    }
    if (initialQueue.length > 0) {
      const p = initialQueue.shift()!;
      // 直前と同じ問題は飛ばす（候補が少ないときのみ例外）
      if (p.item.id === lastId && initialQueue.length > 0) {
        initialQueue.push(p);
        const next = initialQueue.shift()!;
        finalPlan.push({ ...next, position: finalPlan.length + 1 });
        lastId = next.item.id;
        continue;
      }
      finalPlan.push({ ...p, position: finalPlan.length + 1 });
      lastId = p.item.id;
    } else if (extended < 2) {
      // 再出題の枠を確保するためセットを最大2問延長
      extended++;
      finalPlan.push({
        item: byId.get(retryQueue[0].id)!.item,
        position: finalPlan.length + 1,
        retry: true,
        retryOf: retryQueue[0].id,
      });
      retryQueue.shift();
    } else {
      // 延長上限に達したら残りの再出題は打ち切り
      retryQueue.length = 0;
    }
  }

  return finalPlan;
}

/** 誤答したときに再出題の予定を作る（2〜4問後） */
export function scheduleRetry(
  queue: Array<{ id: string; dueAt: number; times: number }>,
  itemId: string,
  currentPosition: number,
  rng: () => number = Math.random,
): void {
  const existing = queue.find((q) => q.id === itemId);
  if (existing) {
    if (existing.times >= 2) return;
    existing.times += 1;
    existing.dueAt = currentPosition + 2 + Math.floor(rng() * 3);
    return;
  }
  queue.push({ id: itemId, dueAt: currentPosition + 2 + Math.floor(rng() * 3), times: 1 });
}

/** ひらがな/カタカナの揺れを統一して比較（設計書 6.3） */
export function normalizeReading(s: string): string {
  return s
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60))
    .replace(/[\s\u3000]/g, "")
    .toLowerCase();
}

/** 英単語の大小文字・前後空白を無視（設計書 6.1） */
export function normalizeWord(s: string): string {
  return s.trim().toLowerCase().replace(/\s+/g, " ");
}

/** 分数・小数の同値を許す判定（設計書 6.4） */
export function parseNumberLoose(s: string): number | null {
  // 全角数字・全角マイナス（−／－／ー）・全角スラッシュを半角にそろえる
  const t = s
    .trim()
    .replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))
    .replace(/[−－ー]/g, "-")
    .replace(/[／]/g, "/");
  const frac = t.match(/^(-?\d+)\s*\/\s*(\d+)$/);
  if (frac) {
    const d = Number(frac[2]);
    if (d === 0) return null;
    return Number(frac[1]) / d;
  }
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
}
