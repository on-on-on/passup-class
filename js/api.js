// 서버와 주고받는 부분. 화면 코드는 이 함수들만 쓴다.
// config.js 의 PRACTICE 스위치 하나로 '연습 모드(서버 없이 화면 확인)'와 'Supabase' 가 바뀐다.
//
//   signIn(아이디, 비번) · signOut() · currentUser()
//   loadHome()        → { me, episodes(편별 sceneCount·doneCount 포함) }
//   loadEpisode(id)   → { episode, scenes, state }
//   saveProgress(id, 위치초, 새구간들) → state
//   videoUrl(id)      → { url, expires } | null(연습 모드)
//   ── 2단계: 문제 풀이 ──
//   quizOverview()    → [{ episode, ready, total, answered, firstCorrect, wrongNow }] (열린 편만)
//   quizGet(id)       → { ready, total, questions:[{ id, n, level, q, box, img, imgUrl, choices, sceneN, my }] }
//   quizWrong()       → 틀린 문제들 (마지막 답이 틀린 것)
//   quizAnswer(qid, 보기번호) → 문제 한 줄 (my 에 정답·해설)
//   ── 2단계: 관리자 (role = admin) ──
//   adminClasses() · adminSaveClass({ id, name, start, days, perDay, openAll }) · adminBoard(반)
//   adminShift(userId, 'delay'|'early'|'clear') · adminExtend(userId)
//   adminSetNames({ 아이디: "김*수" }) — 가운데를 가린 이름만
//   adminSetGrades({ 아이디: 1 | 2 }) → { 아이디: { grade, accessUntil } } — 1급으로 바꾸면 수강 기간도 1급 일수까지 늘어남(줄지는 않음)
//   adminCreateAccounts(반, 개수) → [{ loginId, password }] · adminResetPassword(userId) → 새 비밀번호
//   adminDeleteStudent(userId, 아이디) — 계정과 기록을 모두 지움 (되돌릴 수 없음)
//   adminSettings() → { cbtSite, cbtCode, accessDays, accessDaysG1 } · adminSaveSettings({ cbtSite?, cbtCode?, accessDays?, accessDaysG1? }) — 넘긴 값만 바꿈

import { applyRanges } from "./progress.js?v=20261230b";

export const kstToday = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Seoul" }).format(new Date());

const emptyState = () => ({ resumeAt: 0, maxReached: 0, completedAt: null, scenes: {} });

function daysLeft(until) {
  if (!until) return null;
  const ms = new Date(until + "T00:00:00+09:00") - new Date(kstToday() + "T00:00:00+09:00");
  return Math.round(ms / 86400000);
}

