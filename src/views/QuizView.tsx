import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppData, StudySettings } from "../lib/types";
import { IconMic, IconSettings, IconStar, IconVolume } from "../components/Icons";
import { QuizState } from "../lib/quizTypes";
import { buildChoices } from "../engine/session";
import { normalizeReading, normalizeWord, parseNumberLoose } from "../engine/scoring";
import { dirLabel } from "../lib/quiz";
import { HandCanvas, HandCanvasHandle } from "../components/HandCanvas";

interface Props {
  quiz: QuizState;
  data: AppData;
  settings: StudySettings;
  starred: boolean;
  onToggleStar: () => void;
  onOpenSettings: () => void;
  onSubmit: (correct: boolean, ms: number, partial?: boolean, skipped?: boolean, tooFast?: boolean) => void;
  onNext: () => void;
  onSuspend: () => void;
  onFinish: () => void;
}

const SPEECH_RATES = [0.6, 0.8, 1.0];
const Q_SIZES = [16, 18, 20, 24, 28];
const A_SIZES = [20, 24, 30, 36, 48];

/** 音声認識（Chrome/Edge は webkit 接頭辞）。無い環境では null */
type RecognitionLike = {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start: () => void;
  stop: () => void;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>>; resultIndex: number }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
};

type Phase =
  | { kind: "answering" }
  | { kind: "feedback"; correct: boolean; chosen: string | null; expected: string; tooFast: boolean; mode: "choice" | "typed" | "writing" };

