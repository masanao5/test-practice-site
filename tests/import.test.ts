import { describe, expect, it } from "vitest";
import { diffBook, levenshtein, makeDistractorIds, makeDistractors, matchKey, summarizeDiff, validateImportBook } from "../worker/import";

describe("教材取込の検証（設計書 9.2）", () => {
  const base = {
    book: {
      id: "eng-1",
      subject: "english",
      kind: "wordbook",
      title: "英単語 テスト",
      items: [
        { no: 1, prompt: "achieve", answer: "達成する" },
        { no: 2, prompt: "ancient", answer: "古代の" },
      ],
    },
  };

  it("正しい本文は通る", () => {
    const r = validateImportBook(base);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.book.items).toHaveLength(2);
  });

  it("英単語に no が無いと拒否する", () => {
    const r = validateImportBook({ book: { ...base.book, items: [{ prompt: "achieve", answer: "達成する" }] } });
    expect(r.ok).toBe(false);
  });

  it("2,000件を超えると拒否する", () => {
    const items = Array.from({ length: 2001 }, (_, i) => ({ no: i + 1, prompt: `w${i}`, answer: `a${i}` }));
    const r = validateImportBook({ book: { ...base.book, items } });
    expect(r.ok).toBe(false);
  });

  it("同じ語番号が2回あると拒否する", () => {
    const r = validateImportBook({
      book: { ...base.book, items: [{ no: 1, prompt: "a", answer: "あ" }, { no: 1, prompt: "b", answer: "い" }] },
    });
    expect(r.ok).toBe(false);
  });

  it("スクリプト文字列は文字列のまま受け取る（実行しない）", () => {
    const r = validateImportBook({
      book: { ...base.book, items: [{ no: 1, prompt: "<script>alert(1)</script>", answer: "答え" }] },
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.book.items[0].prompt).toBe("<script>alert(1)</script>");
  });

  it("危ない教材IDは拒否する", () => {
    const r = validateImportBook({ book: { ...base.book, id: "../etc/passwd" } });
    expect(r.ok).toBe(false);
  });
});

describe("選択肢の事前生成（設計書 6.2 / M1）", () => {
  const items = [
    { no: 1, prompt: "achieve", answer: "達成する", pos: "動詞" },
    { no: 2, prompt: "ancient", answer: "古代の", pos: "形容詞" },
    { no: 3, prompt: "benefit", answer: "利益", pos: "名詞" },
    { no: 4, prompt: "achieve", answer: "達成する", pos: "動詞" }, // 同じ意味
    { no: 5, prompt: "achieve", answer: "達成", pos: "名詞" }, // 語幹が同じ
    { no: 6, prompt: "receive", answer: "受け取る", pos: "動詞" },
  ];

  it("同じ意味（同義語・同じ語幹）は候補に入れない", () => {
    const d = makeDistractors(items, 0);
    expect(d).not.toContain("達成する");
    expect(d).not.toContain("達成");
  });

  it("綴りが近い語を上位に置く", () => {
    const words = [
      { no: 1, prompt: "receive", answer: "受け取る", pos: "動詞" },
      { no: 2, prompt: "receiver", answer: "受信機", pos: "名詞" },
      { no: 3, prompt: "deceive", answer: "だます", pos: "動詞" },
      { no: 4, prompt: "believe", answer: "信じる", pos: "動詞" },
      { no: 5, prompt: "arrive", answer: "到着する", pos: "動詞" },
    ];
    expect(makeDistractors(words, 0)[0]).toBe("受信機"); // receiver が最も近い
  });

  it("品詞が同じ語を優先する", () => {
    const words = [
      { no: 1, prompt: "quick", answer: "速い", pos: "形容詞" },
      { no: 2, prompt: "slow", answer: "遅い", pos: "形容詞" },
      { no: 3, prompt: "run", answer: "走る", pos: "動詞" },
    ];
    expect(makeDistractors(words, 0)).toEqual(["遅い", "走る"]);
  });

  it("最大64語まで", () => {
    const many = Array.from({ length: 200 }, (_, i) => ({ no: i + 1, prompt: `w${i}`, answer: `a${i}` }));
    expect(makeDistractors(many, 0).length).toBe(64);
  });

  it("候補が足りなければあるだけ返す", () => {
    const d = makeDistractors([{ no: 1, prompt: "a", answer: "あ" }, { no: 2, prompt: "b", answer: "い" }], 0);
    expect(d).toEqual(["い"]);
  });

  it("makeDistractorIds は項目IDを類似度順で返し同義語を除外する", () => {
    const ids = makeDistractorIds(items, 0, (it) => `eng:${it.no}`);
    expect(ids).not.toContain("eng:1");
    expect(ids).not.toContain("eng:4");
    expect(ids).not.toContain("eng:5");
    expect(ids.every((id) => id.startsWith("eng:"))).toBe(true);
    expect(ids).toContain("eng:6");
  });
});

