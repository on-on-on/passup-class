// 과목 › 섹션 › 강 목차. 강 번호는 과목 안에서 이 순서대로 1, 2, 3…
// 순서 = 영상 속 '지난 편/다음 편' 말과 같은 순서 (바꾸면 영상 연결 말이 어긋남)
// id = 영상(episodes.id). 아직 안 올린 강은 title로 '준비 중' 줄을 보여 줌
export const CURRICULUM = [
  { no: 1, name: "컴퓨터 일반", sections: [
    { name: "컴퓨터 시작하기", lectures: [["C05-1", "컴퓨터의 원리·분류"]] },
    { name: "Windows 사용", lectures: [["C01", "Windows 기본"], ["C02", "파일 탐색기·휴지통"], ["C03", "보조프로그램·인쇄"], ["C04", "Windows 설정"]] },
    { name: "컴퓨터 구조", lectures: [["C06-1", "CPU"], ["C06-2", "기억장치"], ["C07", "입출력장치"], ["C05-2", "자료 표현"]] },
    { name: "PC 관리·소프트웨어", lectures: [["C09", "PC 관리"], ["C08", "소프트웨어·운영체제"]] },
    { name: "인터넷·네트워크", lectures: [["C10-1", "인터넷 주소"], ["C10-2", "프로토콜·인터넷 서비스"], ["C10-3", "통신망·네트워크 장비"]] },
    { name: "최신 기술 용어", lectures: [["C11-1", "최신 ICT 용어"], ["C11-2", "멀티미디어 용어"], ["C12", "AI 기초"]] },
    { name: "정보 보안·윤리", lectures: [["C14-1", "컴퓨터 범죄·바이러스"], ["C14-2", "보안 위협·암호화"], ["C13", "정보 윤리"]] },
    { name: "총정리", lectures: [["S1-SUM", "1과목 요약"]] },
  ] },
  { no: 2, name: "스프레드시트 일반", sections: [] },
];

// id → { subject, subjectName, no(강 번호), section }
export const LECTURE = {};
for (const s of CURRICULUM) {
  let no = 0;
  for (const sec of s.sections) for (const [id] of sec.lectures) LECTURE[id] = { subject: s.no, subjectName: s.name, no: ++no, section: sec.name };
}
export const lecLabel = (id) => (LECTURE[id] ? `${LECTURE[id].no}강` : "");
export const lecFull = (id) => (LECTURE[id] ? `${LECTURE[id].subject}과목 ${LECTURE[id].no}강` : "");
