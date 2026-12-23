import { defineScheduled } from "void";
import { rebuildRankingCache } from "../worker/ranking";

/**
 * 1時間ごとのランキング集計（設計書 4.5 / 12.1）。
 * daily_log から集計して ranking_cache に保存する。
 */
export const cron = "0 * * * *";

export default defineScheduled(async (_controller, env) => {
  await rebuildRankingCache(env.DB, ["week", "month"]);
});
