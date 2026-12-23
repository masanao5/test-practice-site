import { describe, expect, it } from "vitest";
import { orientProblem } from "../src/engine/scoring";
import { SetSession } from "../src/engine/session";
import { emptyState, Item } from "../src/engine/types";

/**
 * 設計書 6.1 / 6.3: 出題の向き。
 * 英単語の日→英は日本語の意味を見せて英語を答える。
 * 漢字の書き→読みは熟語を見せて読みを答える。
 * 受け入れテスト D1 の再発防止。
 */

const en: Item[] = [
  { id: "1", prompt: "achieve", answer: "達成する" },
  { id: "2", prompt: "ancient", answer: "古代の" },
  { id: "3", prompt: "keen", answer: "熱心な" },
];

const kanji: Item[] = [
  { id: "1", prompt: "アエン", answer: "亜鉛", reading: "アエン" },
  { id: "2", prompt: "ハクア", answer: "白亜", reading: "ハクア" },
];

describe("出題の向き（6.1 / 6.3）", () => {
  it("英単語の英→日は見出し語を見せて意味を答える", () => {
    const o = orientProblem(en[0], "english", "fwd", en);
    expect(o.prompt).toBe("achieve");
    expect(o.answer).toBe("達成する");
    expect(o.distractors).toEqual(en[0].distractors);
  });

  it("英単語の日→英は意味を見せて見出し語を答える", () => {
    const o = orientProblem(en[0], "english", "rev", en);
    expect(o.prompt).toBe("達成する");
    expect(o.answer).toBe("achieve");
    // 旧来の意味文字列は使わない
    expect(o.distractors).toBeUndefined();
    expect(o.answerPool).toEqual(["achieve", "ancient", "keen"]);
  });

  it("英単語の日→英でも項目IDの候補があれば英語の見出し語に解決する（6.2）", () => {
    const withIds: Item[] = [
      { id: "1", prompt: "achieve", answer: "達成する", distractors: ["eng:2", "eng:3"] },
      { id: "2", prompt: "ancient", answer: "古代の" },
      { id: "3", prompt: "keen", answer: "熱心な" },
    ];
    const o = orientProblem(withIds[0], "english", "rev", withIds);
    expect(o.distractors).toEqual(["ancient", "keen"]);
    const fwd = orientProblem(withIds[0], "english", "fwd", withIds);
    expect(fwd.distractors).toEqual(["古代の", "熱心な"]);
  });

  it("漢字の読み→書きは読みを見せる（書き取り）", () => {
    const o = orientProblem(kanji[0], "kanji", "fwd", kanji);
    expect(o.prompt).toBe("アエン");
    expect(o.answer).toBe("亜鉛");
  });

  it("漢字の書き→読みは熟語を見せて読みを答える", () => {
    const o = orientProblem(kanji[0], "kanji", "rev", kanji);
    expect(o.prompt).toBe("亜鉛");
    expect(o.answer).toBe("アエン");
    expect(o.answerPool).toEqual(["アエン", "ハクア"]);
  });

  it("数学など向きのない教科は変えない", () => {
    const o = orientProblem({ id: "1", prompt: "1/2+1/3", answer: "5/6" }, "math", "rev", []);
    expect(o.prompt).toBe("1/2+1/3");
    expect(o.answer).toBe("5/6");
  });
});

describe("向きを反映した1問（セッション）", () => {
  it("日→英のセッションは意味を問い、見出し語を正解にする", () => {
    const s = new SetSession({
      size: 3,
      candidates: en.map((item) => ({ item, state: emptyState() })),
      nowMs: Date.now(),
      subject: "english",
      dir: "rev",
      rng: () => 0.5,
    });
    const q = s.next()!;
    const src = en.find((i) => i.id === q.item.id)!;
    expect(q.prompt).toBe(src.answer);
    expect(q.answer).toBe(src.prompt);
  });

  it("書き→読みの漢字は入力式で、問いは熟語・正解は読み", () => {
    const s = new SetSession({
      size: 2,
      candidates: kanji.map((item) => ({ item, state: emptyState() })),
      nowMs: Date.now(),
      subject: "kanji",
      dir: "rev",
      rng: () => 0.5,
    });
    const q = s.next()!;
    expect(q.mode).toBe("typed");
    expect(q.prompt).toBe(q.item.answer);
    expect(q.answer).toBe(q.item.reading);
  });
});

describe("中断と続きから（4.2 / V11）", () => {
  it("中断時に表示していた問題を、そのまま次に出す", () => {
    const items: Item[] = Array.from({ length: 10 }, (_, i) => ({ id: String(i + 1), prompt: `q${i + 1}`, answer: `a${i + 1}` }));
    const make = () =>
      new SetSession({
        size: 10,
        candidates: items.map((item) => ({ item, state: emptyState() })),
        nowMs: Date.now(),
        subject: "english",
        dir: "fwd",
      });
    const first = make();
    const shown = [first.next()!, first.next()!, first.next()!];
    const snap = first.snapshot();
    expect(snap.current?.itemId).toBe(shown[2].item.id);

    const second = make();
    second.restore({ ...snap, servedIds: snap.servedIds, initialServed: 2 });
    const resumed = second.next()!;
    expect(resumed.item.id).toBe(shown[2].item.id);
    // 続きから出した分は重複として扱わない（分母は10のまま）
    expect(second.initialCount).toBe(3);
  });

  it("表示中の問題が無ければ、通常どおり次を選ぶ", () => {
    const items: Item[] = Array.from({ length: 5 }, (_, i) => ({ id: String(i + 1), prompt: `q${i + 1}`, answer: `a${i + 1}` }));
    const s = new SetSession({ size: 5, candidates: items.map((item) => ({ item, state: emptyState() })), nowMs: Date.now() });
    s.restore({
      servedIds: [],
      retries: [],
      retryCount: {},
      extended: 0,
      initialServed: 0,
      current: null,
    });
    expect(s.next()).not.toBeNull();
  });
});
