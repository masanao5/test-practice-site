import { applyAnswer, modeForItem, normalizeReading, orientProblem, pickWeightedByMode } from "./scoring";
import { emptyState, Item, ItemState, QuestionMode } from "./types";
import { genMath, mathChoices, newSeed, parseGen } from "./math";

export interface Candidate {
  item: Item;
  state: ItemState;
}

interface RetryEntry {
  itemId: string;
  dueAt: number;
  times: number;
  /** 初回の解答で誤答したときの方式 */
  mode: QuestionMode;
  /** 数学：誤答した問題の種。再出題では同じ種から同じ問題を作る（6.4） */
  seed?: number;
}

export interface ServedProblem {
  item: Item;
  /** 向きを反映した問い（設計書 6.1 / 6.3） */
  prompt: string;
  /** 向きを反映した正解 */
  answer: string;
  /** 選択肢の材料（向きに合わせた同種の答え） */
  answerPool: string[];
  /** 事前生成の候補（向きに合うときだけ入る） */
  distractors?: string[];
  mode: QuestionMode;
  /** 選択肢の目標数（6択、または自作4〜5件・候補不足時の4択。6.2 / 6.5） */
  choiceCount?: number;
  retry: boolean;
  index: number;
  /** 数学：この問題の乱数の種（解答の記録に含めて送る。6.4） */
  seed?: number;
  /** 数学：正解を含む選択肢（種から並びも決まる） */
  choices?: string[];
  /** 数学：数値入力の判定に使う値（式を答える型は NaN） */
  value?: number;
  /** 数学：式を答える型か（選択肢のみ） */
  mathKind?: "num" | "expr";
  /** 数学：型の名前（「一次方程式」など。出題画面の見出し） */
  label?: string;
}

export interface AnswerOutcome {
  correct: boolean;
  /** 記録に反映した後の状態 */
  nextState: ItemState;
  /** 復習（再出題）の解答だった */
  retry: boolean;
  /** この解答で再出題を予定したか */
  retryScheduled: boolean;
}

/**
 * 1セット分の出題を司る。設計書 5.4:
 * 誤答は2〜4問後に再出題し、同一セット内で最大2回。
 * 残り問題数が足りなければセットを最大2問延長する。
 */
export class SetSession {
  readonly size: number;
  private candidates: Map<string, Candidate>;
  private allItems: Item[];
  private order: string[] = [];
  private retries: RetryEntry[] = [];
  private served: ServedProblem[] = [];
  private servedIds = new Set<string>();
  private retryCount = new Map<string, number>();
  private extended = 0;
  private nowMs: number;
  private rng: () => number;
  private typedEnabled: boolean;
  private subject: string;
  private dir: "fwd" | "rev";
  private hand = false;
  private lastId: string | null = null;
  /** 中断時に表示していた問題。復元後はこれをそのまま1問目に出す（4.2 / V11） */
  private restoredCurrent: ServedProblem | null = null;
  /** 直近に出した問題（中断時に表示していた問題を保存するため） */
  private lastServed: ServedProblem | null = null;

  constructor(opts: {
    size: number;
    candidates: Candidate[];
    nowMs: number;
    typedEnabled?: boolean;
    subject?: string;
    dir?: "fwd" | "rev";
    rng?: () => number;
    /** 自作テスト：手書きで答えて自己採点する（6.5） */
    hand?: boolean;
  }) {
    this.hand = opts.hand ?? false;
    this.size = opts.size;
    this.candidates = new Map(opts.candidates.map((c) => [c.item.id, c]));
    this.allItems = opts.candidates.map((c) => c.item);
    this.nowMs = opts.nowMs;
    this.rng = opts.rng ?? Math.random;
    this.typedEnabled = opts.typedEnabled ?? true;
    this.subject = opts.subject ?? "";
    this.dir = opts.dir ?? "fwd";
  }

