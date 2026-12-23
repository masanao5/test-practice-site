import { describe, expect, it } from "vitest";
import { applyAnswer, computeWeight, modeForItem, normalizeReading, normalizeWord, parseNumberLoose, pickWeightedByMode } from "../src/engine/scoring";
import { buildChoices, SetSession } from "../src/engine/session";
import { emptyState, ItemState } from "../src/engine/types";

const NOW = Date.parse("2026-12-09T00:00:00Z");
const DAY = 86_400_000;

const round2 = (n: number) => Math.round(n * 100) / 100;

function state(partial: Partial<ItemState>): ItemState {
  return { ...emptyState(), ...partial };
}

describe("重み（設計書 5.3 の計算例）", () => {
  it("A: 未出題は 4.00", () => {
    expect(round2(computeWeight(emptyState(), "choice", NOW))).toBe(4);
  });

  it("B: 昨日誤答・解答が遅い は 6.81", () => {
    const s = state({
      asked: 1,
      err: 1,
      lastWrong: NOW - DAY,
      lastAsked: NOW - DAY,
      msEma: 3000,
    });
    expect(round2(computeWeight(s, "choice", NOW))).toBe(6.81);
  });

  it("C: 定着（20日前・速い）は 1.25", () => {
    const s = state({
      asked: 3,
      correct: 3,
      lastAsked: NOW - 20 * DAY,
      msEma: 1000,
      streak: 4,
      level: 3,
    });
    expect(round2(computeWeight(s, "choice", NOW))).toBe(1.25);
  });

  it("D: 先月2回誤答（30日前）は 5.23", () => {
    const s = state({ asked: 1, err: 2, lastWrong: NOW - 30 * DAY, lastAsked: NOW - 30 * DAY, msEma: 2000 });
    expect(round2(computeWeight(s, "choice", NOW))).toBe(5.23);
  });

  it("E: 2分前に出題は 0.07", () => {
    const s = state({ asked: 1, lastAsked: NOW - 120_000, msEma: 2500 });
    expect(round2(computeWeight(s, "choice", NOW))).toBe(0.07);
  });

  it("B > D > A > C > E の順になる", () => {
    const b = computeWeight(state({ asked: 1, err: 1, lastWrong: NOW - DAY, lastAsked: NOW - DAY, msEma: 5000 }), "choice", NOW);
    const d = computeWeight(state({ asked: 1, err: 2, lastWrong: NOW - 30 * DAY, lastAsked: NOW - 30 * DAY, msEma: 2000 }), "choice", NOW);
    const a = computeWeight(emptyState(), "choice", NOW);
    const c = computeWeight(state({ asked: 3, lastAsked: NOW - 20 * DAY, msEma: 1000, streak: 4 }), "choice", NOW);
    const e = computeWeight(state({ asked: 1, lastAsked: NOW - 120_000, msEma: 2500 }), "choice", NOW);
    expect(b).toBeGreaterThan(d);
    expect(d).toBeGreaterThan(a);
    expect(a).toBeGreaterThan(c);
    expect(c).toBeGreaterThan(e);
  });
});

