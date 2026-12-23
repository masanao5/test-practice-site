/**
 * ランキングの定期集計・キャッシュ読み出し（設計書 4.5 / 12.1）。
 * 1時間ごとの Cron で `ranking_cache` を更新し、表示時はキャッシュを読むだけにする。
 */

export type RankingPeriod = "week" | "month";

export interface RankingResponse {
  period: RankingPeriod;
  classRanking: Array<{ klass: string; avg: number; people: number }>;
  personal: Array<{ nickname: string; count: number }>;
  me: { rank: number | null; count: number };
  updatedAt: string | null;
}

const daysOf = (period: RankingPeriod) => (period === "month" ? 30 : 7);

/** 指定期間（または両期間）のランキングを集計して ranking_cache に保存する */
export async function rebuildRankingCache(
  db: D1Database,
  periods: RankingPeriod[] = ["week", "month"],
  nowIso = new Date().toISOString(),
): Promise<void> {
  const nowMs = Date.parse(nowIso);
  for (const period of periods) {
    const days = daysOf(period);
    const since = `date('now','-${days} day')`;

    const classes = await db.prepare(
      `SELECT u.klass AS klass,
              COUNT(*) AS people,
              SUM(p.total) AS total
         FROM (
           SELECT user_id, SUM(cnt_ranked) AS total,
                  SUM(cnt_self + cnt_choice + cnt_typed) AS answered
             FROM daily_log WHERE date >= ${since} GROUP BY user_id
         ) p
         JOIN users u ON u.id = p.user_id
        WHERE u.status='active' AND u.role='student' AND u.klass IS NOT NULL
          AND p.answered > 0
        GROUP BY u.klass`,
    ).all<{ klass: string; people: number; total: number }>();

    const personal = await db.prepare(
      `SELECT u.id AS uid, SUM(d.cnt_ranked) AS total
         FROM daily_log d JOIN users u ON u.id = d.user_id
        WHERE u.rank_opt_in=1 AND u.status='active' AND d.date >= ${since}
        GROUP BY u.id`,
    ).all<{ uid: string; total: number }>();

    const stmts: D1PreparedStatement[] = [
      db.prepare("DELETE FROM ranking_cache WHERE period = ?").bind(period),
    ];

    for (const c of classes.results) {
      const people = Number(c.people);
      if (people <= 0) continue;
      const avg = Number(c.total) / people;
      stmts.push(
        db.prepare(
          "INSERT INTO ranking_cache (period, scope, scope_id, value, updated_at) VALUES (?,?,?,?,?)",
        ).bind(period, "class", c.klass, avg, nowIso),
      );
      stmts.push(
        db.prepare(
          "INSERT INTO ranking_cache (period, scope, scope_id, value, updated_at) VALUES (?,?,?,?,?)",
        ).bind(period, "class_people", c.klass, people, nowIso),
      );
    }

    for (const p of personal.results) {
      stmts.push(
        db.prepare(
          "INSERT INTO ranking_cache (period, scope, scope_id, value, updated_at) VALUES (?,?,?,?,?)",
        ).bind(period, "personal", p.uid, Number(p.total), nowIso),
      );
    }

    stmts.push(
      db.prepare(
        "INSERT INTO ranking_cache (period, scope, scope_id, value, updated_at) VALUES (?,?,?,?,?)",
      ).bind(period, "meta", "updated_at", Number.isFinite(nowMs) ? nowMs : Date.now(), nowIso),
    );

    await db.batch(stmts);
  }
}

/** ranking_cache からランキングを読む。未集計の初回だけ集計を実行する */
export async function readRankingFromCache(
  db: D1Database,
  period: RankingPeriod,
  userId: string,
): Promise<RankingResponse> {
  let meta = await db.prepare(
    "SELECT updated_at FROM ranking_cache WHERE period=? AND scope='meta' AND scope_id='updated_at'",
  ).bind(period).first<{ updated_at: string }>();

  if (!meta) {
    await rebuildRankingCache(db, [period]);
    meta = await db.prepare(
      "SELECT updated_at FROM ranking_cache WHERE period=? AND scope='meta' AND scope_id='updated_at'",
    ).bind(period).first<{ updated_at: string }>();
  }

  const classRows = await db.prepare(
    `SELECT c.scope_id AS klass, c.value AS avg, COALESCE(p.value, 0) AS people
       FROM ranking_cache c
       LEFT JOIN ranking_cache p
         ON p.period = c.period AND p.scope = 'class_people' AND p.scope_id = c.scope_id
      WHERE c.period = ? AND c.scope = 'class'
      ORDER BY c.value DESC`,
  ).bind(period).all<{ klass: string; avg: number; people: number }>();

  const personalTop = await db.prepare(
    `SELECT COALESCE(u.nickname, '参加者') AS nickname, c.value AS total
       FROM ranking_cache c
       JOIN users u ON u.id = c.scope_id
      WHERE c.period = ? AND c.scope = 'personal' AND u.rank_opt_in = 1 AND u.status = 'active'
      ORDER BY c.value DESC LIMIT 10`,
  ).bind(period).all<{ nickname: string; total: number }>();

  const allPersonal = await db.prepare(
    `SELECT c.scope_id AS uid, c.value AS total
       FROM ranking_cache c
       JOIN users u ON u.id = c.scope_id
      WHERE c.period = ? AND c.scope = 'personal' AND u.rank_opt_in = 1 AND u.status = 'active'
      ORDER BY c.value DESC`,
  ).bind(period).all<{ uid: string; total: number }>();

  const mineCached = allPersonal.results.find((r) => r.uid === userId);
  let myCount = mineCached ? Number(mineCached.total) : 0;
  if (!mineCached) {
    const days = daysOf(period);
    const mine = await db.prepare(
      `SELECT COALESCE(SUM(cnt_ranked),0) AS total FROM daily_log WHERE user_id=? AND date >= date('now','-${days} day')`,
    ).bind(userId).first<{ total: number }>();
    myCount = Number(mine?.total ?? 0);
  }
  const myIdx = allPersonal.results.findIndex((r) => r.uid === userId);

  return {
    period,
    classRanking: classRows.results
      .filter((c) => Number(c.people) > 0)
      .map((c) => ({ klass: c.klass, avg: Number(c.avg), people: Number(c.people) })),
    personal: personalTop.results.map((p) => ({ nickname: p.nickname, count: Number(p.total) })),
    me: { rank: myIdx >= 0 ? myIdx + 1 : null, count: myCount },
    updatedAt: meta?.updated_at ?? null,
  };
}
