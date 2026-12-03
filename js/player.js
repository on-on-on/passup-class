// 재생기 두 가지, 같은 사용법:
//   on(이름, 함수) · play() · pause() · seek(초) · setRate(배속) · destroy()
//   이벤트: ready(길이) · time(초) · play · pause · ended · blocked(자동재생 막힘) · error(사유)
// Bunny 재생기는 자체 조작 막대를 숨길 수 없어서, 사이트가 위에 투명 막을 덮고 아래 조작판으로 가린다.

function emitter() {
  const map = {};
  return {
    on(name, fn) { (map[name] ||= []).push(fn); },
    emit(name, ...args) { (map[name] || []).forEach((fn) => fn(...args)); },
  };
}

const PLAYERJS_SRC = "https://assets.mediadelivery.net/playerjs/playerjs-latest.min.js";
let playerjsLoading;
function loadPlayerJs() {
  if (window.playerjs) return Promise.resolve();
  playerjsLoading ||= new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = PLAYERJS_SRC;
    s.onload = ok;
    s.onerror = () => fail(new Error("playerjs"));
    document.head.appendChild(s);
  });
  return playerjsLoading;
}

export async function createBunnyPlayer(host, url) {
  const ev = emitter();
  await loadPlayerJs();

  const iframe = document.createElement("iframe");
  iframe.className = "video-frame";
  iframe.title = "강의 영상";
  iframe.src = url;
  // 전체화면·PIP 권한을 주지 않는다 → 재생기 자체 전체화면으로 워터마크가 빠지는 일 없음
  iframe.setAttribute("allow", "autoplay; encrypted-media");
  iframe.setAttribute("referrerpolicy", "strict-origin-when-cross-origin");
  host.appendChild(iframe);

  const p = new window.playerjs.Player(iframe);
  let playing = false;
  let readyTimer = setTimeout(() => ev.emit("error", "timeout"), 20000);
  let playWatch = null;

  p.on("ready", () => {
    clearTimeout(readyTimer);
    p.on("timeupdate", (d) => ev.emit("time", Number(d?.seconds) || 0));
    p.on("play", () => { playing = true; clearTimeout(playWatch); ev.emit("play"); });
    p.on("pause", () => { playing = false; ev.emit("pause"); });
    p.on("ended", () => { playing = false; ev.emit("ended"); });
    p.on("error", (d) => {
      if (d && d.code === 5) ev.emit("blocked");
      else if (d && d.code) { /* 잘못된 명령: 무시 */ }
      else ev.emit("error", "media");
    });
    p.getDuration((dur) => ev.emit("ready", Number(dur) || 0));
  });

  return {
    on: ev.on,
    play() {
      p.play();
      clearTimeout(playWatch);
      // 아이폰 등에서 사이트 버튼으로는 재생이 안 열릴 때 → 재생기 화면을 직접 한 번 눌러야 함
      playWatch = setTimeout(() => { if (!playing) ev.emit("blocked"); }, 1800);
    },
    pause() { p.pause(); },
    seek(t) { p.setCurrentTime(t); },
    setRate(r) {
      if (p.supports("method", "setPlaybackRate")) p.setPlaybackRate(r);
      else p.send({ method: "setPlaybackRate", value: r });
    },
    get playing() { return playing; },
    destroy() {
      clearTimeout(readyTimer); clearTimeout(playWatch);
      try { p.off("timeupdate"); } catch { /* 이미 닫힘 */ }
      iframe.remove();
    },
  };
}

// 연습 모드: 서버·영상 없이 화면 흐름만 확인하는 가짜 재생기 (시간만 흐름)
export function createPracticePlayer(host, duration, scenes, sceneAt) {
  const ev = emitter();
  const stage = document.createElement("div");
  stage.className = "practice-stage";
  host.appendChild(stage);

  let t = 0, rate = 1, playing = false, timer = null, last = 0;
  const draw = () => {
    const sc = sceneAt(scenes, t);
    stage.innerHTML = `<div class="practice-no">${sc.quiz ? "문제" : String(sc.n).padStart(2, "0")}</div><div class="practice-cap">연습 모드 · 영상 자리</div>`;
  };
  const tick = () => {
    const now = performance.now();
    t = Math.min(duration, t + ((now - last) / 1000) * rate);
    last = now;
    draw();
    ev.emit("time", t);
    if (t >= duration) { stop(); ev.emit("ended"); }
  };
  const stop = () => { clearInterval(timer); timer = null; if (playing) { playing = false; ev.emit("pause"); } };
  draw();
  setTimeout(() => ev.emit("ready", duration), 50);

  return {
    on: ev.on,
    play() {
      if (playing) return;
      if (t >= duration) t = 0;
      playing = true; last = performance.now();
      timer = setInterval(tick, 250);
      ev.emit("play");
    },
    pause: stop,
    seek(x) { t = Math.max(0, Math.min(duration, x)); draw(); ev.emit("time", t); },
    setRate(r) { rate = r; },
    get playing() { return playing; },
    destroy() { clearInterval(timer); stage.remove(); },
  };
}