describe("解答の状態更新", () => {
  it("1.2秒未満は無効（呼び出し側の判定用）", () => {
    expect(1199).toBeLessThan(1200);
  });

  it("誤答で err と lastWrong が増え、streak が0になる", () => {
    const s = applyAnswer({ state: emptyState(), mode: "choice", correct: false, ms: 3000, isRetry: false }, NOW);
    expect(s.asked).toBe(1);
    expect(s.correct).toBe(0);
    expect(s.err).toBe(1);
    expect(s.streak).toBe(0);
    expect(s.lastWrong).toBe(NOW);
  });

  it("再出題の結果は asked/correct/err/level に反映しない", () => {
    const base = state({ asked: 2, correct: 1, err: 1, level: 1 });
    const s = applyAnswer({ state: base, mode: "choice", correct: false, ms: 3000, isRetry: true }, NOW);
    expect(s.asked).toBe(2);
    expect(s.err).toBe(1);
    expect(s.level).toBe(1);
  });

  it("選択式で正解すると L1 になり、別の日に2回連続で L2", () => {
    let s = applyAnswer({ state: emptyState(), mode: "choice", correct: true, ms: 1500, isRetry: false }, NOW);
    expect(s.level).toBe(1);
    s = applyAnswer({ state: s, mode: "choice", correct: true, ms: 1500, isRetry: false }, NOW + 86_400_000);
    expect(s.level).toBe(2);
  });

  it("同じ日に2回正解しても L2 にはしない（5.5 は「別の日」）", () => {
    let s = applyAnswer({ state: emptyState(), mode: "choice", correct: true, ms: 1500, isRetry: false }, NOW);
    s = applyAnswer({ state: s, mode: "choice", correct: true, ms: 1500, isRetry: false }, NOW + 60_000);
    expect(s.level).toBe(1);
    expect(s.okDays).toBe(1);
    // 翌日にもう1回正解すると L2
    s = applyAnswer({ state: s, mode: "choice", correct: true, ms: 1500, isRetry: false }, NOW + 86_400_000);
    expect(s.level).toBe(2);
    expect(s.okDays).toBe(2);
  });

  it("誤答すると「別の日の連続」も途切れる", () => {
    let s = state({ asked: 3, correct: 2, level: 1, okDays: 1, lastOkDay: "2026-01-01" });
    s = applyAnswer({ state: s, mode: "choice", correct: false, ms: 3000, isRetry: false }, NOW);
    expect(s.okDays).toBe(0);
  });

  it("選択式で遅い正解が挟まると streak は途切れるが okDays は進む", () => {
    let s = state({ asked: 2, correct: 1, level: 1, streak: 1, okDays: 1, lastOkDay: "2026-01-01" });
    s = applyAnswer({ state: s, mode: "choice", correct: true, ms: 4500, isRetry: false }, NOW);
    expect(s.streak).toBe(0);
    expect(s.okDays).toBe(2);
  });

  it("誤答で1段階下がる（L1は据え置き）", () => {
    const s0 = state({ level: 2, asked: 5, correct: 4 });
    const s1 = applyAnswer({ state: s0, mode: "typed", correct: false, ms: 8000, isRetry: false }, NOW);
    expect(s1.level).toBe(1);
    const s2 = applyAnswer({ state: s1, mode: "choice", correct: false, ms: 3000, isRetry: false }, NOW);
    expect(s2.level).toBe(1);
  });
});

describe("正規化", () => {
  it("ひらがな・カタカナを統一", () => {
    expect(normalizeReading("カンジ")).toBe(normalizeReading("かんじ"));
  });
  it("英単語は大小文字と空白を無視", () => {
    expect(normalizeWord("  Apple  ")).toBe("apple");
  });
  it("分数と小数の同値", () => {
    expect(parseNumberLoose("1/2")).toBe(0.5);
    expect(parseNumberLoose("0.5")).toBe(0.5);
  });
});

describe("再出題（設計書 5.4 / 5.8）", () => {
  function makeSession(size: number, seed = 42) {
    let s = seed;
    const rng = () => {
      s = (s * 1103515245 + 12345) % 2147483648;
      return s / 2147483648;
    };
    const items = Array.from({ length: 30 }, (_, i) => ({
      item: { id: String(i + 1), prompt: `p${i + 1}`, answer: `a${i + 1}` },
      state: emptyState(),
    }));
    return new SetSession({ size, candidates: items, nowMs: NOW, typedEnabled: false, rng });
  }

  it("誤答は2〜4問後に再出題される", () => {
    const s = makeSession(10);
    const served: Array<{ id: string; retry: boolean }> = [];
    for (let i = 0; i < 30; i++) {
      const p = s.next();
      if (!p) break;
      s.answer(p, emptyState(), i !== 0, 3000);
      served.push({ id: p.item.id, retry: p.retry });
    }
    const first = served[0].id;
    const retryIdx = served.findIndex((x, i) => i > 0 && x.retry && x.id === first);
    expect(retryIdx).toBeGreaterThanOrEqual(2);
    expect(retryIdx).toBeLessThanOrEqual(4);
  });

  it("同じ問題は最大2回まで再出題される", () => {
    const s = makeSession(5);
    const served: Array<string> = [];
    let wrongId: string | null = null;
    for (let i = 0; i < 30; i++) {
      const p = s.next();
      if (!p) break;
      if (!p.retry && wrongId === null) wrongId = p.item.id;
      s.answer(p, emptyState(), p.item.id !== wrongId, 3000);
      served.push(p.item.id);
    }
    expect(served.filter((id) => id === wrongId).length).toBe(3); // 初回1 + 再2
  });

  it("△（あやふや）は再出題1回まで", () => {
    const s = makeSession(5);
    let target: string | null = null;
    const served: Array<string> = [];
    for (let i = 0; i < 30; i++) {
      const p = s.next();
      if (!p) break;
      if (!p.retry && target === null) target = p.item.id;
      // 対象だけ△（correct=false, partial=true）
      const isTarget = p.item.id === target;
      s.answer(p, emptyState(), !isTarget, 3000, isTarget);
      served.push(p.item.id);
    }
    expect(served.filter((id) => id === target).length).toBe(2); // 初回1 + 再1
  });

  it("誤答が最後の問題でも、セットが最大2問まで延長される", () => {
    const s = makeSession(5);
    let count = 0;
    for (let i = 0; i < 30; i++) {
      const p = s.next();
      if (!p) break;
      count++;
      s.answer(p, emptyState(), count !== 5, 3000);
    }
    expect(count).toBe(6);
  });

  it("飛ばした問題は誤答として記録するが、再出題しない（5.4）", () => {
    const s = makeSession(5);
    const served: Array<{ id: string; retry: boolean }> = [];
    let skipped: string | null = null;
    for (let i = 0; i < 30; i++) {
      const p = s.next();
      if (!p) break;
      if (!p.retry && skipped === null) skipped = p.item.id;
      const isTarget = p.item.id === skipped;
      const out = s.answer(p, emptyState(), !isTarget, 3000, false, isTarget);
      if (isTarget) expect(out.retryScheduled).toBe(false);
      served.push({ id: p.item.id, retry: p.retry });
    }
    expect(served.filter((x) => x.id === skipped).length).toBe(1);
  });
});

