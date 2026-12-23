export type Subject = "kanji" | "english" | "math" | "my";
export type Direction = "fwd" | "rev";
export type Mode = "choice" | "typed" | "writing";

export interface BookItem {
  no: number;
  prompt: string;
  answer: string;
  reading?: string;
  sentence?: string;
  example?: string;
  distractors?: string[];
  /** 数学：式のひな形と変数の範囲（JSON文字列。6.4） */
  gen?: string;
}

export interface Book {
  id: string;
  subject: Subject;
  kind: "drill" | "wordbook" | "template" | "my";
  title: string;
  version: number;
  note?: string;
  items: BookItem[];
  /** 自作テスト：識別用の絵文字 */
  emoji?: string;
  /** 自作テスト：手書きで答えて自己採点する */
  hand?: boolean;
}

export interface UserInfo {
  id: string;
  name: string;
  nickname: string | null;
  grade: string | null;
  klass: string | null;
  role: "student" | "teacher" | "admin" | "guest";
  status: "active" | "provisional";
  emailMasked?: string | null;
  rankOptIn: boolean;
}

export interface DeviceInfo {
  id: string;
  deviceName: string;
  createdAt: string;
  lastSeenAt: string;
  current: boolean;
}

export interface Notice {
  id: string;
  title?: string | null;
  body: string;
  createdAt: string;
  author: string;
  /** 通常／重要。重要は目立たせて先頭に出す */
  importance?: "normal" | "important";
  /** 自分が既読にしたか（ログイン時のみ意味がある） */
  read?: boolean;
}

/** 同意の記録（利用規約・研究への協力。設計書 11.5） */
export interface AccountInfo {
  termsVersion: string | null;
  termsAt: string | null;
  researchConsent: boolean;
  consentAt: string | null;
  /** いま有効な利用規約の版 */
  termsCurrent: string;
}

export interface ProgressEntry {
  /** 初回正答率のもと */
  asked: number;
  correct: number;
  err: number;
  lastAsked: number | null;
  lastWrong: number | null;
  lastOkDay: string | null;
  okDays: number;
  msEma: number | null;
  streak: number;
  /** 入力式で連続正解した回数（L2→L3判定用。設計書 5.5） */
  typedOkStreak?: number;
  level: 0 | 1 | 2 | 3;
  errSeed: number | null;
  /** 最後に復習で正解した */
  reviewed?: boolean;
}

export interface DailyLog {
  cntSelf: number;
  cntChoice: number;
  cntTyped: number;
  cntRanked: number;
  discarded: number;
  sumMs: number;
  studySec: number;
}

/** サーバが返す日次記録（8.2 の daily_log）。date は YYYY-MM-DD */
export interface ServerDaily {
  date: string;
  cntSelf: number;
  cntChoice: number;
  cntTyped: number;
  cntRanked: number;
  discarded: number;
  sumMs: number;
  studySec: number;
}

export interface AnswerEvent {
  eventId: string;
  bookId: string;
  itemId: string;
  dir: Direction;
  mode: Mode;
  correct: boolean;
  ms: number;
  retry: boolean;
  clientAt: number;
  /** 数学の乱数の種（6.4）。数学以外は付けない */
  seed?: number;
}

export interface StoredSession {
  bookId: string;
  size: number;
  /** 範囲・苦手で絞ったときの対象（中断復帰にも引き継ぐ） */
  itemIds?: string[];
  dir: Direction;
  typedEnabled: boolean;
  savedAt: number;
  servedIds: string[];
  retries: Array<{ itemId: string; dueAt: number; times: number; mode: Mode; seed?: number }>;
  retryCount: Record<string, number>;
  extended: number;
  /** 中断時に表示していた問題（4.2 / V11） */
  current?: { itemId: string; mode: Mode; retry: boolean; seed?: number } | null;
  records: Array<{
    itemId: string;
    mode: Mode;
    retry: boolean;
    correct: boolean;
    ms: number;
    prompt: string;
    answer: string;
    tooFast?: boolean;
  }>;
}

export interface StudySettings {
  typedEnabled: boolean;
  sound: boolean;
  dir: Direction;
  /** 手書きキャンバスを出す */
  showCanvas: boolean;
  /** 答えが出たときに自動で読み上げる */
  autoSpeak: boolean;
  /** 答えの横に読み上げボタンを出す */
  speakButton: boolean;
  /** Space/Enter で読み上げる */
  keyboardSpeak: boolean;
  /** 0=遅め 1=少し遅め 2=標準 */
  rateIndex: number;
  /** マイクで答える（音声認識） */
  dictation: boolean;
  /** 文字の大きさの倍率 0.6〜1.4 */
  scale: number;
  /** 問題文の大きさ 0〜4 */
  qSize: number;
  /** 答えの大きさ 0〜4 */
  aSize: number;
  /** 手書きの置き方。overlay=カードの下、left/right=広い画面で横に並べる */
  canvasPosition: "auto" | "overlay" | "left" | "right";
}

export interface SettingsPreset {
  id: string;
  name: string;
  settings: StudySettings;
}

export interface AppData {
  guestId: string;
  userId: string | null;
  user: UserInfo | null;
  progress: Record<string, ProgressEntry>;
  daily: Record<string, DailyLog>;
  queue: AnswerEvent[];
  activeSession: StoredSession | null;
  settings: StudySettings;
  /** 要復習の星。key は `${bookId}|${itemId}|${dir}` */
  stars: Record<string, boolean>;
  presets: SettingsPreset[];
  lastBookId: string | null;
}
