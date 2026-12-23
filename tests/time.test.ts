import { describe, expect, it } from "vitest";
import { applyAnswer, timeSuspicious } from "../src/engine/scoring";
import { emptyState } from "../src/engine/types";

/**
 * 設計書 5.7: 解答時間の扱い。
 * 1.2秒未満は無効、上限60秒、送信内の合計が経過時間×1.05を超えたら時間の項目を破棄。
 */

const NOW = Date.parse("2026-12-09T09:00:00Z");

describe("総時間の整合（5.7）", () => {
  it("10問を10秒間隔で解いた送信は整合が取れている", () => {
    // clientAt は解答を終えた時刻。8秒で終え、次を10秒後に終える
    const events = Array.from({ length: 10 }, (_, i) => ({
      clientAt: NOW + i * 10_000,
      ms: 8_000,
      mode: "choice" as const,
    }));
    expect(timeSuspicious(events)).toBe(false);
  });

  it("経過2秒なのに合計80秒なら破棄する", () => {
    const events = Array.from({ length: 10 }, (_, i) => ({
      clientAt: NOW + i * 200,
      ms: 8_000,
      mode: "choice" as const,
    }));
    expect(timeSuspicious(events)).toBe(true);
  });

  it("送信の最後の1問が長くても、経過時間に含める", () => {
    // clientAt は解答を終えた時刻。1問目 8秒で終了、2問目は66秒後に終了（58秒かけた）
    const events = [
      { clientAt: NOW + 8_000, ms: 8_000, mode: "choice" as const },
      { clientAt: NOW + 66_000, ms: 58_000, mode: "choice" as const },
    ];
    expect(timeSuspicious(events)).toBe(false);
  });

  it("1問だけの送信は判定しない（経過時間を測れない）", () => {
    expect(timeSuspicious([{ clientAt: NOW, ms: 60_000, mode: "choice" }])).toBe(false);
  });

  it("書き込み型は時間を使わないので数えない", () => {
    const events = [
      { clientAt: NOW, ms: 60_000, mode: "writing" as const },
      { clientAt: NOW + 100, ms: 60_000, mode: "writing" as const },
    ];
    expect(timeSuspicious(events)).toBe(false);
  });

  it("時計のずれを見込んで2秒の余裕を持たせる", () => {
    const events = [
      { clientAt: NOW + 3_000, ms: 3_000, mode: "choice" as const },
      { clientAt: NOW + 4_000, ms: 3_000, mode: "choice" as const },
    ];
    // 合計6秒、経過は（4秒 - (3-3)秒）= 4秒。4*1.05+2=6.2 秒なので整合の範囲
    expect(timeSuspicious(events)).toBe(false);
  });

  it("60秒を超える解答は60秒に丸めて数える", () => {
    const events = [
      { clientAt: NOW, ms: 600_000, mode: "choice" as const },
      { clientAt: NOW + 61_000, ms: 1_000, mode: "choice" as const },
    ];
    // 丸めないと合計601秒で破棄だが、60+1=61秒、経過は61+1=62秒なので整合
    expect(timeSuspicious(events)).toBe(false);
  });
});

describe("時間の整合が取れない送信の状態更新（5.7）", () => {
  it("正解は記録するが、ms_ema と streak は動かさない", () => {
    const s = applyAnswer(
      { state: emptyState(), mode: "choice", correct: true, ms: 9_000, isRetry: false, ignoreTime: true },
      NOW,
    );
    expect(s.asked).toBe(1);
    expect(s.correct).toBe(1);
    expect(s.msEma).toBeNull();
    expect(s.streak).toBe(0);
    // 設計書 5.5: 初回の出題後は正誤・時間を問わず L0→L1 に進む
    expect(s.level).toBe(1);
  });

  it("誤答は err と level に反映する（時間だけ捨てる）", () => {
    const base = { ...emptyState(), level: 2 as const, asked: 4, correct: 3 };
    const s = applyAnswer(
      { state: base, mode: "typed", correct: false, ms: 9_000, isRetry: false, ignoreTime: true },
      NOW,
    );
    expect(s.err).toBe(1);
    expect(s.level).toBe(1);
    expect(s.lastWrong).toBe(NOW);
    expect(s.msEma).toBeNull();
  });
});