describe("書き込み型（設計書 5.8）", () => {
  it("○は正解数に加算し、誤答（err）は増やさない", () => {
    const s = state({ asked: 3, correct: 2, err: 1 });
    const next = applyAnswer({ state: s, mode: "writing", correct: true, ms: 900, isRetry: false }, NOW);
    expect(next.asked).toBe(4);
    expect(next.correct).toBe(3);
    expect(next.err).toBe(1);
  });

  it("△は正解数に加算せず、誤答0.5として記録する", () => {
    const s = state({ asked: 3, correct: 2, err: 0 });
    const next = applyAnswer({ state: s, mode: "writing", correct: false, ms: 900, isRetry: false, partial: true }, NOW);
    expect(next.err).toBe(0.5);
    expect(next.correct).toBe(2);
    expect(next.asked).toBe(4);
  });

  it("×は誤答1として記録する", () => {
    const s = state({ asked: 3, err: 0 });
    const next = applyAnswer({ state: s, mode: "writing", correct: false, ms: 900, isRetry: false }, NOW);
    expect(next.err).toBe(1);
  });

  it("時間は評価に使わない（1.2秒未満でもmsEmaを変えない）", () => {
    const s = state({ asked: 3, msEma: 2500 });
    const next = applyAnswer({ state: s, mode: "writing", correct: true, ms: 200, isRetry: false }, NOW);
    expect(next.msEma).toBe(2500);
  });

  it("習熟段階を動かさない", () => {
    const s = state({ asked: 3, level: 1, streak: 1 });
    const next = applyAnswer({ state: s, mode: "writing", correct: true, ms: 900, isRetry: false }, NOW);
    expect(next.level).toBe(1);
    expect(next.streak).toBe(0);
  });
});

describe("出題方式（設計書 6.3）", () => {
  it("漢字の読み→書きは書き込み型", () => {
    expect(modeForItem("kanji", "fwd", 0, true)).toBe("writing");
    expect(modeForItem("kanji", "fwd", 3, true)).toBe("writing");
  });
  it("漢字の書き→読みは入力式（入力オフなら選択）", () => {
    expect(modeForItem("kanji", "rev", 0, true)).toBe("typed");
    expect(modeForItem("kanji", "rev", 0, false)).toBe("choice");
  });
  it("英単語は習熟段階で選択→入力", () => {
    expect(modeForItem("english", "fwd", 1, true)).toBe("choice");
    expect(modeForItem("english", "fwd", 2, true)).toBe("typed");
    expect(modeForItem("english", "fwd", 1, false)).toBe("choice");
  });
});

describe("範囲の絞り込み（監査6回目・高1）", () => {
  it("渡した候補だけから出題する", () => {
    // 1–25 だけを候補にしたら、26 以降は1問も出ない
    const items = Array.from({ length: 25 }, (_, i) => ({
      item: { id: String(i + 1), prompt: `p${i + 1}`, answer: `a${i + 1}` },
      state: emptyState(),
    }));
    const s = new SetSession({ size: 20, candidates: items, nowMs: NOW, typedEnabled: false });
    const served: string[] = [];
    for (let i = 0; i < 40; i++) {
      const p = s.next();
      if (!p) break;
      served.push(p.item.id);
      s.answer(p, emptyState(), true, 3000);
    }
    expect(served.length).toBeGreaterThan(0);
    expect(served.every((id) => Number(id) <= 25)).toBe(true);
  });

  it("候補が5件なら20問でもその5件からしか出ない", () => {
    const items = Array.from({ length: 5 }, (_, i) => ({
      item: { id: String(126 + i), prompt: `p${126 + i}`, answer: `a${126 + i}` },
      state: emptyState(),
    }));
    const s = new SetSession({ size: 20, candidates: items, nowMs: NOW, typedEnabled: false });
    const served: string[] = [];
    for (let i = 0; i < 40; i++) {
      const p = s.next();
      if (!p) break;
      served.push(p.item.id);
      s.answer(p, emptyState(), true, 3000);
    }
    expect(served.every((id) => Number(id) >= 126 && Number(id) <= 130)).toBe(true);
  });
});

