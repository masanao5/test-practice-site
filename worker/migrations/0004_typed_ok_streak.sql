-- 習熟段階 L2→L3 判定用: 入力式で連続正解した回数（速度に依存しない。設計書 5.5）
ALTER TABLE item_state ADD COLUMN typed_ok_streak INTEGER NOT NULL DEFAULT 0;
