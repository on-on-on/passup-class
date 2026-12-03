// 서버와 주고받는 부분. 화면 코드는 이 함수들만 쓴다.
// config.js 의 PRACTICE 스위치 하나로 '연습 모드(서버 없이 화면 확인)'와 'Supabase' 가 바뀐다.
//
//   signIn(아이디, 비번) · signOut() · currentUser()
//   loadHome()        → { me, episodes(편별 sceneCount·doneCount 포함) }
//   loadEpisode(id)   → { episode, scenes, state }
//   saveProgress(id, 위치초, 새구간들) → state
//   videoUrl(id)      → { url, expires } | null(연습 모드)

import { applyRanges } from "./progress.js";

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

export async function createApi(cfg) {
  return cfg.PRACTICE ? practiceApi() : supabaseApi(cfg);
}

// 연습 데이터는 연습 모드일 때만 불러온다 → 실제 모드에선 요청하지 않으므로 GitHub에서 지워도 됨

// ───────────── 연습 모드 ─────────────
async function practiceApi() {
  const { PRACTICE_DATA } = await import("./practice-data.js");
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
      const db = load(); db.user = { loginId }; save(db);
      return db.user;
    },
    async signOut() { const db = load(); delete db.user; save(db); },
    async loadHome() {
      const db = load();
      return {
        me: { loginId: db.user?.loginId, className: "연습 반", daysLeft: null },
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

  return {
    practice: false,
    async currentUser() {
      const { data } = await sb.auth.getSession();
      const email = data.session?.user?.email;
      return email ? { loginId: email.split("@")[0] } : null;
    },
    async signIn(loginId, password) {
      if (!loginId || !password) throw new Error("아이디와 비밀번호를 넣어 주세요.");
      const { error } = await sb.auth.signInWithPassword({ email: toEmail(loginId), password });
      if (error) throw new Error("아이디 또는 비밀번호가 맞지 않아요.");
      return { loginId: loginId.trim().toLowerCase() };
    },
    async signOut() { await sb.auth.signOut(); },

    async loadHome() {
      const [prof, sched, prog, scs, dones] = await Promise.all([
        sb.from("profiles").select("login_id, access_until, classes(name, end_date)").maybeSingle(),
        sb.from("class_episodes").select("opens_on, episodes(id, unit, part, title, duration, sort, cbt_url)"),
        sb.from("episode_progress").select("episode_id, resume_at, max_reached, completed_at, last_watched_at"),
        sb.from("scenes").select("episode_id").limit(5000),
        sb.from("scene_progress").select("episode_id").eq("done", true).limit(5000),
      ]);
      fail(prof.error || sched.error || prog.error || scs.error || dones.error, "정보를 불러오지 못했어요.");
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
          opensOn: r.opens_on, isOpen: !!r.opens_on && r.opens_on <= today, state: progBy[r.episodes.id] || null,
          sceneCount: sceneCount[r.episodes.id] || 0, doneCount: doneCount[r.episodes.id] || 0,
        }))
        .sort((a, b) => a.sort - b.sort);
      return { me: { loginId: p.login_id, className: p.classes?.name || "", daysLeft: daysLeft(until) }, episodes };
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