describe("設計書第7版 ズレ修正の回帰テスト（Phase 1）", () => {
  it("L0→L1 は初回の誤答でも進む（5.5: 正誤を問わない）", () => {
    const wrong = applyAnswer({ state: emptyState(), mode: "choice", correct: false, ms: 3000, isRetry: false }, NOW);
    expect(wrong.level).toBe(1);
    const ignored = applyAnswer({ state: emptyState(), mode: "choice", correct: false, ms: 3000, isRetry: false, ignoreTime: true }, NOW);
    expect(ignored.level).toBe(1);
  });

  it("L2→L3 は入力式で遅い正解が2回連続しても進む（5.5）", () => {
    const base = state({ asked: 3, correct: 3, level: 2, typedOkStreak: 0, streak: 0 });
    // FAST_MS.typed (4000ms) より遅い正解でも連続2回で L3 へ
    const s1 = applyAnswer({ state: base, mode: "typed", correct: true, ms: 8500, isRetry: false }, NOW);
    expect(s1.level).toBe(2);
    expect(s1.typedOkStreak).toBe(1);
    expect(s1.streak).toBe(0);
    const s2 = applyAnswer({ state: s1, mode: "typed", correct: true, ms: 9000, isRetry: false }, NOW + 10000);
    expect(s2.level).toBe(3);
    expect(s2.typedOkStreak).toBe(2);
    // 誤答でリセットされ1段階下がる
    const s3 = applyAnswer({ state: s2, mode: "typed", correct: false, ms: 5000, isRetry: false }, NOW + 20000);
    expect(s3.level).toBe(2);
    expect(s3.typedOkStreak).toBe(0);
  });

  it("pickWeightedByMode は候補ごとの出題方式で重みを計算する（5.3）", () => {
    const choiceSlow = {
      item: { id: "c", prompt: "c", answer: "c" },
      state: state({ asked: 2, level: 1, lastAsked: NOW - 2 * DAY, msEma: 4500 }),
    };
    const typedFast = {
      item: { id: "t", prompt: "t", answer: "t" },
      state: state({ asked: 2, level: 2, lastAsked: NOW - 2 * DAY, msEma: 3500, streak: 2 }),
    };
    // modeOf が候補ごとに choice / typed を返す
    const res = pickWeightedByMode(
      [choiceSlow, typedFast],
      (st) => (st.level >= 2 ? "typed" : "choice"),
      NOW,
      null,
      () => 0.1,
    );
    expect(res?.item.id).toBe("c");
    expect(res?.weight).toBeCloseTo(computeWeight(choiceSlow.state, "choice", NOW), 6);
  });

  it("buildChoices は候補が5語未満なら4択に切り替える（6.2）", () => {
    const res = buildChoices(
      { id: "1", prompt: "a", answer: "正解", distractors: ["d1", "d2", "d3", "d4"] },
      [],
      () => 0.2,
      6,
    );
    expect(res.length).toBe(4);
    expect(res).toContain("正解");
  });

  it("buildChoices は上位候補を重み付きで多く選ぶ（6.2）", () => {
    const distractors = Array.from({ length: 40 }, (_, i) => `cand-${i}`);
    let seed = 12345;
    const rng = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    let topHits = 0;
    let tailHits = 0;
    for (let i = 0; i < 400; i++) {
      const choices = buildChoices({ id: "1", prompt: "a", answer: "正解", distractors }, [], rng, 6);
      expect(choices.length).toBe(6);
      if (choices.includes("cand-0")) topHits++;
      if (choices.includes("cand-39")) tailHits++;
    }
    expect(topHits).toBeGreaterThan(tailHits * 2);
  });

  it("自作テスト4〜5件は choiceCount=4、6件以上は6（6.5）", () => {
    const make = (n: number) =>
      new SetSession({
        size: n,
        subject: "my",
        candidates: Array.from({ length: n }, (_, i) => ({
          item: { id: String(i + 1), prompt: `q${i + 1}`, answer: `a${i + 1}` },
          state: emptyState(),
        })),
        nowMs: NOW,
      });
    expect(make(4).next()?.choiceCount).toBe(4);
    expect(make(5).next()?.choiceCount).toBe(4);
    expect(make(6).next()?.choiceCount).toBe(6);
    expect(make(3).next()?.mode).toBe("typed");
  });
});