const addDays = (date, n) => {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// 평일 계산 (서버 add_weekdays 와 같은 규칙: 토·일 건너뜀)
const dow = (date) => new Date(date + "T00:00:00Z").getUTCDay();
export const nextWeekday = (date) => (dow(date) === 6 ? addDays(date, 2) : dow(date) === 0 ? addDays(date, 1) : date);
export function addWeekdays(date, n) {
  let cur = nextWeekday(date);
  for (let i = 0; i < n; i++) cur = nextWeekday(addDays(cur, 1));
  return cur;
}
export function weekdaysBetween(from, to) { // from 이 0일차일 때 to 는 몇 번째 평일인지 (from > to 면 -1)
  if (!from || !to || to < nextWeekday(from)) return -1;
  let n = 0, cur = nextWeekday(from);
  while (cur < to && n < 400) { cur = nextWeekday(addDays(cur, 1)); n++; }
  return n;
}
export { addDays };

// 비밀번호: 헷갈리는 글자(0·o·1·l·i) 빼고 4자-4자
export function makePassword() {
  const abc = "abcdefghjkmnpqrstuvwxyz23456789";
  const r = new Uint32Array(8);
  crypto.getRandomValues(r);
  const s = Array.from(r, (x) => abc[x % abc.length]).join("");
  return `${s.slice(0, 4)}-${s.slice(4)}`;
}

export async function createApi(cfg) {
  return cfg.PRACTICE ? practiceApi() : supabaseApi(cfg);
}

// 연습 데이터는 연습 모드일 때만 불러온다 → 실제 모드에선 요청하지 않으므로 GitHub에서 지워도 됨

// ───────────── 연습 모드 ─────────────
// 이름 가운데를 *로: 김민수 → 김*수 · 김민 → 김* · 남궁민수 → 남**수
export function maskName(name) {
  const c = Array.from(String(name || "").replace(/\s+/g, ""));
  if (!c.length) return "";
  if (c.length <= 2) return c[0] + "*";
  return c[0] + "*".repeat(Math.min(c.length - 2, 6)) + c[c.length - 1];
}

async function practiceApi() {
  const { PRACTICE_DATA } = await import("./practice-data.js?v=20261230b");
  const KEY = "passup-class-practice";
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };
  const save = (db) => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch { /* 저장 불가 */ } };
  const today = kstToday();
  const episodes = PRACTICE_DATA.episodes.map((e) => ({ ...e, opensOn: e.opensOn === "OPEN" ? today : e.opensOn }));

  return {
    practice: true,
    async currentUser() { const db = load(); return db.user || null; },
    async signIn(loginId, password) {
      if (!loginId || !password) throw new Error("아이디와 비밀번호를 넣어 주세요.");
      const id = loginId.trim().toLowerCase();
      const db = load(); db.user = { loginId: id, role: id.startsWith("admin") ? "admin" : "student" }; save(db);
      return db.user;
    },
    async signOut() { const db = load(); delete db.user; save(db); },
    async loadHome() {
      const db = load();
      return {
        // 연습: 아이디가 all 로 시작하면 '처음부터 전부 열기' 반
        // 연습: 아이디가 g1 로 시작하면 1급
        me: { loginId: db.user?.loginId, grade: String(db.user?.loginId || "").startsWith("g1") ? 1 : 2, className: "연습 반", daysLeft: null, startDate: today,
          endDate: addWeekdays(today, 19), openAll: String(db.user?.loginId || "").startsWith("all") },
        episodes: episodes.map((e) => {
          const isOpen = !!e.opensOn && e.opensOn <= today;
          const scenes = isOpen ? PRACTICE_DATA.scenes[e.id] || [] : [];
          const st = db.progress?.[e.id] || null;
          return {
            ...e,
            isOpen,
            state: st,
            sceneCount: scenes.length,
            doneCount: st ? scenes.filter((sc) => st.scenes?.[sc.n]?.done).length : 0,
          };
        }),
      };
    },
    async loadEpisode(id) {
      const episode = episodes.find((e) => e.id === id);
      const scenes = (PRACTICE_DATA.scenes[id] || []).map((s) => ({ ...s, thumbUrl: "" }));
      return { episode, scenes, state: load().progress?.[id] || emptyState() };
    },
    async saveProgress(id, position, ranges) {
      const db = load();
      const episode = episodes.find((e) => e.id === id);
      const next = applyRanges(PRACTICE_DATA.scenes[id], episode.duration, db.progress?.[id] || emptyState(), ranges, position);
      (db.progress ||= {})[id] = next; save(db);
      return next;
    },
    async videoUrl() { return null; },

    // ── 문제 풀이 (연습: 정답이 이 파일에 있음 — 실제 모드에서는 서버만 앎) ──
    async quizOverview() {
      const db = load();
      return episodes.filter((e) => e.opensOn && e.opensOn <= today).map((e) => {
        const qs = PRACTICE_DATA.questions?.[e.id] || [];
        const mine = qs.map((q) => db.quiz?.[q.id]).filter(Boolean);
        return {
          episode: e.id, ready: !!db.progress?.[e.id]?.completedAt, total: qs.length, answered: mine.length,
          firstCorrect: mine.filter((m) => m.firstCorrect).length, wrongNow: mine.filter((m) => !m.lastCorrect).length,
        };
      });
    },
    async quizGet(id) {
      const db = load();
      const qs = PRACTICE_DATA.questions?.[id] || [];
      const ready = !!db.progress?.[id]?.completedAt;
      return { ready, total: qs.length, questions: ready ? qs.map((q) => practiceRow(q, db.quiz?.[q.id])) : [] };
    },
    async quizWrong() {
      const db = load();
      return Object.values(PRACTICE_DATA.questions || {}).flat()
        .filter((q) => db.quiz?.[q.id] && !db.quiz[q.id].lastCorrect && db.progress?.[q.episode]?.completedAt)
        .map((q) => practiceRow(q, db.quiz[q.id]));
    },
    async quizAnswer(qid, choice) {
      const db = load();
      const q = Object.values(PRACTICE_DATA.questions || {}).flat().find((x) => x.id === qid);
      if (!q) throw new Error("없는 문제예요.");
      const ok = choice === q.answer;
      const prev = db.quiz?.[qid];
      const next = prev
        ? { ...prev, last: choice, lastCorrect: ok, tries: prev.tries + 1 }
        : { first: choice, firstCorrect: ok, last: choice, lastCorrect: ok, tries: 1 };
      (db.quiz ||= {})[qid] = next; save(db);
      return practiceRow(q, next);
    },

    // ── 관리자 (연습: 가짜 반·수강생, 이 브라우저에만 저장) ──
    ...practiceAdmin(load, save, episodes, today),
  };
}