export function QuizView({ quiz, data, settings, starred, onToggleStar, onOpenSettings, onSubmit, onNext, onSuspend, onFinish }: Props) {
  const problem = quiz.current;
  const [phase, setPhase] = useState<Phase>({ kind: "answering" });
  const [typedValue, setTypedValue] = useState("");
  const [selfScore, setSelfScore] = useState<"ok" | "triangle" | "ng" | null>(null);
  // 書き取りは「正解を見る」を挟んでから自己採点する（参照の出題画面の構成）
  const [revealed, setRevealed] = useState(false);
  const [listening, setListening] = useState(false);
  const [micNote, setMicNote] = useState("");
  const startRef = useRef<number>(Date.now());
  const inputRef = useRef<HTMLInputElement | null>(null);
  const recognitionRef = useRef<RecognitionLike | null>(null);
  const answeredCount = quiz.records.length;
  const lang = problem?.item ? (quiz.book.subject === "english" ? "en-US" : "ja-JP") : "ja-JP";

  /** 読み上げ（外部ファイルなし・端末の音声合成） */
  const speak = useCallback(
    (text: string) => {
      if (!text || typeof window === "undefined" || !("speechSynthesis" in window)) return;
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.lang = lang;
        u.rate = SPEECH_RATES[settings.rateIndex] ?? 1;
        window.speechSynthesis.speak(u);
      } catch {
        /* 音が出せない環境では無視 */
      }
    },
    [lang, settings.rateIndex],
  );

  /** マイクで答える（音声認識。対応していない端末では案内だけ） */
  const toggleDictation = () => {
    const w = window as unknown as {
      SpeechRecognition?: new () => RecognitionLike;
      webkitSpeechRecognition?: new () => RecognitionLike;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) {
      setMicNote("この端末は音声入力に対応していません");
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }
    const rec = new Ctor();
    rec.lang = lang;
    rec.continuous = false;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let text = "";
      for (let i = e.resultIndex; i < e.results.length; i++) text += e.results[i][0].transcript;
      setTypedValue(text.trim());
    };
    rec.onerror = () => {
      setListening(false);
      setMicNote("聞き取れませんでした。もう一度どうぞ");
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    try {
      rec.start();
      setListening(true);
      setMicNote("");
    } catch {
      setMicNote("音声入力を開始できません");
    }
  };

  // 答えが出たら自動で読む（設定がオンのときだけ）
  useEffect(() => {
    if (!settings.autoSpeak || !problem) return;
    if (phase.kind === "feedback" || (problem.mode === "writing" && revealed)) {
      speak(problem.answer);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind, revealed, problem?.item.id, settings.autoSpeak]);

  useEffect(() => {
    setPhase({ kind: "answering" });
    setTypedValue("");
    setSelfScore(null);
    setRevealed(false);
    setMicNote("");
    recognitionRef.current?.stop();
    setListening(false);
    startRef.current = Date.now();
    if (problem?.mode === "typed") {
      window.setTimeout(() => inputRef.current?.focus(), 60);
    }
  }, [problem?.item.id, problem?.index]);

  const subject = quiz.book.subject;

  const choices = useMemo(() => {
    if (!problem || problem.mode !== "choice") return [];
    // 数学は問題を作ったときに正解と誤りの選択肢が決まっている（種から再現できる。6.4）
    if (problem.choices) return problem.choices;
    // 向きに合わせた問い・正解・候補を使う（設計書 6.1 の日→英は英語の見出し語から選ぶ）
    return buildChoices(
      { id: problem.item.id, prompt: problem.prompt, answer: problem.answer, distractors: problem.distractors },
      problem.answerPool,
      undefined,
      problem.choiceCount ?? 6,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [problem?.item.id, problem?.mode, problem?.answer, problem?.seed, problem?.index]);

  const answered = phase.kind === "feedback";

  // ── 解答処理 ──
  function judge(raw: string) {
    if (!problem) return;
    const ms = Math.min(60_000, Date.now() - startRef.current);
    const tooFast = ms < 1200;
    let correct = false;
    if (problem.mode === "choice") {
      correct = raw === problem.answer;
    } else if (problem.mode === "typed") {
      if (problem.value !== undefined && Number.isFinite(problem.value)) {
        // 数学（6.4）：分数・小数の同値を許す
        const a = parseNumberLoose(raw);
        correct = a !== null && Math.abs(a - problem.value) <= 1e-6 * Math.max(1, Math.abs(problem.value));
      } else if (subject === "english") correct = normalizeWord(raw) === normalizeWord(problem.answer);
      else if (subject === "kanji" && quiz.dir === "rev") correct = normalizeReading(raw) === normalizeReading(problem.answer);
      else {
        const a = parseNumberLoose(raw);
        const b = parseNumberLoose(problem.answer);
        correct = a !== null && b !== null ? Math.abs(a - b) < 1e-9 : raw.trim() === problem.answer;
      }
    } else {
      // 書き込み型は自己採点。ここでは入力値は使わない
      correct = raw === "ok";
    }
    if (tooFast && problem.mode !== "writing") {
      setPhase({ kind: "feedback", correct, chosen: raw, expected: problem.answer, tooFast: true, mode: problem.mode });
      // 1.2秒未満は端末でも記録しない（設計書 5.7）。日次の discarded だけ数える
      onSubmit(correct, ms, false, false, true);
      return;
    }
    setPhase({ kind: "feedback", correct, chosen: raw, expected: problem.answer, tooFast: false, mode: problem.mode });
    onSubmit(correct, ms);
  }

  function submitChoice(c: string) {
    if (answered) return;
    judge(c);
  }

  function submitTyped() {
    if (answered || typedValue.trim() === "") return;
    judge(typedValue);
  }

  function submitWriting(v: "ok" | "triangle" | "ng") {
    if (answered) return;
    setSelfScore(v);
    const ms = Math.min(60_000, Date.now() - startRef.current);
    const correct = v === "ok";
    // 書き込み型は時間を評価に使わない（設計書 5.8）
    setPhase({ kind: "feedback", correct, chosen: v, expected: problem!.answer, tooFast: false, mode: "writing" });
    onSubmit(correct, ms, v === "triangle");
  }

  /** 4.2「飛ばす」: 正解を見て次へ。誤答として記録するが、再出題はしない（5.4） */
  function skip() {
    if (answered) return;
    const ms = Math.min(60_000, Date.now() - startRef.current);
    setPhase({ kind: "feedback", correct: false, chosen: "skip", expected: problem!.answer, tooFast: false, mode: problem!.mode });
    onSubmit(false, ms, false, true);
  }

  // キーボード操作（1〜6、Enter、Space）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!problem) return;
      const inInput = e.target instanceof HTMLInputElement;
      if (answered) {
        if (e.key === " " && settings.keyboardSpeak) {
          e.preventDefault();
          speak(problem.answer);
          return;
        }
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onNext();
        }
        return;
      }
      if (problem.mode === "writing" && !revealed && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        setRevealed(true);
        return;
      }
      if (problem.mode === "choice" && !inInput) {
        const n = Number(e.key);
        if (n >= 1 && n <= choices.length) {
          e.preventDefault();
          submitChoice(choices[n - 1]);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [choices, answered, revealed, problem?.item.id, settings.keyboardSpeak]);

  if (!problem) {
    return (
      <div className="page page-narrow">
        <div className="empty">
          <p>出題できる問題がありませんでした。</p>
          <button className="btn" onClick={onSuspend}>ホームへ戻る</button>
        </div>
      </div>
    );
  }

  const progress = quiz.session.progress;
  // 連打（1.2秒未満）は記録しない（5.7）ので、進捗の分母からも外す
  const counted = quiz.records.filter((r) => !r.tooFast).length;
  const total = Math.max(progress.total, counted + 1);
  const cells = Array.from({ length: total }, (_, i) => {
    const rec = quiz.records[i];
    if (!rec) return i === counted ? "now" : "";
    if (rec.tooFast) return "dim"; // 記録しないが、押したことは薄く示す
    if (rec.retry) return rec.correct ? "done" : "retry";
    return rec.correct ? "done" : "miss";
  });

  const promptParts = splitPrompt(problem.prompt);
  // 数学は計算用の手書きメモを出せる（6.4）。置き方が「自動」のとき、広い画面では右に並べる
  const isMath = problem.seed !== undefined;
  const showScratch = isMath && settings.showCanvas;
  const wide = typeof window !== "undefined" && window.matchMedia?.("(min-width: 900px)").matches;
  const position = settings.canvasPosition === "auto" ? (isMath && wide ? "right" : "overlay") : settings.canvasPosition;
  const sideClass = (problem.mode === "writing" || showScratch) && position !== "overlay" ? ` side-${position}` : "";
  const isLast = quiz.session.servedCount >= total && quiz.session.pendingRetries === 0;
  const dirText = problem.label ?? dirLabel(subject, quiz.dir);
  const dirShort = dirText === "問題 → 答え" ? "一問一答" : dirText.replace(/\s*→\s*/g, "");

  return (
    <div className={`page quiz-shell ${phase.kind === "feedback" ? "has-feedback" : ""}`}>
      {/* 出題中に出すのは進捗・問題・答える場所の3つだけ（DESIGN.md §6） */}
      <div className="quiz-top">
        <button className="quiz-back" onClick={onSuspend} aria-label="中断してホームへ戻る">
          <span aria-hidden>←</span>
          <span>中断</span>
        </button>
        <div className="quiz-top-main">
          <div className="quiz-meta">
            <span className="quiz-dir">
              {/* 320px では「読み → 書き」が「書／き」で折り返すため、矢印を省いた表記に切り替える */}
              <span className="quiz-dir-full">{dirText}</span>
              <span className="quiz-dir-compact">{dirShort}</span>
              {problem.retry && <span className="chip retry">復習</span>}
            </span>
            <span className="quiz-count num">{Math.min(counted + 1, total)}/{total}</span>
            <button
              className={`quiz-star${starred ? " on" : ""}`}
              aria-pressed={starred}
              aria-label={starred ? "要復習から外す" : "要復習に登録"}
              onClick={onToggleStar}
              title={starred ? "要復習から外す" : "要復習に登録"}
            >
              <IconStar size={16} />
              <span>要復習</span>
            </button>
          </div>
          <div className="progress-bar" aria-label={`${counted + 1}問目 / ${total}問`}>
            {cells.map((c, i) => (
              <span key={i} className={`pcell ${c}`} />
            ))}
          </div>
        </div>
        {/* PC は出題中に左バーを隠すので、設定（読み上げ・表示）への入口をここに残す */}
        <button className="icon-btn quiz-settings" aria-label="設定" title="設定" onClick={onOpenSettings}>
          <IconSettings size={20} />
        </button>
      </div>

      <div className={`quiz-body${sideClass}${isMath && showScratch ? " has-scratch" : ""}`}>
      <div className="prompt-block">
        <h2
          className="prompt"
          aria-live="polite"
          style={{ fontSize: `calc(min(${Q_SIZES[settings.qSize] ?? 20}px, 7.5vw) * ${settings.scale})` }}
        >
          {problem.mode === "writing" ? (
            <>
              {problem.item.sentence && (
                <span className="prompt-sentence">{problem.item.sentence}</span>
              )}
              <span className="blank">{quiz.dir === "rev" ? problem.answer : problem.prompt}</span>
            </>
          ) : (
            promptParts.main
          )}
        </h2>
        {problem.mode === "writing" && (
          <div className={`answer-slot${revealed || phase.kind === "feedback" ? " is-open" : ""}`}>
            {revealed || phase.kind === "feedback" ? (
              <div className="answer-reveal" style={{ fontSize: `calc(min(${A_SIZES[settings.aSize] ?? 30}px, 10vw) * ${settings.scale})` }}>
                {problem.answer}
                {problem.item.reading && problem.item.reading !== problem.answer ? `（${problem.item.reading}）` : ""}
                {settings.speakButton && (
                  <button className="speak-btn" onClick={() => speak(problem.answer)} aria-label="答えを読み上げる">
                    <IconVolume size={18} />
                  </button>
                )}
              </div>
            ) : (
              <div className="answer-placeholder">書けたら「正解を見る」で答え合わせ</div>
            )}
          </div>
        )}
      </div>

      {/* ── 選択式 ── */}
      {problem.mode === "choice" && (
        <div className={`choices ${phase.kind === "feedback" ? "resolved" : ""}`} role="group" aria-label="選択肢">
          {choices.map((c, i) => {
            const chosen = phase.kind === "feedback" ? phase.chosen : null;
            const cls =
              phase.kind === "feedback"
                ? c === problem.answer
                  ? "correct"
                  : c === chosen
                    ? "wrong"
                    : "dim"
                : "";
            return (
              <button key={c + i} className={`choice ${cls}`} onClick={() => submitChoice(c)} disabled={answered}>
                <span className="key">{i + 1}</span>
                <span>{c}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* ── 入力式 ── */}
      {problem.mode === "typed" && (
        <div className="typed-row">
          <input
            ref={inputRef}
            className="typed-input"
            value={typedValue}
            onChange={(e) => setTypedValue(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && submitTyped()}
            disabled={answered}
            aria-label="答えを入力"
            placeholder={problem.value !== undefined ? "整数・小数・分数（例 3/4）" : "答え"}
            inputMode={problem.value !== undefined ? "text" : undefined}
            autoComplete="off"
            autoCapitalize="off"
            spellCheck={false}
          />
          {settings.dictation && (
            <button
              className={`btn ghost mic-btn${listening ? " on" : ""}`}
              onClick={toggleDictation}
              disabled={answered}
              aria-pressed={listening}
              aria-label={listening ? "聞き取りを止める" : "マイクで答える"}
              title="マイクで答える"
            >
              <IconMic size={20} />
            </button>
          )}
          <button className="btn" onClick={submitTyped} disabled={answered || typedValue.trim() === ""}>
            答える
          </button>
        </div>
      )}
      {micNote && <p className="tiny muted mic-note">{micNote}</p>}

      {/* ── 計算メモ（数学。採点しない） ── */}
      {showScratch && <ScratchPad resetKey={`${problem.item.id}:${problem.index}:${problem.seed}`} />}

      {/* ── 書き込み型（自己採点） ── */}
      {problem.mode === "writing" && (
        <WritingPad
          disabled={answered}
          value={selfScore}
          revealed={revealed}
          showCanvas={settings.showCanvas}
          resetKey={`${problem.item.id}:${problem.index}`}
          onReveal={() => setRevealed(true)}
          onScore={submitWriting}
        />
      )}
      </div>

      {/* ── 判定 ── */}
      {phase.kind === "feedback" && (
        <div className={`verdict ${phase.chosen === "skip" ? "skipped" : phase.correct ? "ok" : "ng"}`} role="status">
          <div className="verdict-top">
            <span className="stamp">{phase.chosen === "skip" ? "—" : phase.correct ? "○" : "×"}</span>
            <b className="verdict-title">
              {phase.chosen === "skip" ? "答えを確認しましょう" : phase.correct ? "正解！" : "おしい"}
            </b>
          </div>
          <div className="verdict-rows">
            {problem.mode !== "writing" && (problem.mode !== "choice" || !phase.correct) && (
              <div className="verdict-row">
                <span className="vlabel">正解</span>
                <span className="ans" style={{ fontSize: `calc(min(${A_SIZES[settings.aSize] ?? 30}px, 10vw) * ${settings.scale})` }}>{problem.answer}</span>
                {settings.speakButton && (
                  <button className="speak-btn" onClick={() => speak(problem.answer)} aria-label="答えを読み上げる">
                    <IconVolume size={18} />
                  </button>
                )}
              </div>
            )}
            {problem.mode !== "writing" && !phase.correct && phase.chosen && phase.chosen !== "skip" && (
              <div className="verdict-row">
                <span className="vlabel">あなたの答え</span>
                <span className="your">{phase.chosen}</span>
              </div>
            )}
            {problem.item.sentence && problem.mode !== "writing" && (
              <div className="verdict-row">
                <span className="vlabel">例文</span>
                <span className="note">{problem.item.sentence}</span>
              </div>
            )}
          </div>
          <p className="note verdict-note">
            {phase.chosen === "skip"
              ? "飛ばしました（誤答として記録。再出題はしません）"
              : phase.correct
                ? "正解として記録しました"
                : phase.chosen === "triangle"
                  ? "あやふや（誤答0.5として記録）"
                  : phase.chosen === "ng"
                    ? "書けなかった（誤答として記録）"
                    : "誤答として記録しました"}
            {phase.tooFast && "　※1.2秒未満だったので、記録に残していません"}
            {problem.retry && "　復習の問題でした"}
          </p>
          <button className="btn primary block" onClick={isLast ? onFinish : onNext}>
            {isLast ? "結果を見る" : "次へ"}
          </button>
        </div>
      )}

      {phase.kind === "answering" && (
        <div className="quiz-foot">
          <button className="btn-link small" onClick={skip}>
            わからない
          </button>
        </div>
      )}
    </div>
  );
}

function splitPrompt(prompt: string): { main: string; sentence: string | null; reading: string | null } {
  // 漢字データは prompt=読み, sentence=例文（〔　〕入り）
  if (prompt.includes("〔　〕") || (!prompt.includes("|") && prompt.length < 24)) {
    return { main: prompt, sentence: null, reading: null };
  }
  if (prompt.includes("｜")) {
    const [reading, sentence] = prompt.split("｜");
    return { main: reading, sentence, reading };
  }
  return { main: prompt, sentence: null, reading: null };
}

function WritingPad({
  disabled,
  value,
  revealed,
  showCanvas,
  resetKey,
  onReveal,
  onScore,
}: {
  disabled: boolean;
  value: "ok" | "triangle" | "ng" | null;
  revealed: boolean;
  showCanvas: boolean;
  resetKey: string;
  onReveal: () => void;
  onScore: (v: "ok" | "triangle" | "ng") => void;
}) {
  const canvas = useRef<HandCanvasHandle | null>(null);
  return (
    <div className="write-pad">
      {showCanvas && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 12, marginTop: 18 }}>
          <HandCanvas
            ref={canvas}
            className={`write-canvas${value || disabled ? " is-scored" : ""}`}
            variant="kanji"
            ariaLabel="手書きキャンバス"
            disabled={disabled}
            resetKey={resetKey}
          />
        </div>
      )}
      {!revealed ? (
        <div className="write-actions">
          {showCanvas && <button className="btn ghost write-clear" disabled={disabled} onClick={() => canvas.current?.clear()}>消す</button>}
          <button className="btn primary write-reveal" disabled={disabled} onClick={onReveal}>正解を見る</button>
        </div>
      ) : disabled ? null : (
        <div className="write-actions is-scoring">
          {showCanvas && <button className="btn ghost write-clear" disabled={disabled} onClick={() => canvas.current?.clear()}>消す</button>}
          <button className={`btn write-score ng ${value === "ng" ? "on" : "ghost"}`} disabled={disabled} onClick={() => onScore("ng")} aria-label="× 書けない">× 書けない</button>
          <button className={`btn write-score mid ${value === "triangle" ? "on" : "ghost"}`} disabled={disabled} onClick={() => onScore("triangle")} aria-label="△ あやふや">△ あやふや</button>
          <button className={`btn write-score ok ${value === "ok" ? "on" : "ghost"}`} disabled={disabled} onClick={() => onScore("ok")} aria-label="○ 書けた">○ 書けた</button>
        </div>
      )}
    </div>
  );
}

/** 計算用のメモ（数学・6.4）。採点には使わない。問題が変わると白紙に戻る */
function ScratchPad({ resetKey }: { resetKey: string }) {
  const canvas = useRef<HandCanvasHandle | null>(null);
  return (
    <div className="write-pad scratch-pad">
      <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: 8, marginTop: 14 }}>
        <div className="scratch-head">
          <span className="label">計算メモ</span>
          <button className="btn-link small" onClick={() => canvas.current?.clear()}>
            消す
          </button>
        </div>
        <HandCanvas ref={canvas} className="scratch-canvas" variant="memo" ariaLabel="計算用の手書きメモ（採点しません）" disabled={false} resetKey={resetKey} />
      </div>
    </div>
  );
}
