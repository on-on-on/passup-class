// PASS UP 강의실 설정. 공개돼도 되는 값만 여기에 둔다.
// 비밀 키(service_role, Bunny 토큰 키)는 절대 여기에 넣지 않는다 → Supabase 비밀 저장소(Secrets)에.
window.PASSUP_CONFIG = {
  // true = 연습 모드 (서버·영상 없이 화면 흐름만 확인). 키를 넣은 뒤 false 로 바꾼다.
  PRACTICE: true,

  // Supabase > Project Settings > API (또는 Data API) 에서 복사
  SUPABASE_URL: "",       // 예: https://abcdefgh.supabase.co
  SUPABASE_ANON_KEY: "",  // anon public 키 (또는 publishable 키)

  // 아이디를 로그인용 이메일로 바꿀 때 붙이는 가짜 도메인 (메일은 보내지 않음)
  LOGIN_EMAIL_DOMAIN: "passup-class.local",

  // 아래 탭 '문제 풀기'와 완료 화면 버튼이 갈 CBT 주소 (편마다 따로 정하면 그 값이 우선)
  CBT_URL: "",
};