function practiceRow(q, m) {
  return {
    id: q.id, episode: q.episode, n: q.n, level: q.level, q: q.q, box: q.box || "", imgUrl: q.imgUrl || "", choices: q.choices, sceneN: q.scene,
    my: m ? { last: m.last, lastCorrect: m.lastCorrect, firstCorrect: m.firstCorrect, tries: m.tries, answer: q.answer, explain: q.explain, tip: q.tip || "" } : null,
  };
}

function practiceAdmin(load, save, episodes, today) {
  const seed = (db) => {
    if (db.admin) return db.admin;
    const start = addWeekdays(today, 0);
    const cls = { id: "2601", name: "컴활 필기 1월반", startDate: start, perDay: 2, studyDays: 20, openAll: false, endDate: addWeekdays(start, 19) };
    const students = Array.from({ length: 12 }, (_, i) => ({ userId: `u${i + 1}`, loginId: `2601-${String(i + 1).padStart(2, "0")}`, nameMask: i < 9 ? ["김*수", "이*", "박*영", "남**민"][i % 4] : null }));
    db.admin = { classes: [cls], students, overrides: {}, until: {}, made: 12 };
    save(db);
    return db.admin;
  };
  const sched = (cls) => episodes.map((e, i) => ({ ...e, opensOn: cls.openAll ? cls.startDate : addWeekdays(cls.startDate, Math.floor(i / cls.perDay)) }));
  const fake = (k) => { let x = 0; for (const ch of k) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return x % 100; };
  return {
    async adminClasses() {
      const a = seed(load());
      return a.classes.map((c) => ({ ...c, students: a.students.filter((s) => s.loginId.startsWith(c.id + "-")).length, lastSeq: a.lastSeq?.[c.id] || 0 }));
    },
    async adminSaveClass({ id, name, start, days, perDay, openAll }) {
      const db = load(); const a = seed(db);
      const c = { id, name, startDate: nextWeekday(start), perDay: Number(perDay), studyDays: Number(days), openAll: !!openAll, endDate: addWeekdays(start, Number(days) - 1) };
      a.classes = [c, ...a.classes.filter((x) => x.id !== id)];
      save(db);
      return this.adminClasses();
    },
    async adminBoard(classId) {
      const a = seed(load());
      const cls = a.classes.find((c) => c.id === classId) || a.classes[0];
      const eps = sched(cls).map((e) => ({ id: e.id, unit: e.unit, part: e.part, title: e.title, opensOn: e.opensOn, scenes: 18, questions: 21, g1: !!e.g1 }));
      const students = a.students.filter((s) => s.loginId.startsWith(cls.id + "-")).map((s) => ({
        ...s, grade: s.grade || 2, accessUntil: a.until[s.userId] || addDays(cls.endDate, 60), lastWatchedAt: null, overrides: a.overrides[s.userId] || {},
      }));
      const cells = [];
      for (const s of students) for (const e of eps) {
        if (!(e.opensOn <= today) || (e.g1 && s.grade !== 1)) continue;
        const r = fake(s.userId + e.id);
        if (r < 15) continue;
        const videoDone = r >= 35;
        const answered = videoDone && r >= 50 ? 21 : 0;
        cells.push({ userId: s.userId, episode: e.id, videoDone, maxReached: videoDone ? 511 : r * 4, scenesDone: videoDone ? 18 : Math.round(r / 6),
          answered, firstCorrect: answered ? 14 + (r % 8) : 0, wrongNow: answered ? 7 - (r % 8) : 0 });
      }
      return { class: { ...cls, today }, episodes: eps, students, cells };
    },
    async adminShift(userId, mode) {
      const db = load(); const a = seed(db);
      const cls = a.classes[0];
      const base = Object.fromEntries(sched(cls).map((e) => [e.id, e.opensOn]));
      const cur = { ...base, ...(a.overrides[userId] || {}) };
      if (mode === "clear") delete a.overrides[userId];
      else if (mode === "delay") {
        for (const [id, d] of Object.entries(cur)) if (d >= today) cur[id] = addWeekdays(d, 1);
        a.overrides[userId] = Object.fromEntries(Object.entries(cur).filter(([id, d]) => d !== base[id]));
      } else if (mode === "early") {
        const nextd = Object.values(cur).filter((d) => d > today).sort()[0];
        if (nextd) for (const [id, d] of Object.entries(cur)) if (d === nextd) cur[id] = today;
        a.overrides[userId] = Object.fromEntries(Object.entries(cur).filter(([id, d]) => d !== base[id]));
      }
      save(db);
    },
    async adminExtend(userId) {
      const db = load(); const a = seed(db);
      const cls = a.classes[0];
      const now = a.until[userId] || addDays(cls.endDate, 60);
      a.until[userId] = addDays(now > today ? now : today, 30);
      save(db);
      return a.until[userId];
    },
    async adminCreateAccounts(classId, count) {
      const db = load(); const a = seed(db);
      const used = a.students.filter((s) => s.loginId.startsWith(classId + "-")).map((s) => Number(s.loginId.split("-")[1]) || 0);
      let n = Math.max(a.lastSeq?.[classId] || 0, ...used);
      const out = [];
      for (let i = 0; i < count; i++) {
        n++;
        const loginId = `${classId}-${String(n).padStart(2, "0")}`;
        a.students.push({ userId: `u${++a.made}`, loginId });
        out.push({ loginId, password: makePassword() });
      }
      save(db);
      return out;
    },
    async adminSetNames(map) {
      const db = load(); const a = seed(db);
      a.students.forEach((s) => { if (map[s.loginId]) s.nameMask = map[s.loginId]; });
      save(db);
    },
    async adminSetGrades(map) {
      const db = load(); const a = seed(db); const out = {};
      const { accessDaysG1 } = await this.adminSettings();
      a.students.forEach((s) => {
        if (!map[s.loginId]) return;
        s.grade = map[s.loginId];
        const now = a.until[s.userId] || addDays(a.classes[0].endDate, 60), g1 = addDays(today, accessDaysG1 - 1);
        if (s.grade === 1) a.until[s.userId] = now > g1 ? now : g1;
        out[s.loginId] = { grade: s.grade, accessUntil: a.until[s.userId] || now };
      });
      save(db);
      return out;
    },
    async adminResetPassword() { return makePassword(); },
    async adminDeleteStudent(userId, loginId) {
      const db = load(); const a = seed(db);
      if (!a.students.some((s) => s.userId === userId && s.loginId === loginId)) throw new Error("없는 수강생이에요.");
      a.students = a.students.filter((s) => s.userId !== userId);
      delete a.overrides[userId]; delete a.until[userId];
      const [cls, no] = loginId.split("-");
      (a.lastSeq ||= {})[cls] = Math.max(a.lastSeq[cls] || 0, Number(no) || 0);
      save(db);
    },
    async adminSettings() {
      const a = seed(load());
      return { cbtSite: "cbt.example.com", cbtCode: "123456", accessDays: 32, accessDaysG1: 62, ...(a.settings || {}) };
    },
    async adminSaveSettings(v) {
      const db = load(); const a = seed(db);
      const cur = await this.adminSettings();
      a.settings = { ...cur, ...Object.fromEntries(Object.entries(v).filter(([, x]) => x != null)) };
      save(db);
      return a.settings;
    },
  };
}

