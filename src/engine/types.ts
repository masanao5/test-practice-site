export type Direction = "fwd" | "rev";

export type QuestionMode = "choice" | "typed" | "writing";

/** 設計書 5.2: 利用者×項目×方向ごとに持つ学習状態 */
export interface ItemState {
  asked: number;
  correct: number;
  /** 誤答の累積（減衰して重み計算に使う） */
  err: number;
  lastAsked: number | null;
  lastWrong: number | null;
  /** 最後に正解した日 (YYYY-MM-DD) */
  lastOkDay: string | null;
  /** 別の日に連続で正解した日数 */
  okDays: number;
  /** 解答時間の指数移動平均 ms */
  msEma: number | null;
  /** 速く正解した連続回数 */
  streak: number;
  /** 入力式で連続正解した回数（L2→L3判定用。速度に依存しない。設計書 5.5） */
  typedOkStreak?: number;
  /** 習熟段階 L0..L3 */
  level: 0 | 1 | 2 | 3;
  /** 数学の再出題用シード */
  errSeed: number | null;
  clientAt?: number;
}

export const emptyState = (): ItemState => ({
  asked: 0,
  correct: 0,
  err: 0,
  lastAsked: null,
  lastWrong: null,
  lastOkDay: null,
  okDays: 0,
  msEma: null,
  streak: 0,
  typedOkStreak: 0,
  level: 0,
  errSeed: null,
});

export interface Item {
  id: string;
  prompt: string;
  answer: string;
  /** 選択肢候補（事前生成）。最大64語 */
  distractors?: string[];
  example?: string;
  /** 数学：式のひな形と変数の範囲（JSON文字列。6.4） */
  gen?: string;
  /** 漢字の例文（〔　〕入り） */
  sentence?: string;
  /** 読み（書き取りのヒント表示用） */
  reading?: string;
}

export const FAST_MS: Record<QuestionMode, number> = { choice: 2000, typed: 4000, writing: Infinity };
export const SLOW_MS: Record<QuestionMode, number> = { choice: 5000, typed: 10000, writing: Infinity };

/** 連打対策の下限（設計書 5.7） */
export const MIN_ANSWER_MS = 1200;
export const MAX_ANSWER_MS = 60_000;
/** 直近除外の窓（秒） */
export const RECENT_WINDOW_SEC = 600;