  /** 次に出す問題。もう無ければ null */
  next(): ServedProblem | null {
    const position = this.served.length + 1;

    // 中断時に表示していた問題を、そのまま続きとして出す（4.2 / V11）
    if (this.restoredCurrent) {
      const s = { ...this.restoredCurrent, index: position };
      this.restoredCurrent = null;
      this.served.push(s);
      this.lastId = s.item.id;
      this.lastServed = s;
      return s;
    }

    // 予定時刻に達した再出題を優先
    const dueIdx = this.retries.findIndex((r) => r.dueAt <= position);
    if (dueIdx >= 0) {
      const r = this.retries.splice(dueIdx, 1)[0];
      const c = this.candidates.get(r.itemId);
      if (c) {
        const s = this.serve(c.item, r.mode, true, position, r.seed);
        this.served.push(s);
        this.lastId = c.item.id;
        this.lastServed = s;
        return s;
      }
    }

    const initialServed = this.served.filter((s) => !s.retry).length;
    const canExtend = this.extended < 2;

    if (initialServed >= this.size) {
      // 初回枠は消化済み。再出題が残っていれば延長して出す
      if (dueIdx < 0 && this.retries.length > 0 && canExtend) {
        const r = this.retries.shift()!;
        const c = this.candidates.get(r.itemId);
        if (c) {
          this.extended += 1;
          const s = this.serve(c.item, r.mode, true, position, r.seed);
          this.served.push(s);
          this.lastId = c.item.id;
          this.lastServed = s;
          return s;
        }
      }
      this.retries = [];
      return null;
    }

    const pool: Candidate[] = [];
    for (const c of this.candidates.values()) {
      if (!this.servedIds.has(c.item.id)) pool.push(c);
    }
    const pickPool = pool.length > 0 ? pool : [...this.candidates.values()];
    if (pickPool.length === 0) return null;

    const picked = pickWeightedByMode(pickPool, (st) => this.modeFor(st), this.nowMs, this.lastId, this.rng);
    if (!picked) return null;

    this.servedIds.add(picked.item.id);
    const mode = this.modeFor(picked.state);
    const s = this.serve(picked.item, mode, false, position);
    this.served.push(s);
    this.lastId = picked.item.id;
    this.lastServed = s;
    return s;
  }

  /** 現在の問題に答える。state は呼び出し側が保持している最新を使う */
  answer(problem: ServedProblem, state: ItemState, correct: boolean, ms: number, partial = false, skipped = false): AnswerOutcome {
    const nextState = applyAnswer(
      { state, mode: problem.mode, correct, ms, isRetry: problem.retry, partial },
      this.nowMs,
    );

    let retryScheduled = false;
    // 設計書 5.4: 誤答は2〜4問後に再出題し、同一セット内で最大2回。
    // 初回だけでなく、再出題でまた誤答したときも次の再出題を予約する。
    // 5.8: 書き込み型の△（あやふや）は再出題1回まで、×は2回まで。
    // 5.4「飛ばす」は誤答として記録するが、再出題は行わない。
    if (!correct && !skipped) {
      const times = this.retryCount.get(problem.item.id) ?? 0;
      const maxRetries = partial ? 1 : 2;
      if (times < maxRetries) {
        this.retryCount.set(problem.item.id, times + 1);
        this.retries.push({
          itemId: problem.item.id,
          dueAt: problem.index + 2 + Math.floor(this.rng() * 3),
          times: times + 1,
          mode: problem.mode,
          seed: problem.seed,
        });
        retryScheduled = true;
      }
    }
    // 復習で正解したら以降の再出題は取り消す
    if (problem.retry && correct) {
      this.retries = this.retries.filter((r) => r.itemId !== problem.item.id);
    }
    return { correct, nextState, retry: problem.retry, retryScheduled };
  }

  /**
   * 設計書 6.1 / 6.3: 向きを反映した1問を作る。
   * 数学（6.4）は gen から作り、seed が渡されれば（再出題・中断復帰）同じ問題を再現する。
   */
  private serve(item: Item, mode: QuestionMode, retry: boolean, index: number, seed?: number): ServedProblem {
    if (item.gen) {
      const tpl = parseGen(item.gen);
      if (tpl) {
        const sd = seed ?? newSeed(this.rng);
        const g = genMath(tpl, sd);
        // 式を答える型（因数分解など）は選択肢のみ（6.4）
        const m: QuestionMode = g.kind === "expr" ? "choice" : mode;
        return {
          item,
          prompt: g.prompt,
          answer: g.answer,
          answerPool: [],
          mode: m,
          retry,
          index,
          seed: sd,
          choices: m === "choice" ? mathChoices(g, sd) : undefined,
          value: g.value,
          mathKind: g.kind,
          label: g.name,
        };
      }
    }
    const o = orientProblem(item, this.subject, this.dir, this.allItems);
    // 設計書 6.5: 自作テストで項目が6件未満（4〜5件）なら4択にする
    const choiceCount = this.subject === "my" && this.allItems.length < 6 ? 4 : 6;
    return {
      item,
      prompt: o.prompt,
      answer: o.answer,
      answerPool: o.answerPool,
      distractors: o.distractors,
      mode,
      choiceCount,
      retry,
      index,
    };
  }