// ───────────── Supabase ─────────────
async function supabaseApi(cfg) {
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  const sb = createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: "passup-class-auth" },
  });
  const toEmail = (id) => `${id.trim().toLowerCase()}@${cfg.LOGIN_EMAIL_DOMAIN}`;
  const fail = (error, msg) => { if (error) { console.error(error); throw new Error(msg); } };
  let roleCache = { id: null, role: "student" };

  // 문제 그림(Storage thumbs/qimg/…)은 장면 썸네일처럼 서명 주소로 바꿔 둔다
  async function signQuizImages(qs) {
    const paths = [...new Set(qs.map((q) => q.img).filter(Boolean))];
    if (!paths.length) return qs;
    const { data } = await sb.storage.from("thumbs").createSignedUrls(paths, 3600);
    const by = Object.fromEntries((data || []).map((x) => [x.path, x.signedUrl]));
    qs.forEach((q) => { if (q.img) q.imgUrl = by[q.img] || ""; });
    return qs;
  }
  const rpc = async (fn, args, msg) => {
    const { data, error } = await sb.rpc(fn, args);
    if (error) { console.error(error); throw new Error(error.message && /[가-힣]/.test(error.message) ? error.message : msg); }
    return data;
  };

  return {
    practice: false,
    async currentUser() {
      const { data } = await sb.auth.getSession();
      const u = data.session?.user;
      if (!u?.email) return null;
      if (roleCache.id !== u.id) {
        const { data: p } = await sb.from("profiles").select("role").eq("user_id", u.id).maybeSingle();
        roleCache = { id: u.id, role: p?.role || "student" };
      }
      return { loginId: u.email.split("@")[0], role: roleCache.role };
    },
    async signIn(loginId, password) {
      if (!loginId || !password) throw new Error("아이디와 비밀번호를 넣어 주세요.");
      const { error } = await sb.auth.signInWithPassword({ email: toEmail(loginId), password });
      if (error) throw new Error("아이디 또는 비밀번호가 맞지 않아요.");
      return { loginId: loginId.trim().toLowerCase() };
    },
    async signOut() { roleCache = { id: null, role: "student" }; await sb.auth.signOut(); },

    async loadHome() {
      // 한 번에 1,000줄까지만 오므로 끝까지 나눠 받는다 (편이 늘면 장면이 1,000개를 넘음)
      const all = async (make) => {
        const rows = [];
        for (let from = 0; ; from += 1000) {
          const { data, error } = await make().range(from, from + 999);
          if (error) return { data: null, error };
          rows.push(...data);
          if (data.length < 1000) return { data: rows, error: null };
        }
      };
      const { data: sess } = await sb.auth.getSession();
      const uid = sess.session?.user?.id;
      const [prof, sched, prog, scs, dones, mine] = await Promise.all([
        sb.from("profiles").select("login_id, access_until, grade, classes(name, start_date, end_date, open_all)").eq("user_id", uid).maybeSingle(),
        sb.from("class_episodes").select("opens_on, episodes(id, unit, part, title, duration, sort, cbt_url)"),
        sb.from("episode_progress").select("episode_id, resume_at, max_reached, completed_at, last_watched_at"),
        all(() => sb.from("scenes").select("episode_id").order("episode_id").order("n")),
        all(() => sb.from("scene_progress").select("episode_id").eq("done", true).order("episode_id").order("n")),
        sb.from("student_episodes").select("episode_id, opens_on"),
      ]);
      fail(prof.error || sched.error || prog.error || scs.error || dones.error, "정보를 불러오지 못했어요.");
      const myDate = Object.fromEntries((mine.data || []).map((r) => [r.episode_id, r.opens_on]));
      const countBy = (rows) => (rows || []).reduce((m, r) => ((m[r.episode_id] = (m[r.episode_id] || 0) + 1), m), {});
      const sceneCount = countBy(scs.data);
      const doneCount = countBy(dones.data);
      const p = prof.data || {};
      const until = p.access_until || (p.classes?.end_date ? addDays(p.classes.end_date, 60) : null);
      const today = kstToday();
      const progBy = Object.fromEntries((prog.data || []).map((r) => [r.episode_id, {
        resumeAt: Number(r.resume_at), maxReached: Number(r.max_reached), completedAt: r.completed_at, lastWatchedAt: r.last_watched_at,
      }]));
      const episodes = (sched.data || [])
        .filter((r) => r.episodes)
        .map((r) => ({
          id: r.episodes.id, unit: r.episodes.unit, part: r.episodes.part, title: r.episodes.title,
          duration: Number(r.episodes.duration), sort: r.episodes.sort, cbtUrl: r.episodes.cbt_url,
          opensOn: myDate[r.episodes.id] || r.opens_on, state: progBy[r.episodes.id] || null,
          sceneCount: sceneCount[r.episodes.id] || 0, doneCount: doneCount[r.episodes.id] || 0,
        }))
        .map((e) => ({ ...e, isOpen: !!e.opensOn && e.opensOn <= today }))
        .sort((a, b) => a.sort - b.sort);
      return { me: { loginId: p.login_id, grade: p.grade === 1 ? 1 : 2, className: p.classes?.name || "", daysLeft: daysLeft(until), startDate: p.classes?.start_date || null,
        endDate: p.classes?.end_date || null, openAll: !!p.classes?.open_all }, episodes };
    },

    async loadEpisode(id) {
      const [ep, sc, st] = await Promise.all([
        sb.from("episodes").select("id, unit, part, title, duration, sort, cbt_url").eq("id", id).maybeSingle(),
        sb.from("scenes").select("n, start_sec, dur, title, quiz, thumb").eq("episode_id", id).order("n"),
        sb.rpc("episode_state", { p_episode: id }),
      ]);
      fail(ep.error || sc.error || st.error, "영상 정보를 불러오지 못했어요.");
      if (!ep.data || !sc.data?.length) throw new Error("아직 열리지 않은 영상이에요.");
      const scenes = sc.data.map((s) => ({
        n: s.n, start: Number(s.start_sec), dur: Number(s.dur), title: s.title, quiz: s.quiz, thumb: s.thumb, thumbUrl: "",
      }));
      const paths = scenes.filter((s) => s.thumb).map((s) => s.thumb);
      if (paths.length) {
        const { data: signed } = await sb.storage.from("thumbs").createSignedUrls(paths, 3600);
        const byPath = Object.fromEntries((signed || []).filter((x) => x.signedUrl).map((x) => [x.path, x.signedUrl]));
        scenes.forEach((s) => { if (s.thumb) s.thumbUrl = byPath[s.thumb] || ""; });
      }
      const e = ep.data;
      return {
        episode: { id: e.id, unit: e.unit, part: e.part, title: e.title, duration: Number(e.duration), cbtUrl: e.cbt_url },
        scenes,
        state: normalizeState(st.data),
      };
    },

    async saveProgress(id, position, ranges) {
      const { data, error } = await sb.rpc("save_progress", { p_episode: id, p_position: position, p_ranges: ranges });
      fail(error, "기록을 저장하지 못했어요.");
      return normalizeState(data);
    },

    async videoUrl(id) {
      const { data, error } = await sb.functions.invoke("video-token", { body: { episode: id } });
      if (error || !data?.url) {
        console.error(error);
        throw new Error("영상을 열지 못했어요. 잠시 뒤 다시 시도해 주세요.");
      }
      return data;
    },

    // ── 문제 풀이 ──
    quizOverview: () => rpc("quiz_overview", {}, "문제 정보를 불러오지 못했어요."),
    async quizGet(id) {
      const g = await rpc("quiz_get", { ep: id }, "문제를 불러오지 못했어요.");
      if (g?.questions) await signQuizImages(g.questions);
      return g;
    },
    async quizWrong() {
      return signQuizImages((await rpc("quiz_wrong", {}, "틀린 문제를 불러오지 못했어요.")) || []);
    },
    quizAnswer: (qid, choice) => rpc("quiz_answer", { qid, choice }, "답을 저장하지 못했어요. 다시 눌러 주세요."),

    // ── 관리자 ──
    adminClasses: () => rpc("admin_classes", {}, "반 목록을 불러오지 못했어요."),
    adminSaveClass: ({ id, name, start, days, perDay, openAll }) =>
      rpc("admin_save_class", { p_id: id, p_name: name, p_start: start, p_days: Number(days), p_per_day: Number(perDay), p_open_all: !!openAll }, "반을 저장하지 못했어요."),
    adminBoard: (cls) => rpc("admin_board", { p_class: cls }, "현황을 불러오지 못했어요."),
    adminShift: (userId, mode) => rpc("admin_shift", { p_user: userId, p_mode: mode }, "바꾸지 못했어요."),
    adminExtend: (userId) => rpc("admin_extend", { p_user: userId, p_days: 30 }, "기간을 늘리지 못했어요."),
    adminSetNames: (names) => rpc("admin_set_names", { p_names: names }, "이름을 저장하지 못했어요."),
    adminSetGrades: (grades) => rpc("admin_set_grades", { p_grades: grades }, "급수를 저장하지 못했어요."),
    adminSettings: () => rpc("admin_settings", {}, "설정을 불러오지 못했어요."),
    adminSaveSettings: ({ cbtSite = null, cbtCode = null, accessDays = null, accessDaysG1 = null }) =>
      rpc("admin_save_settings", { p_cbt_site: cbtSite, p_cbt_code: cbtCode, p_access_days: accessDays == null ? null : Number(accessDays), p_access_days_g1: accessDaysG1 == null ? null : Number(accessDaysG1) }, "설정을 저장하지 못했어요."),
    async adminCreateAccounts(classId, count) {
      const { data, error } = await sb.functions.invoke("admin-users", { body: { action: "create", classId, count } });
      if (error || !Array.isArray(data?.accounts)) { console.error(error, data); throw new Error(data?.error || "계정을 만들지 못했어요."); }
      return data.accounts;
    },
    async adminResetPassword(userId) {
      const { data, error } = await sb.functions.invoke("admin-users", { body: { action: "reset", userId } });
      if (error || !data?.password) { console.error(error, data); throw new Error(data?.error || "비밀번호를 바꾸지 못했어요."); }
      return data.password;
    },
    async adminDeleteStudent(userId, loginId) {
      const { data, error } = await sb.functions.invoke("admin-users", { body: { action: "delete", userId, loginId } });
      if (error || !data?.deleted) { console.error(error, data); throw new Error(data?.error || "계정을 지우지 못했어요."); }
    },
  };
}

function normalizeState(s) {
  if (!s) return emptyState();
  const scenes = {};
  for (const [n, v] of Object.entries(s.scenes || {})) {
    scenes[n] = { ranges: (v.ranges || []).map((r) => [Number(r[0]), Number(r[1])]), done: !!v.done };
  }
  return { resumeAt: Number(s.resumeAt) || 0, maxReached: Number(s.maxReached) || 0, completedAt: s.completedAt || null, scenes };
}
