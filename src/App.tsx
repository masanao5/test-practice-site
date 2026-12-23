import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AccountInfo, AppData, AnswerEvent, Book, DailyLog, Direction, Notice, ProgressEntry, SettingsPreset, StudySettings, UserInfo } from "./lib/types";
import {
  DEFAULT_PRESETS,
  adoptUser,
  bumpDaily,
  enqueue,
  getProgress,
  loadData,
  mergeServerDaily,
  saveData,
  saveSession,
  setProgress,
  clearLocalData,
} from "./lib/store";
import { api, ApiError, hasSession } from "./lib/api";
import { loadBooks } from "./lib/books";
import { useChime, useInterval, useOnline } from "./lib/hooks";
import { applyTheme, loadTheme, saveTheme, watchTheme, type ThemeMode } from "./lib/theme";
import { SetSession } from "./engine/session";
import { parseItems, toEngineState } from "./lib/quiz";
import { QuizState } from "./lib/quizTypes";
import { Dialog, DialogContent, DialogTitle } from "./components/ui/dialog";
import { HomeView } from "./views/HomeView";
import { SetupView } from "./views/SetupView";
import { QuizView } from "./views/QuizView";
import { ResultView } from "./views/ResultView";
import { ProgressView } from "./views/ProgressView";
import { DevicesView } from "./views/DevicesView";
import { LoginView } from "./views/LoginView";
import { TeacherView } from "./views/TeacherView";
import { ConsentView } from "./views/ConsentView";
import { MyTestsView } from "./views/MyTestsView";
import { loadMyTests, MyTest, saveMyTests, toBook } from "./lib/myTests";
import { RankingView } from "./views/RankingView";
import { IconChart, IconDevices, IconHome, IconSettings, IconStar, IconTrophy, IconUser, IconX } from "./components/Icons";
import { parsePath, routePath, routeTitle, type Route } from "./lib/routes";
export type { Route, RouteName } from "./lib/routes";