  private modeFor(state: ItemState): QuestionMode {
    if (this.subject === "my") {
      // 6.5: 自作テストは手書き(自己採点)にもできる。項目が少ないと選択肢が作れないので入力式にする
      if (this.hand) return "writing";
      if (this.allItems.length < 4) return "typed";
    }
    return modeForItem(this.subject, this.dir, state.level, this.typedEnabled);
  }

  snapshot() {
    return {
      servedIds: [...this.servedIds],
      retries: this.retries.map((r) => ({ ...r })),
      retryCount: Object.fromEntries(this.retryCount),
      extended: this.extended,
      servedIndex: this.served.length,
      lastId: this.lastId,
      current: this.lastServed
        ? { itemId: this.lastServed.item.id, mode: this.lastServed.mode, retry: this.lastServed.retry, seed: this.lastServed.seed }
        : null,
    };
  }

  restore(s: {
    servedIds: string[];
    retries: Array<{ itemId: string; dueAt: number; times: number; mode: QuestionMode; seed?: number }>;
    retryCount: Record<string, number>;
    extended: number;
    initialServed: number;
    current?: { itemId: string; mode: QuestionMode; retry: boolean; seed?: number } | null;
  }) {
    this.servedIds = new Set(s.servedIds);
    this.retries = s.retries.map((r) => ({ ...r }));
    this.retryCount = new Map(Object.entries(s.retryCount));
    this.extended = s.extended;
    // served は「何問目か」のカウンタとしてのみ使うので、ダミーで埋める
    this.served = Array.from({ length: s.initialServed }, (_, i) => ({
      item: { id: `__restored_${i}`, prompt: "", answer: "" },
      prompt: "",
      answer: "",
      answerPool: [],
      mode: "choice" as QuestionMode,
      retry: false,
      index: i + 1,
    }));
    this.lastId = s.servedIds.length > 0 ? s.servedIds[s.servedIds.length - 1] : null;

    // 中断時に表示していた問題を復元する。再出題の予定に無ければ、そのまま出す
    if (s.current) {
      const c = this.candidates.get(s.current.itemId);
      if (c) {
        this.restoredCurrent = this.serve(c.item, s.current.mode, s.current.retry, this.served.length + 1, s.current.seed);
        this.lastId = c.item.id;
      }
    }
  }

  get servedCount(): number {
    return this.served.length;
  }

  get initialCount(): number {
    return this.served.filter((s) => !s.retry).length;
  }

  get pendingRetries(): number {
    return this.retries.length;
  }

  get progress(): { current: number; total: number } {
    const total = this.size + this.extended + this.pendingRetries;
    return { current: Math.min(this.served.length, total), total };
  }
}

/** 選択肢を作る。候補の上位から重みつきで選び、6択で5語に満たなければ4択へ切り替える（設計書 6.2） */
export function buildChoices(
  item: Item,
  allAnswers: string[],
  rng: () => number = Math.random,
  count = 6,
): string[] {
  const answer = item.answer;
  const answerKey = normalizeReading(answer);
  const pool = (item.distractors && item.distractors.length > 0 ? item.distractors : allAnswers)
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s !== answer && normalizeReading(s) !== answerKey);
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const p of pool) {
    const k = normalizeReading(p);
    if (seen.has(k)) continue;
    seen.add(k);
    unique.push(p);
    if (unique.length >= 64) break;
  }

  // 設計書 6.2: 6択予定で候補が5語に満たなければ4択に切り替える
  const effectiveCount = count === 6 && unique.length < 5 ? 4 : count;
  const n = Math.min(Math.max(0, effectiveCount - 1), unique.length);

  // 類似度順（先頭ほど上位）の重みつき非復元抽出
  const weighted = unique.map((text, rank) => ({ text, weight: 1 / (1 + rank * 0.25) }));
  const picked: string[] = [];
  for (let k = 0; k < n && weighted.length > 0; k++) {
    const total = weighted.reduce((acc, w) => acc + w.weight, 0);
    let r = rng() * total;
    let pickIdx = weighted.length - 1;
    for (let i = 0; i < weighted.length; i++) {
      r -= weighted[i].weight;
      if (r <= 0) {
        pickIdx = i;
        break;
      }
    }
    picked.push(weighted[pickIdx].text);
    weighted.splice(pickIdx, 1);
  }

  const out = [answer, ...picked];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function emptyCandidates(items: Item[]): Candidate[] {
  return items.map((item) => ({ item, state: emptyState() }));
}