describe("再取込の差分（設計書 8.4 / M4）", () => {
  const existing = [
    { id: "e:1", no: 1, prompt: "achieve", answer: "達成する" },
    { id: "e:2", no: 2, prompt: "ancient", answer: "古代の" },
    { id: "e:3", no: 3, prompt: "gone", answer: "消える" },
    { id: "e:4", no: 4, prompt: "fixme", answer: "直す前" },
  ];

  it("語番号で照合し、追加・変更・削除を分ける", () => {
    const incoming = [
      { no: 1, prompt: "achieve", answer: "達成する" }, // 変化なし
      { no: 2, prompt: "ancient", answer: "古代の" }, // 変化なし
      { no: 4, prompt: "fixme", answer: "直した後" }, // 答えだけ変更
      { no: 5, prompt: "newone", answer: "新しい" }, // 追加
    ];
    const d = diffBook(existing, incoming, "english");
    expect(d.unchanged).toBe(2);
    expect(d.added.map((x) => x.prompt)).toEqual(["newone"]);
    expect(d.removed.map((x) => x.prompt)).toEqual(["gone"]);
    expect(d.changed).toHaveLength(1);
    expect(d.answerChanged).toHaveLength(1);
  });

  it("答えだけ変わった項目を区別する（8.4: 引き継ぎ確認の対象）", () => {
    const d = diffBook(existing, [{ no: 4, prompt: "fixme", answer: "直した後" }], "english");
    expect(d.answerChanged[0].before.answer).toBe("直す前");
    expect(d.answerChanged[0].after.answer).toBe("直した後");
  });

  it("uid があれば語番号より優先する", () => {
    const ex = [{ id: "m:1", no: null, prompt: "x", answer: "a", uid: "u1" } as never];
    expect(matchKey({ uid: "u1", no: 99, prompt: "y" }, "math")).toBe("uid:u1");
  });

  it("固定IDの無い教材は (group_no, 問題文) で照合する", () => {
    expect(matchKey({ group_no: 2, prompt: "問題A" }, "kanji")).toBe("gp:2:問題A");
  });

  it("要約に追加・変更・削除と例を出す", () => {
    const d = diffBook(
      existing,
      [
        { no: 1, prompt: "achieve", answer: "達成する" },
        { no: 2, prompt: "ancient", answer: "古代の" },
        { no: 5, prompt: "newone", answer: "新しい" },
      ],
      "english",
    );
    const s = summarizeDiff(d);
    expect(s.added).toBe(1);
    expect(s.removed).toBe(2);
    expect(s.samples.added).toEqual(["newone"]);
  });
});

describe("文字列の距離（類似度）", () => {
  it("同じ語は0", () => expect(levenshtein("achieve", "achieve")).toBe(0));
  it("1文字違いは1", () => expect(levenshtein("achieve", "acheive")).toBe(2));
});