export function App() {
  // 直リンク（/progress など）で開いたときは URL から画面を決める
  const [route, setRoute] = useState<Route>(() =>
    typeof window === "undefined" ? { name: "home" } : parsePath(window.location.pathname, window.location.search),
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<"study" | "display" | "preset" | "data">("study");
  const [listOpen, setListOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editText, setEditText] = useState("");
  const [listFilter, setListFilter] = useState<"all" | "star" | "miss" | "miss2" | "master">("all");
  const [presetName, setPresetName] = useState("");
  const importRef = useRef<HTMLInputElement | null>(null);
  const [serverBooks, setBooks] = useState<Book[]>([]);
  // 自作テスト（この端末のみ。6.5）。ログイン中の利用者のものだけを教材に加える
  const [myTests, setMyTests] = useState<MyTest[]>(() => loadMyTests());
  const [data, setData] = useState<AppData>(() => loadData());
  const [user, setUser] = useState<UserInfo | null>(null);
  const myOwner = user?.id ?? "guest";
  const books = useMemo<Book[]>(() => [...serverBooks, ...myTests.filter((t) => t.owner === myOwner).map(toBook)], [serverBooks, myTests, myOwner]);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [account, setAccount] = useState<AccountInfo | null>(null);
  // オフライン表示は「端末の回線」と「通信そのものが届かなかったか」の2つで決める。
  // 以前は 401/429/500 のような「応答が返ってきた失敗」でもオフラインにしていたため、
  // オンラインなのに「オフラインです（未送信 5件）」が出ていた（2026-12-12 再現）。
  const navOnline = useOnline();
  const [netDown, setNetDown] = useState(false);
  const online = navOnline && !netDown;
  const [toast, setToast] = useState<{ text: string; err?: boolean } | null>(null);
  const [booting, setBooting] = useState(true);
  const [quiz, setQuiz] = useState<QuizState | null>(null);
  // 5問ごとの送信の合図（setState で flush の effect を回す）
  const [flushSignal, setFlushSignal] = useState(0);
  const answeredSinceFlush = useRef(0);
  const [result, setResult] = useState<{ records: QuizState["records"]; bookTitle: string; size: number; bookId: string; itemIds?: string[] } | null>(null);
  // 画面テーマ。自動（端末の設定）／ダーク／ライトの3択。既定は自動。端末に保存し、切替は即反映
  const [theme, setTheme] = useState<ThemeMode>(() => loadTheme());
  useEffect(() => {
    applyTheme(theme);
    saveTheme(theme);
    // 自動のときだけ、端末側のダーク設定が変わったら追従する
    return watchTheme(theme, () => {
      applyTheme(theme);
    });
  }, [theme]);
  const chime = useChime(data.settings.sound);

  const showToast = useCallback((text: string, err = false) => {
    setToast({ text, err });
    window.setTimeout(() => setToast(null), 3200);
  }, []);

  const starKey = (bookId: string, itemId: string, dir: Direction) => `${bookId}|${itemId}|${dir}`;
  const toggleStar = useCallback((bookId: string, itemId: string, dir: Direction) => {
    mutate((d) => {
      const k = starKey(bookId, itemId, dir);
      if (d.stars[k]) delete d.stars[k];
      else d.stars[k] = true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const mutate = useCallback((fn: (d: AppData) => void, immediate = false) => {    setData((prev) => {
      const next: AppData = {
        ...prev,
        progress: { ...prev.progress },
        daily: { ...prev.daily },
        queue: [...prev.queue],
        settings: { ...prev.settings },
        stars: { ...prev.stars },
        presets: prev.presets,
      };
      fn(next);
      saveData(next, immediate);
      return next;
    });
  }, []);

  // 画面と URL を同時に切り替える。戻る/進むは popstate、普通の移動は pushState。
  // replace=true は「戻るで元の画面に戻したくない」とき（結果表示・中断など）
  const go = useCallback((r: Route, replace = false) => {
    setRoute(r);
    if (typeof window === "undefined") return;
    const url = routePath(r);
    const current = window.location.pathname + window.location.search;
    if (current !== url) window.history[replace ? "replaceState" : "pushState"]({ appRoute: r.name }, "", url);
  }, []);

  const boot = useCallback(async () => {
    try {
      const res = await api.bootstrap();
      setUser(res.user);
      setNotices(res.notices ?? []);
      setAccount(res.account ?? null);
      setNetDown(false);
      // 取り込んだ教材（D1にだけある本）は、端末の静的データに無いので取りに行く（M1/M2）。
      // ただし教材APIはログイン必須。未ログインで叩くと 401 が冊数ぶん並ぶだけなので、
      // ログイン済みのときだけ取りに行く（監査で「匿名でも毎ロード10本の401」を指摘）。
      const known = await loadBooks();
      const extras = res.user ? (res.books ?? []).filter((b) => !known.some((k) => k.id === b.id)) : [];
      if (extras.length > 0) {
        const fetched = await Promise.all(
          extras.map((b) => api.book(b.id).then((r) => r.book).catch(() => null)),
        );
        const merge = fetched.filter((b): b is Book => b !== null);
        if (merge.length > 0) setBooks((prev) => [...merge, ...prev.filter((p) => !merge.some((m) => m.id === p.id))]);
      }
      // 設計書 8.5: 前回と違う利用者なら、前の人の端末内データは送らずに捨てる
      if (res.user) {
        mutate((d) => {
          if (adoptUser(d, res.user!.id)) {
            showToast("前に使った人の端末内データを消しました。", false);
          }
        }, true);
      }
      if (res.progress && res.progress.length > 0) {
        mutate((d) => {
          for (const p of res.progress!) {
            const [asked, correct, err, lastAsked, lastWrong, lastOkDay, okDays, msEma, streak, level, errSeed, typedOkStreak] = p.v;
            const state: ProgressEntry = {
              asked: Number(asked),
              correct: Number(correct),
              err: Number(err),
              lastAsked: lastAsked === null ? null : Number(lastAsked),
              lastWrong: lastWrong === null ? null : Number(lastWrong),
              lastOkDay: lastOkDay === null ? null : String(lastOkDay),
              okDays: Number(okDays),
              msEma: msEma === null ? null : Number(msEma),
              streak: Number(streak),
              typedOkStreak: typedOkStreak == null ? 0 : Number(typedOkStreak),
              level: Math.min(3, Math.max(0, Number(level))) as ProgressEntry["level"],
              errSeed: errSeed === null ? null : Number(errSeed),
            };
            const cur = d.progress[p.k];
            // 複数端末の加算に負けないよう、回数の多い側を採用
            if (!cur || state.asked > cur.asked) d.progress[p.k] = state;
          }
        });
      }
      if (res.daily && res.daily.length > 0) {
        mutate((d) => mergeServerDaily(d, res.daily!), true);
      }
    } catch (e) {
      if (!(e instanceof ApiError)) setNetDown(true);
    }
  }, [mutate]);

  // 起動
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const loaded = await loadBooks();
        if (!cancelled) setBooks(loaded);
      } catch (e) {
        showToast((e as Error).message, true);
      }
      if (cancelled) return;
      const stale = data.activeSession && Date.now() - data.activeSession.savedAt > 86_400_000;
      if (stale) mutate((d) => (d.activeSession = null), true);
      setBooting(false);
      void boot();
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 送信キュー
  const flushing = useRef(false);
  const flush = useCallback(async () => {
    if (flushing.current) return;
    const events = data.queue;
    if (events.length === 0 || !hasSession()) return;
    flushing.current = true;
    try {
      await api.sync(events);
      const ids = new Set(events.map((e) => e.eventId));
      mutate((d) => {
        d.queue = d.queue.filter((e) => !ids.has(e.eventId));
      }, true);
      setNetDown(false);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) setUser(null);
      // fetch 自体が失敗した（回線断・タイムアウト）ときだけオフライン扱い。
      // 429 や 500 は「サーバーには届いて断られた」ので、オンラインのまま次の送信を待つ
      if (!(e instanceof ApiError)) setNetDown(true);
    } finally {
      flushing.current = false;
    }
  }, [data.queue, mutate]);
  // 回線が戻ったときにすぐ送るための参照。effect の依存から flush を外す
  const flushRef = useRef(flush);
  flushRef.current = flush;

  // 8.3: 画面を閉じるとき（タブを隠すとき）は keepalive で送る。
  // 端末側のキューは消さず、応答が返らない前提でそのまま残す。
  const flushKeepalive = useCallback(() => {
    if (data.queue.length === 0 || !hasSession()) return;
    void api.sync(data.queue, { keepalive: true }).catch(() => undefined);
  }, [data.queue]);

  useInterval(() => void flush(), 20_000);

  // 5問ごとの送信の合図
  useEffect(() => {
    if (flushSignal === 0) return;
    void flush();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flushSignal]);

  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden") flushKeepalive();
    };
    window.addEventListener("pagehide", flushKeepalive);
    document.addEventListener("visibilitychange", onHide);
    return () => {
      window.removeEventListener("pagehide", flushKeepalive);
      document.removeEventListener("visibilitychange", onHide);
    };
  }, [flushKeepalive]);

  // 回線が戻ったら溜まっている解答をすぐ送る。端末側の online 判定は useOnline が持つ
  useEffect(() => {
    if (!navOnline) return;
    setNetDown(false);
    void flushRef.current();
  }, [navOnline]);

  // ── セット開始 ──
  const startSet = useCallback(
    (bookId: string, size: number, dir: Direction, typedEnabled: boolean, itemIds?: string[]) => {
      const book = books.find((b) => b.id === bookId);
      if (!book) return;
      const now = Date.now();
      // 範囲・苦手で絞られていれば、その項目だけを候補にする（監査6回目・高1）
      const allowed = itemIds && itemIds.length > 0 ? new Set(itemIds) : null;
      const pool = allowed ? book.items.filter((it) => allowed.has(String(it.no))) : book.items;
      if (pool.length === 0) return;
      const candidates = pool.map((it) => ({
        item: {
          id: String(it.no),
          prompt: it.prompt,
          answer: it.answer,
          distractors: it.distractors,
          sentence: it.sentence,
          // reading を省いた教材は、読み（prompt）をそのまま使う
          reading: it.reading ?? it.prompt,
          gen: it.gen,
        },
        state: toEngineState(getProgress(data, book.id, String(it.no), dir), String(it.no)),
      }));
      const session = new SetSession({ size, candidates, nowMs: now, typedEnabled, subject: book.subject, dir, hand: book.hand });
      mutate((d) => {
        d.lastBookId = book.id;
        d.settings.dir = dir;
        d.settings.typedEnabled = typedEnabled;
      });
      setQuiz({
        book,
        size,
        dir,
        typedEnabled,
        itemIds: allowed ? [...allowed] : undefined,
        session,
        current: session.next(),
        startedAt: now,
        records: [],
        servedIds: [],
      });
      setResult(null);
      go({ name: "quiz" });
    },
    [books, data, mutate, go],
  );

  const resume = useCallback(() => {
    const s = data.activeSession;
    if (!s) return;
    const book = books.find((b) => b.id === s.bookId);
    if (!book) return;
    const allowedResume = s.itemIds && s.itemIds.length > 0 ? new Set(s.itemIds) : null;
    const poolResume = allowedResume ? book.items.filter((it) => allowedResume.has(String(it.no))) : book.items;
    const candidates = poolResume.map((it) => ({
      item: { id: String(it.no), prompt: it.prompt, answer: it.answer, distractors: it.distractors, sentence: it.sentence, reading: it.reading ?? it.prompt, gen: it.gen },
      state: toEngineState(getProgress(data, book.id, String(it.no), s.dir), String(it.no)),
    }));
    const session = new SetSession({ size: s.size, candidates, nowMs: Date.now(), typedEnabled: s.typedEnabled, subject: book.subject, dir: s.dir, hand: book.hand });
    session.restore({
      servedIds: s.servedIds,
      retries: s.retries,
      retryCount: s.retryCount,
      extended: s.extended,
      initialServed: s.records.filter((r) => !r.retry && !r.tooFast).length,
      current: s.current,
    });
    const current = session.next();
    if (!current) {
      mutate((d) => (d.activeSession = null), true);
      showToast("前回のセットは完了していました");
      return;
    }
    setQuiz({
      book,
      size: s.size,
      dir: s.dir,
      typedEnabled: s.typedEnabled,
      itemIds: s.itemIds,
      session,
      current,
      startedAt: Date.now(),
      records: s.records.map((r) => ({ ...r, no: Number(r.itemId) })),
      servedIds: s.servedIds,
    });
    go({ name: "quiz" });
  }, [data, books, mutate, showToast, go]);

  // ── 解答 ──
  const submitAnswer = useCallback(
    (correct: boolean, ms: number, partial = false, skipped = false, tooFast = false) => {
      if (!quiz || !quiz.current) return;
      const problem = quiz.current;
      const state = toEngineState(getProgress(data, quiz.book.id, problem.item.id, quiz.dir), problem.item.id);
      // 設計書 5.7: 1.2秒未満は端末でも無効。学習状態・再出題・成績に入れず、
      // 日次の discarded だけ数える（サーバも同じ判定をする）
      if (tooFast && problem.mode !== "writing") {
        const ev: AnswerEvent = {
          eventId: crypto.randomUUID(),
          bookId: quiz.book.id,
          itemId: problem.item.id,
          dir: quiz.dir,
          mode: problem.mode,
          correct,
          ms,
          retry: problem.retry,
          clientAt: Date.now(),
          ...(problem.seed !== undefined ? { seed: problem.seed } : {}),
        };
        mutate((d) => {
          bumpDaily(d, ev);
          if (quiz.book.subject !== "my") enqueue(d, ev);
        });
        const rec = {
          itemId: problem.item.id,
          no: Number(problem.item.id),
          prompt: problem.prompt,
          answer: problem.answer,
          reading: problem.item.reading,
          mode: problem.mode,
          retry: problem.retry,
          correct,
          ms,
          tooFast: true,
        };
        setQuiz((q) => (q ? { ...q, records: [...q.records, rec] } : q));
        answeredSinceFlush.current += 1;
        if (answeredSinceFlush.current >= 5) {
          answeredSinceFlush.current = 0;
          setFlushSignal((n) => n + 1);
        }
        return;
      }
      const outcome = quiz.session.answer(problem, state, correct, ms, partial, skipped);
      const ev: AnswerEvent = {
        eventId: crypto.randomUUID(),
        bookId: quiz.book.id,
        itemId: problem.item.id,
        dir: quiz.dir,
        mode: problem.mode,
        correct,
        ms,
        retry: problem.retry,
        clientAt: Date.now(),
        ...(problem.seed !== undefined ? { seed: problem.seed } : {}),
      };
      // 6.4: 数学は誤答した種を状態に残す（正解したら消す）。サーバも同じ規則
      const nextState =
        problem.seed !== undefined
          ? { ...outcome.nextState, errSeed: correct ? null : problem.retry ? state.errSeed ?? problem.seed : problem.seed }
          : outcome.nextState;
      mutate((d) => {
        setProgress(d, quiz.book.id, problem.item.id, quiz.dir, nextState);
        bumpDaily(d, ev);
        // 自作テストの記録は端末内だけ。サーバへは送らない（教材が無く拒否されるうえ、ランキング・集計に入れない。4.5）
        if (quiz.book.subject !== "my") enqueue(d, ev);
      });
      const rec = {
        itemId: problem.item.id,
        no: Number(problem.item.id),
        prompt: problem.prompt,
        answer: problem.answer,
        reading: problem.item.reading,
        mode: problem.mode,
        retry: problem.retry,
        correct,
        ms,
      };
      setQuiz((q) =>
        q ? { ...q, records: [...q.records, rec], servedIds: [...q.servedIds, problem.item.id] } : q,
      );
      // 8.3: 5問ごとにまとめて送る（残りはセット終了時と画面を閉じるとき）
      answeredSinceFlush.current += 1;
      if (answeredSinceFlush.current >= 5) {
        answeredSinceFlush.current = 0;
        setFlushSignal((n) => n + 1);
      }
    },
    [quiz, data, mutate],
  );

  const advance = useCallback(() => {
    setQuiz((q) => {
      if (!q) return q;
      const next = q.session.next();
      return { ...q, current: next, startedAt: Date.now() };
    });
  }, []);

  // セット終了
  useEffect(() => {
    if (route.name !== "quiz" || !quiz) return;
    if (quiz.current === null && quiz.records.length > 0) {
      setResult({ records: quiz.records, bookTitle: quiz.book.title, size: quiz.size, bookId: quiz.book.id, itemIds: quiz.itemIds });
      go({ name: "result" }, true);
      mutate((d) => (d.activeSession = null), true);
      answeredSinceFlush.current = 0;
      setFlushSignal((n) => n + 1);
      chime("clear");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quiz?.current, route.name]);

  const suspend = useCallback(
    (quit = false) => {
      if (!quiz) {
        go({ name: "home" }, true);
        return;
      }
      if (quit || quiz.records.length === 0) {
        mutate((d) => (d.activeSession = null), true);
      } else {
        const snap = quiz.session.snapshot();
        mutate(
          (d) =>
            (d.activeSession = {
              bookId: quiz.book.id,
              size: quiz.size,
              itemIds: quiz.itemIds,
              dir: quiz.dir,
              typedEnabled: quiz.typedEnabled,
              savedAt: Date.now(),
              servedIds: snap.servedIds,
              // 中断時に表示していた問題（4.2 / V11）
              current: snap.current,
              retries: snap.retries,
              retryCount: snap.retryCount,
              extended: snap.extended,
              records: quiz.records.map((r) => ({
                itemId: r.itemId,
                mode: r.mode,
                retry: r.retry,
                correct: r.correct,
                ms: r.ms,
                prompt: r.prompt,
                answer: r.answer,
                tooFast: r.tooFast,
              })),
            }),
          true,
        );
      }
      setQuiz(null);
      go({ name: "home" }, true);
      answeredSinceFlush.current = 0;
      setFlushSignal((n) => n + 1);
    },
    [quiz, mutate, go],
  );

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } catch {
      /* オフラインでも端末側は消す */
    }
    setUser(null);
    setAccount(null);
    const fresh = clearLocalData();
    setData(fresh);
    saveData(fresh, true);
    showToast("ログアウトしました");
    go({ name: "home" }, true);
  }, [showToast, go]);

  const navigate = useCallback(
    (r: Route) => {
      if (route.name === "quiz" && r.name !== "quiz") {
        if (!window.confirm("学習中です。中断して移動しますか？（ここまでの解答は保存されます）")) return;
        suspend();
      }
      go(r);
    },
    [route.name, suspend, go],
  );

  // 画面を移ったら先頭から見せる。セット設定を下までスクロールしたまま出題に入ると、
  // 問題文がヘッダーの裏に隠れる（デザイン監査の高1）
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [route.name]);

  // URL と画面を対応させる。戻る/進むは popstate で受け、移動は go() が履歴に積む。
  // Void のページルーターも popstate を拾って画面を取り替えてしまうので、
  // capture で先に伝播を止め、アプリ側の切替だけにする。
  useEffect(() => {
    const stopVoid = (e: PopStateEvent) => e.stopImmediatePropagation();
    const onPop = () => setRoute(parsePath(window.location.pathname, window.location.search));
    // 自分の処理を先に登録し、そのあとで Void のルーターを止める（capture の登録順で走る）
    window.addEventListener("popstate", onPop, true);
    window.addEventListener("popstate", stopVoid, true);
    // 直リンクで URL と画面がずれていたら（/quiz など状態の無い画面）URL を寄せる
    const url = routePath(route);
    if (window.location.pathname + window.location.search !== url) {
      window.history.replaceState({ appRoute: route.name }, "", url);
    }
    return () => {
      window.removeEventListener("popstate", onPop, true);
      window.removeEventListener("popstate", stopVoid, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // タブの名前も画面に合わせる（履歴・ブックマークで何の画面か分かるように）
  useEffect(() => {
    document.title = routeTitle(route);
  }, [route]);

  // 戻る/進むで状態を持てない画面（出題中・結果）に来たらホームへ寄せる
  useEffect(() => {
    if (route.name === "quiz" && !quiz) go({ name: "home" }, true);
    else if (route.name === "result" && !result) go({ name: "home" }, true);
  }, [route.name, quiz, result, go]);

  const me = user;
  // 利用規約に同意するまでは学習画面へ進めない（研究への協力は任意。11.5）
  const needConsent = !!me && !!account && account.termsVersion !== account.termsCurrent;
  // 行き先は1つの配列にまとめる。PC はヘッダー下のナビ、スマホは下タブが同じ配列を描く
  const links = useMemo(
    () => [
      { id: "home" as const, label: "ホーム", icon: <IconHome size={18} /> },
      { id: "progress" as const, label: "記録", icon: <IconChart size={18} /> },
      { id: "ranking" as const, label: "ランキング", icon: <IconTrophy size={18} /> },
      { id: "devices" as const, label: "端末", icon: <IconDevices size={18} /> },
      ...(me?.role === "teacher" || me?.role === "admin"
        ? [{ id: "teacher" as const, label: "教員", icon: <IconUser size={18} /> }]
        : []),
    ],
    [me],
  );
  const nav = links.filter((n) => n.id !== "devices");
  const isCurrent = (id: string) =>
    route.name === id || (id === "home" && route.name === "setup");

  // ── 設定まわり（参照実装 index.html.txt の機能をこの画面に合わせたもの）──
  const updateSetting = <K extends keyof StudySettings>(key: K, value: StudySettings[K]) =>
    mutate((d) => {
      d.settings[key] = value;
    });

  const applyPreset = (p: SettingsPreset) => {
    mutate((d) => {
      d.settings = { ...d.settings, ...p.settings };
    });
    showToast(`プリセット「${p.name}」を適用しました`);
  };

  const savePreset = () => {
    const name = presetName.trim();
    if (!name) return;
    const p: SettingsPreset = { id: `preset_${Date.now()}`, name, settings: { ...data.settings } };
    mutate((d) => {
      d.presets = [...d.presets, p];
    });
    setPresetName("");
    showToast(`プリセット「${name}」を保存しました`);
  };

  const removePreset = (id: string) => {
    mutate((d) => {
      d.presets = d.presets.filter((p) => p.id !== id);
    });
    showToast("プリセットを削除しました");
  };

  const exportData = () => {
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      settings: data.settings,
      presets: data.presets,
      stars: data.stars,
      progress: data.progress,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "学習データ_バックアップ.json";
    a.click();
    URL.revokeObjectURL(url);
    showToast("バックアップを保存しました");
  };

  const importData = (file: File) => {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as {
          settings?: Partial<StudySettings>;
          presets?: SettingsPreset[];
          stars?: Record<string, boolean>;
          progress?: AppData["progress"];
        };
        if (!window.confirm("バックアップを読み込みますか？（いまの設定と学習データに上書きされます）")) return;
        mutate((d) => {
          if (parsed.settings) d.settings = { ...d.settings, ...parsed.settings };
          if (Array.isArray(parsed.presets)) d.presets = parsed.presets;
          if (parsed.stars) d.stars = { ...d.stars, ...parsed.stars };
          if (parsed.progress) d.progress = { ...d.progress, ...parsed.progress };
        }, true);
        showToast("バックアップを読み込みました");
      } catch {
        showToast("JSON として読めませんでした", true);
      }
    };
    reader.readAsText(file);
  };

  const resetLearning = () => {
    if (!window.confirm("この端末の学習履歴（進捗・要復習の星）を削除して最初からやり直しますか？")) return;
    mutate((d) => {
      d.progress = {};
      d.stars = {};
      d.activeSession = null;
    }, true);
    showToast("学習データをリセットしました");
  };

  // 問題リストは「いま開いている教材・最後に使った教材」を出す
  const listBook =
    (route.name === "setup" ? books.find((b) => b.id === route.bookId) : undefined) ??
    books.find((b) => b.id === data.lastBookId) ??
    books[0] ??
    null;
  const listDir = data.settings.dir;
  const listRows = useMemo(() => {
    if (!listBook) return [];
    return listBook.items.map((it) => {
      const id = String(it.no);
      const p = getProgress(data, listBook.id, id, listDir);
      return {
        id,
        item: it,
        starred: !!data.stars[starKey(listBook.id, id, listDir)],
        err: p?.err ?? 0,
        level: p?.level ?? 0,
        asked: p?.asked ?? 0,
      };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listBook, data.progress, data.stars, listDir]);

  const filteredRows = listRows.filter((r) => {
    if (listFilter === "star") return r.starred;
    if (listFilter === "miss") return r.err >= 1;
    if (listFilter === "miss2") return r.err >= 2;
    if (listFilter === "master") return r.level >= 3;
    return true;
  });

  const startFocused = () => {
    if (!listBook || filteredRows.length === 0) return;
    const ids = filteredRows.map((r) => r.id);
    setListOpen(false);
    startSet(listBook.id, Math.min(20, Math.max(5, ids.length)), listDir, data.settings.typedEnabled, ids);
    showToast("集中学習を開始しました");
  };

  // 問題データ編集。参照実装と同じく、この画面を開いている間だけ有効な上書き
  // （再読み込みで配布データに戻る）。進捗は問題番号で引き継がれる
  const openEdit = () => {
    if (!listBook) return;
    setEditText(listBook.items.map((it) => `${it.prompt}\t${it.answer}`).join("\n"));
    setEditOpen(true);
  };

  const applyEdit = () => {
    if (!listBook) return;
    const items = parseItems(editText);
    if (items.length === 0) {
      showToast("問題が1問も読み取れませんでした", true);
      return;
    }
    setBooks((prev) => prev.map((b) => (b.id === listBook.id ? { ...b, items } : b)));
    setEditOpen(false);
    showToast(`問題データを更新しました（${items.length}問）`);
  };

  return (
    <div className={`app${route.name === "quiz" ? " app-quiz" : ""}`}>
      {/* ヘッダーは1段。タイトル・行き先・アカウント・設定を同じ行に置き、
          2段目のタブ行を作らない（縦の余白を本文に返す）。スマホは下タブが行き先を持つ */}
      <header className="topbar">
        <div className="topbar-head">
          <h1 className="app-title">テスト等練習サイト</h1>
          <nav className="desknav" aria-label="主要メニュー">
            {links.map((n) => (
              <button
                key={n.id}
                className="desknav-link"
                aria-current={route.name === n.id ? "page" : undefined}
                onClick={() => navigate({ name: n.id })}
              >
                <span className="desknav-ico" aria-hidden>{n.icon}</span>
                <span>{n.label}</span>
              </button>
            ))}
          </nav>
          <div className="topbar-end">
            {data.queue.length > 0 && (
              <span className="sync-pending" role="status" title="端末に保存済みです。つながると自動で送ります">
                同期待ち {data.queue.length}件（自動保存済み）
              </span>
            )}
            {me ? (
              <button
                className="topbar-user"
                title="アカウントと端末"
                onClick={() => navigate({ name: "devices" })}
              >
                {me.name}
                <span className="topbar-user-suffix"> さん</span>
              </button>
            ) : (
              <button className="topbar-login" onClick={() => navigate({ name: "login" })}>
                <IconUser size={18} />
                <span>ログイン</span>
              </button>
            )}
            <button
              className="icon-btn"
              aria-label="設定"
              aria-current={settingsOpen ? "page" : undefined}
              title="設定"
              onClick={() => setSettingsOpen(true)}
            >
              <IconSettings />
            </button>
          </div>
        </div>
      </header>

      {/* PC（1024px 以上）はヘッダーを左のバーへ移す。タイトル・行き先・アカウント・設定を
          すべてバーの中に置き、ヘッダーはその幅では隠す（styles.css）。
          スマホの下タブ・タブレットのヘッダーと同じ配列を描く */}
      <aside className="sidenav" aria-label="メニュー">
        <div className="sidenav-inner">
          <span className="sidenav-title">テスト等練習サイト</span>
          <span className="sidenav-label">メニュー</span>
          <nav className="sidenav-nav" aria-label="主要メニュー">
            {links.map((n) => (
              <button
                key={n.id}
                className="sidenav-link"
                aria-current={isCurrent(n.id) ? "page" : undefined}
                onClick={() => navigate({ name: n.id })}
              >
                <span className="sidenav-ico" aria-hidden>{n.icon}</span>
                <span>{n.label}</span>
              </button>
            ))}
          </nav>
          <div className="sidenav-foot">
            {/* 端末の状態はこの1行にまとめる。フッターにも出すと散らばる（指摘） */}
            <span
              className={`sidenav-status ${data.queue.length > 0 ? "has-queue" : ""}`}
              role="status"
              data-online={online ? "true" : "false"}
              title={data.queue.length > 0 ? "端末に保存済みです。つながると自動で送ります" : undefined}
            >
              {data.queue.length > 0
                ? `同期待ち ${data.queue.length}件（自動保存済み）`
                : online
                  ? "オンライン"
                  : "オフライン（自動で送信します）"}
            </span>
            <div className="sidenav-foot-row">
              {me ? (
                <button className="sidenav-user" title="アカウントと端末" onClick={() => navigate({ name: "devices" })}>
                  <IconUser size={16} />
                  <span>
                    {me.name}
                    <span className="topbar-user-suffix"> さん</span>
                  </span>
                </button>
              ) : (
                <button className="sidenav-login" onClick={() => navigate({ name: "login" })}>
                  <IconUser size={16} />
                  <span>ログイン</span>
                </button>
              )}
              <button
                className="icon-btn"
                aria-label="設定"
                aria-current={settingsOpen ? "page" : undefined}
                title="設定"
                onClick={() => setSettingsOpen(true)}
              >
                <IconSettings />
              </button>
            </div>
          </div>
        </div>
      </aside>

      <main>
        {needConsent && account ? (
          <ConsentView
            account={account}
            userName={me?.name ?? ""}
            onAccepted={(acc) => setAccount(acc)}
            onLogout={() => void logout()}
          />
        ) : (
        <>
        {route.name === "home" && (
          <HomeView
            books={books}
            data={data}
            user={me}
            notices={notices}
            online={online}
            queueCount={data.queue.length}
            booting={booting}
            onOpenBook={(id) => navigate({ name: "setup", bookId: id })}
            onResume={resume}
            onNavigate={navigate}
            onDismissNotices={() => setNotices([])}
            onMarkRead={(ids) => {
              setNotices((ns) => ns.map((n) => (ids.includes(n.id) ? { ...n, read: true } : n)));
              if (user) void api.markNoticesRead(ids).catch(() => undefined);
            }}
          />
        )}

        {route.name === "setup" && (
          <SetupView
            book={books.find((b) => b.id === route.bookId) ?? null}
            data={data}
            onStart={startSet}
            onBack={() => navigate({ name: "home" })}
          />
        )}

        {route.name === "quiz" && quiz && (
          <QuizView
            quiz={quiz}
            data={data}
            settings={data.settings}
            starred={!!data.stars[starKey(quiz.book.id, quiz.current?.item.id ?? "", quiz.dir)]}
            onToggleStar={() => {
              if (quiz.current) toggleStar(quiz.book.id, quiz.current.item.id, quiz.dir);
            }}
            onOpenSettings={() => setSettingsOpen(true)}
            onSubmit={submitAnswer}
            onNext={advance}
            onSuspend={() => {
              if (window.confirm("中断してホームへ戻りますか？（続きから再開できます）")) suspend();
            }}
            onFinish={() => {
              setResult({ records: quiz.records, bookTitle: quiz.book.title, size: quiz.size, bookId: quiz.book.id, itemIds: quiz.itemIds });
              go({ name: "result" }, true);
              mutate((d) => (d.activeSession = null), true);
            }}
          />
        )}

        {route.name === "result" && result && (
          <ResultView
            result={result}
            onHome={() => {
              setQuiz(null);
              navigate({ name: "home" });
            }}
            onAgain={() => {
              const size = result.size;
              const book = books.find((b) => b.id === result.bookId);
              setQuiz(null);
              if (book) startSet(book.id, size, data.settings.dir, data.settings.typedEnabled, result.itemIds);
            }}
            onWeak={() => {
              setQuiz(null);
              navigate({ name: "progress" });
            }}
          />
        )}

        {route.name === "mytests" && (
          <MyTestsView
            tests={myTests.filter((t) => t.owner === myOwner)}
            allTests={myTests}
            owner={myOwner}
            onChange={(list) => {
              setMyTests(list);
              saveMyTests(list);
            }}
            onStart={(id) => navigate({ name: "setup", bookId: id })}
            toast={showToast}
          />
        )}

        {route.name === "progress" && <ProgressView books={books} data={data} onOpenBook={(id) => navigate({ name: "setup", bookId: id })} />}

        {route.name === "devices" && (
          <DevicesView
            user={me}
            account={account}
            onAccountChange={setAccount}
            onUserPatch={(patch) => setUser((u) => (u ? { ...u, ...patch } : u))}
            onDeleted={() => {
              setUser(null);
              setAccount(null);
              const fresh = clearLocalData();
              setData(fresh);
              saveData(fresh, true);
              showToast("アカウントと学習記録を削除しました");
              go({ name: "home" }, true);
            }}
            data={data}
            online={online}
            onClearLocal={() => {
              if (!window.confirm("この端末に保存した未送信の解答と学習中データを消します。よろしいですか？")) return;
              mutate((d) => {
                d.queue = [];
                d.activeSession = null;
              }, true);
              showToast("端末内のデータを消しました");
            }}
            onLogout={() => void logout()}
            onLogin={() => navigate({ name: "login" })}
            sound={data.settings.sound}
            onToggleSound={() => mutate((d) => (d.settings.sound = !d.settings.sound))}
          />
        )}

        {route.name === "login" && (
          <LoginView
            onSuccess={(u) => {
              setUser(u);
              void boot();
              go({ name: "home" }, true);
            }}
            onGuest={() => go({ name: "home" }, true)}
          />
        )}

        {route.name === "teacher" && <TeacherView role={me?.role ?? "student"} />}

        {route.name === "ranking" && (
          <RankingView
            online={online}
            user={me}
            localDaily={data.daily}
            onBack={() => navigate({ name: "home" })}
            onLogin={() => navigate({ name: "login" })}
          />
        )}
        </>
        )}
      </main>

      {/* 端末の状態はサイドバー（1024px以上）に出す。狭い画面だけ下に1行残す。
          サイト名はヘッダーとサイドバーにあり、ここに繰り返さない */}
      <footer className="footer">
        <span className="footer-status" data-online={online ? "true" : "false"}>
          {online ? "オンライン" : "オフライン（つながったら自動で送信します）"}
        </span>
      </footer>

      {/* スマホだけの下タブ。参照には無いが、ヘッダーからタブを外したぶんの行き先をここに置く。
          学習中は出さない（判定帯の「次へ」と重なって押せなくなる） */}
      <nav className="tabbar" aria-label="主要メニュー" hidden={route.name === "quiz"}>
        {links.filter((n) => n.id !== "teacher").map((n) => (
          <button
            key={n.id}
            className="tab"
            aria-current={isCurrent(n.id) ? "page" : undefined}
            onClick={() => navigate({ name: n.id })}
          >
            {n.icon}
            <span>{n.label}</span>
          </button>
        ))}
        <button className="tab" aria-current={settingsOpen ? "page" : undefined} onClick={() => setSettingsOpen(true)}>
          <IconSettings />
          <span>設定</span>
        </button>
      </nav>

      {/* 設定シート。参照は右上の歯車から開くモーダル。ここも同じ形にする。
          開閉・Esc・背景クリック・フォーカス戻しは shadcn の Dialog（Radix）に任せる */}
      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        <DialogContent
          className="sheet-panel fixed inset-x-0 bottom-0 z-50 mx-auto min-[561px]:inset-x-auto min-[561px]:bottom-auto min-[561px]:left-1/2 min-[561px]:top-1/2 min-[561px]:-translate-x-1/2 min-[561px]:-translate-y-1/2"
          overlayClassName="sheet-backdrop"
          showCloseButton={false}
          aria-label="設定"
          aria-describedby={undefined}
        >
          <div className="sheet-head">
            <DialogTitle className="text-base leading-[1.65] font-bold">設定</DialogTitle>
            <button className="icon-btn" aria-label="閉じる" onClick={() => setSettingsOpen(false)}>
              <IconX />
            </button>
          </div>
          <div className="sheet-tabs" role="tablist" aria-label="設定の種類">
            {(
              [
                { id: "study" as const, label: "学習" },
                { id: "display" as const, label: "表示" },
                { id: "preset" as const, label: "プリセット" },
                { id: "data" as const, label: "データ" },
              ]
            ).map((t) => (
              <button
                key={t.id}
                role="tab"
                aria-selected={settingsTab === t.id}
                className={`sheet-tab${settingsTab === t.id ? " on" : ""}`}
                onClick={() => setSettingsTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          <div className="sheet-body">
            {settingsTab === "study" && (
              <div className="set-list">
                <SetRow
                  title="手書きキャンバス"
                  note="漢字は書いてから自己採点、数学は計算用のメモ（採点しません）"
                  pressed={data.settings.showCanvas}
                  onPress={() => updateSetting("showCanvas", !data.settings.showCanvas)}
                />
                <SetRow
                  title="キーボード入力"
                  note="入力式の選択肢を出します"
                  pressed={data.settings.typedEnabled}
                  onPress={() => updateSetting("typedEnabled", !data.settings.typedEnabled)}
                />
                <SetRow
                  title="出題の反転"
                  note="答えから問題を出します（読み ↔ 書き）"
                  pressed={data.settings.dir === "rev"}
                  onPress={() => updateSetting("dir", data.settings.dir === "rev" ? "fwd" : "rev")}
                />
                <div className="set-sep">読み上げ</div>
                <SetRow
                  title="自動音声読み上げ"
                  note="答えが出たときに読み上げます"
                  pressed={data.settings.autoSpeak}
                  onPress={() => updateSetting("autoSpeak", !data.settings.autoSpeak)}
                />
                <SetRow
                  title="読み上げボタン"
                  note="答えの横にスピーカーを出します"
                  pressed={data.settings.speakButton}
                  onPress={() => updateSetting("speakButton", !data.settings.speakButton)}
                />
                <SetRow
                  title="キーボードで読み上げ"
                  note="Space で読み上げ、Enter で次へ"
                  pressed={data.settings.keyboardSpeak}
                  onPress={() => updateSetting("keyboardSpeak", !data.settings.keyboardSpeak)}
                />
                <div className="set-row col">
                  <span className="set-row-title">読み上げの速さ</span>
                  <div className="seg mini" role="group" aria-label="読み上げの速さ">
                    {["遅め", "少し遅め", "標準"].map((label, i) => (
                      <button key={label} aria-pressed={data.settings.rateIndex === i} onClick={() => updateSetting("rateIndex", i)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-sep">聞き取り</div>
                <SetRow
                  title="聞き取り練習モード"
                  note="入力式のときにマイクを出します（対応端末のみ）"
                  pressed={data.settings.dictation}
                  onPress={() => updateSetting("dictation", !data.settings.dictation)}
                />
              </div>
            )}

            {settingsTab === "display" && (
              <div className="set-list">
                <div className="sheet-group">
                  <span className="label">画面の明るさ</span>
                  <div className="theme-choice" role="group" aria-label="画面の明るさ">
                    {(
                      [
                        { id: "auto" as const, label: "自動", note: "端末の設定に合わせる" },
                        { id: "dark" as const, label: "ダーク", note: "暗い背景" },
                        { id: "light" as const, label: "ライト", note: "明るい背景" },
                      ] satisfies Array<{ id: ThemeMode; label: string; note: string }>
                    ).map((t) => (
                      <button
                        key={t.id}
                        className="theme-opt"
                        aria-pressed={theme === t.id}
                        onClick={() => setTheme(t.id)}
                      >
                        <span className="theme-opt-label">{t.label}</span>
                        <span className="theme-opt-note">{t.note}</span>
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row col">
                  <span className="set-row-title">問題と答えの大きさ</span>
                  <div className="seg mini" role="group" aria-label="問題と答えの大きさ">
                    {[0.6, 0.8, 1, 1.2, 1.4].map((v) => (
                      <button key={v} aria-pressed={data.settings.scale === v} onClick={() => updateSetting("scale", v)}>
                        {Math.round(v * 100)}%
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row col">
                  <span className="set-row-title">問題文の文字サイズ</span>
                  <div className="seg mini" role="group" aria-label="問題文の文字サイズ">
                    {["極小", "小", "中", "大", "特大"].map((label, i) => (
                      <button key={label} aria-pressed={data.settings.qSize === i} onClick={() => updateSetting("qSize", i)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row col">
                  <span className="set-row-title">手書きの置き方</span>
                  <div className="seg mini" role="group" aria-label="手書きの置き方">
                    {(
                      [
                        { id: "auto" as const, label: "自動" },
                        { id: "overlay" as const, label: "カードの下" },
                        { id: "left" as const, label: "左パネル" },
                        { id: "right" as const, label: "右パネル" },
                      ]
                    ).map((c) => (
                      <button key={c.id} aria-pressed={data.settings.canvasPosition === c.id} onClick={() => updateSetting("canvasPosition", c.id)}>
                        {c.label}
                      </button>
                    ))}
                  </div>
                  <span className="tiny muted">自動は、数学の計算メモを広い画面で右に並べます（漢字はカードの下）。左・右パネルは広い画面のときだけ横に並びます</span>
                </div>
                <div className="set-row col">
                  <span className="set-row-title">答えの文字サイズ</span>
                  <div className="seg mini" role="group" aria-label="答えの文字サイズ">
                    {["極小", "小", "中", "大", "特大"].map((label, i) => (
                      <button key={label} aria-pressed={data.settings.aSize === i} onClick={() => updateSetting("aSize", i)}>
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {settingsTab === "preset" && (
              <div className="set-list">
                <p className="tiny muted">いまの設定を名前を付けて保存し、あとで呼び出せます。</p>
                <div className="preset-save">
                  <input
                    className="input"
                    value={presetName}
                    onChange={(e) => setPresetName(e.target.value)}
                    placeholder="プリセット名"
                    maxLength={24}
                  />
                  <button className="btn" onClick={savePreset} disabled={!presetName.trim()}>保存</button>
                </div>
                <div className="preset-list">
                  {data.presets.map((p) => (
                    <div className="preset-row" key={p.id}>
                      <button className="preset-apply" onClick={() => applyPreset(p)}>
                        <span className="preset-name">{p.name}</span>
                        <span className="tiny muted">適用</span>
                      </button>
                      <button className="preset-del" onClick={() => removePreset(p.id)} aria-label={`${p.name}を削除`}>
                        <IconX size={16} />
                      </button>
                    </div>
                  ))}
                  {data.presets.length === 0 && <p className="small muted">まだプリセットがありません。</p>}
                </div>
                <button
                  className="btn-link small"
                  onClick={() => {
                    mutate((d) => {
                      d.presets = DEFAULT_PRESETS.map((p) => ({ ...p, settings: { ...p.settings } }));
                    });
                    showToast("初期プリセットに戻しました");
                  }}
                >
                  初期プリセットに戻す
                </button>
              </div>
            )}

            {settingsTab === "data" && (
              <div className="set-list">
                <button className="sheet-link" onClick={() => { setSettingsOpen(false); setListOpen(true); }}>
                  問題リスト（{listBook ? listBook.items.length : 0}問）
                </button>
                <button className="sheet-link" onClick={() => { setSettingsOpen(false); openEdit(); }}>
                  問題データを編集（{listBook ? listBook.title : "教材なし"}）
                </button>
                <div className="data-btns">
                  <button className="btn ghost" onClick={exportData}>エクスポート</button>
                  <button className="btn ghost" onClick={() => importRef.current?.click()}>インポート</button>
                </div>
                <input
                  ref={importRef}
                  type="file"
                  accept="application/json,.json"
                  hidden
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) importData(f);
                    e.currentTarget.value = "";
                  }}
                />
                <p className="tiny muted">設定・要復習の星・学習の記録を JSON で保存／復元します。端末内だけのデータです。</p>
                <div className="sheet-group">
                  <span className="label">アカウント</span>
                  {me ? (
                    <button
                      className="sheet-link"
                      onClick={() => {
                        setSettingsOpen(false);
                        void logout();
                      }}
                    >
                      ログアウト（{me.name}）
                    </button>
                  ) : (
                    <button
                      className="sheet-link"
                      onClick={() => {
                        setSettingsOpen(false);
                        navigate({ name: "login" });
                      }}
                    >
                      ログイン
                    </button>
                  )}
                </div>
                <div className="sheet-group">
                  <span className="label">学習データ</span>
                  <button className="sheet-link danger" onClick={resetLearning}>
                    学習履歴をリセット（進捗と星）
                  </button>
                </div>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>

      {/* 問題リスト。参照実装の「問題リスト表示」を、この画面のダイアログにしたもの。
          しぼり込み＋星＋その場で集中学習 */}
      <Dialog open={listOpen} onOpenChange={setListOpen}>
        <DialogContent
          className="sheet-panel list-panel fixed inset-x-0 bottom-0 z-50 mx-auto min-[561px]:inset-x-auto min-[561px]:bottom-auto min-[561px]:left-1/2 min-[561px]:top-1/2 min-[561px]:-translate-x-1/2 min-[561px]:-translate-y-1/2"
          overlayClassName="sheet-backdrop"
          showCloseButton={false}
          aria-label="問題リスト"
          aria-describedby={undefined}
        >
          <div className="sheet-head">
            <DialogTitle className="text-base leading-[1.65] font-bold">
              問題リスト{listBook ? `（${listBook.title}）` : ""}
            </DialogTitle>
            <button className="icon-btn" aria-label="閉じる" onClick={() => setListOpen(false)}>
              <IconX />
            </button>
          </div>
          <div className="list-filter">
            <div className="seg mini" role="group" aria-label="しぼり込み">
              {(
                [
                  { id: "all" as const, label: "すべて" },
                  { id: "star" as const, label: "要復習" },
                  { id: "miss" as const, label: "1回ミス" },
                  { id: "miss2" as const, label: "2回以上" },
                  { id: "master" as const, label: "マスター" },
                ]
              ).map((f) => (
                <button key={f.id} aria-pressed={listFilter === f.id} onClick={() => setListFilter(f.id)}>
                  {f.label}
                </button>
              ))}
            </div>
            <span className="tiny muted">{filteredRows.length} / {listRows.length} 問</span>
          </div>
          <div className="list-rows">
            {filteredRows.map((r) => (
              <div className="list-row" key={r.id}>
                <button
                  className={`list-star${r.starred ? " on" : ""}`}
                  aria-pressed={r.starred}
                  aria-label={r.starred ? "要復習から外す" : "要復習に登録"}
                  onClick={() => {
                    if (listBook) toggleStar(listBook.id, r.id, listDir);
                  }}
                >
                  <IconStar size={16} />
                </button>
                <div className="list-text">
                  <span className="list-q">{r.item.prompt}</span>
                  <span className="list-a">{r.item.answer}</span>
                </div>
                <span className={`list-badge lv${r.level}`}>{r.level >= 3 ? "マスター" : r.err >= 1 ? `ミス${r.err}` : r.asked === 0 ? "未出題" : "OK"}</span>
              </div>
            ))}
            {filteredRows.length === 0 && <p className="small muted" style={{ padding: "16px 0" }}>条件に合う問題はありません。</p>}
          </div>
          <div className="list-foot">
            <button className="btn primary block" onClick={startFocused} disabled={filteredRows.length === 0}>
              この{filteredRows.length}問で集中学習
            </button>
          </div>
        </DialogContent>
      </Dialog>

      {/* 問題データの編集。参照実装と同じく、開いている間だけの上書き */}
      <Dialog open={editOpen} onOpenChange={setEditOpen}>
        <DialogContent
          className="sheet-panel list-panel fixed inset-x-0 bottom-0 z-50 mx-auto min-[561px]:inset-x-auto min-[561px]:bottom-auto min-[561px]:left-1/2 min-[561px]:top-1/2 min-[561px]:-translate-x-1/2 min-[561px]:-translate-y-1/2"
          overlayClassName="sheet-backdrop"
          showCloseButton={false}
          aria-label="問題データの編集"
          aria-describedby={undefined}
        >
          <div className="sheet-head">
            <DialogTitle className="text-base leading-[1.65] font-bold">
              問題データの編集{listBook ? `（${listBook.title}）` : ""}
            </DialogTitle>
            <button className="icon-btn" aria-label="閉じる" onClick={() => setEditOpen(false)}>
              <IconX />
            </button>
          </div>
          <div className="edit-body">
            <p className="tiny muted">
              1行に1問「問題 [タブまたはスペース] 答え」で書きます。この画面を開いている間だけ有効で、再読み込みすると配布データに戻ります。
            </p>
            <textarea
              className="input mono edit-text"
              value={editText}
              onChange={(e) => setEditText(e.target.value)}
              spellCheck={false}
              aria-label="問題データ"
            />
          </div>
          <div className="edit-foot">
            <button className="btn ghost" onClick={() => setEditOpen(false)}>戻る</button>
            <button
              className="btn ghost"
              onClick={() => {
                if (!listBook) return;
                if (!window.confirm("編集中の問題データを配布データに戻しますか？")) return;
                setEditText(listBook.items.map((it) => `${it.prompt}\t${it.answer}`).join("\n"));
              }}
            >
              初期化
            </button>
            <button className="btn primary" onClick={applyEdit}>適用</button>
          </div>
        </DialogContent>
      </Dialog>

      {toast && (
        <div className={`toast ${toast.err ? "err" : ""}`} role="status">
          {toast.text}
        </div>
      )}
    </div>
  );
}

/** 設定の1行。右にオン/オフのスイッチを置く */
function SetRow({
  title,
  note,
  pressed,
  onPress,
}: {
  title: string;
  note?: string;
  pressed: boolean;
  onPress: () => void;
}) {
  return (
    <div className="set-row">
      <div className="set-row-text">
        <span className="set-row-title">{title}</span>
        {note && <span className="set-row-note">{note}</span>}
      </div>
      <button
        className="switch"
        role="switch"
        aria-checked={pressed}
        aria-label={title}
        onClick={onPress}
      >
        <span className="knob" />
      </button>
    </div>
  );
}
