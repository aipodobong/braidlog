import { readFileSync, writeFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { getEncoding } from "js-tiktoken";

const encoding = getEncoding("cl100k_base");
export const tokens = text => encoding.encode(text).length;
const sum = values => values.reduce((a, b) => a + b, 0);
const round = x => Math.round(x * 100) / 100;
const savings = (cost, base) => round(100 * (1 - cost / base));

export function aggregate(runs, baseline) {
  const input = sum(runs.map(r => r.tokens));
  const recall = 100 * runs.filter(r => r.hit).length / runs.length;
  return { tokens: input, calls: sum(runs.map(r => r.calls)), recall,
    saved: baseline ? savings(input, baseline.tokens) : 0, drop: (baseline?.recall ?? recall) - recall };
}

const sql = readFileSync(new URL("../migrations/0001_init.sql", import.meta.url), "utf8");
const names = ["기억", "다국어", "기술", "협업", "위키", "복구"];
const categories = ["일기", "업무", "결정", "아이디어"];
const background = [
  "퇴근길에 강가를 걸으며 이번 주 수면과 집중 시간을 돌아봤다. 아침 산책을 다시 시작했다.",
  "팀 회의에서 지난주 고객 요청을 분류하고 데이터 이전 일정과 담당자를 확인했다.",
  "파일럿 결과를 검토했다. 비용과 응답 시간을 비교해 도입 조건을 정리했다.",
  "독서 노트를 지도처럼 연결하고 친구와 관심 주제를 교환하는 화면을 그렸다.",
];
const languages = [
  ["서울 전시 준비", "금요일에 공간을 답사하고 조명과 입장 동선을 확인한다.", "개장"],
  ["Portland workshop", "Review the venue, access routes and lighting with local volunteers.", "Opening"],
  ["京都の企画展", "会場を下見して照明の配置と来場者の順路を確認する。", "開場"],
  ["成都读书会", "提前检查会场照明和入口，安排志愿者接待来宾。", "开场"],
];
function fixture(kind, i, quick) {
  const key = "REF" + String(100000 + i);
  const group = i % 4;
  const [topic, text, event] = kind === 1 ? languages[group] :
    [ [categories[group], "", "서비스 명세", "공동 검토", "운영 지침", "복구 계획"][kind],
      [background[group], "", "배포 전에 다음 조회 경로와 재시도 조건을 검증한다.", "검토자가 변경 내역과 미해결 항목을 점검했다.",
        "각 지점의 점검 기록은 분기마다 검토하며 교대 시 담당자가 인수인계한다.", "장애 후 백업과 수정본의 차이를 확인했다."][kind],
      ["실행", "", "출시", "승인", "점검", "재개"][kind] ];
  const section = kind === 1 ? event : "일정";
  const evidence = event + " 2027-" + String(1 + i % 12).padStart(2, "0") + "-" + String(1 + i % 27).padStart(2, "0") + " " + (9 + i % 10) + ":30";
  const title = key + " " + topic;
  const technical = kind === 2 ? "\n\n" + Array.from({ length: quick ? 2 : 22 }, (_, j) =>
    "### GET /records/" + j + "\n\n~~~ts\nconst record = await read(" + j + ");\nreturn record?.updatedAt;\n~~~\n\n| HTTP | Action |\n| --- | --- |\n| 304 | reuse cache |\n| 503 | retry later |").join("\n\n") : "";
  const tail = kind === 1 ? text : ["관찰 기록을 날짜별로 보관한다.", "완료 후 다음 작업을 정한다.", "오류가 나면 기록을 남긴다.", "담당자와 다음 회의에서 다시 확인한다."][group];
  const body = ["# " + title, text, "## " + section, "결정: " + evidence,
    "## " + (kind === 1 ? "Notes" : "참고"), tail + technical].join("\n\n");
  return { key, title, section, evidence, body, question: key + "의 " + event + " 일시는?" };
}

async function dataset(app, storage, credentials, kind, count, quick) {
  const request = async (path, method = "GET", data, who = 0, extra = {}, expected) => {
    const res = await app.request("/api/v1/" + path, { method, headers: {
      Authorization: "Bearer " + credentials[who], "Content-Type": "application/json", ...extra,
    }, body: JSON.stringify(data) });
    if (expected ? res.status !== expected : !res.ok) throw Error(method + " " + path + " HTTP " + res.status);
    return res;
  };
  const ingest = async (content, extra = {}, actor = 0) =>
    (await (await request("ingest", "POST", { content, ...extra }, actor)).json()).id;
  const notes = [];
  const selected = quick ? [0, 1] : [0, Math.floor(count / 4 / 4) * 4 + 1, Math.floor(count / 8) * 4 + 2, count - 1];
  for (let i = 0; i < count; i++) {
    const note = fixture(kind, i, quick);
    const target = selected.includes(i);
    const old = target ? note.body.replace(note.evidence, "TBD") : note.body;
    const id = await ingest(old, { pinned: target }, kind === 3 ? i % 3 : 0);
    notes.push({ ...note, id, path: "pages/" + id });
  }
  const tasks = selected.map(i => notes[i]);
  const groups = [];
  for (let i = 0; i < count; i += 50) {
    const group = notes.slice(i, i + 50);
    groups.push("## " + group[0].key + " - " + group.at(-1).key + "\n\n" +
      group.map(n => "- [" + n.title + "](/pages/" + n.id + ")").join("\n"));
  }
  const index = "pages/" + await ingest("# 📚 LLM 위키 인덱스\n\n" + groups.join("\n\n"));
  if (kind === 5) {
    const deleted = await ingest("# 폐기한 초안\n\n잘못된 복구 일정");
    await request("pages/" + deleted, "DELETE");
  }
  const read = async path => (await request(path)).text();
  let initial = 0;
  for (const task of tasks) {
    initial += tokens(await read(task.path));
    await request(task.path, "PUT", { content_md: task.body, expected_version: 1 }, kind === 3 ? 1 : 0);
    if (kind === 3) await request(task.path + "/comments", "POST", { content: "일정을 확인했습니다." }, 2);
  }
  if (kind === 5) {
    await request(tasks[0].path, "PUT", { expected_version: 1, content_md: "stale" }, 1, {}, 409);
    await storage.execute("DELETE FROM memo_snapshots WHERE memo_id = ?", [tasks[0].id]);
  }
  const check = await request(tasks[0].path);
  const tag = check.headers.get("etag");
  if (!tag) throw Error("Missing ETag");
  const unchanged = await request(tasks[0].path, "GET", undefined, 0, { "If-None-Match": tag }, 304);
  const bytes304 = (await unchanged.arrayBuffer()).byteLength;
  // Reuse one identical full scan for each independent question (no cross-question discount).
  const scan = { calls: 0, tokens: 0 };
  const hits = new Set();
  for (const path of [...notes.map(n => n.path), index]) {
    const body = await read(path);
    scan.calls++;
    scan.tokens += tokens(body);
    for (const t of tasks) if (body.includes(t.evidence)) hits.add(t);
  }
  const baseline = aggregate(tasks.map(t => ({ ...scan, hit: hits.has(t) })));
  const strategies = { full: baseline };
  const transport = [];
  for (const strategy of ["search", "wiki", "select", "delta", "pack", "json", "toon"]) {
    const runs = [];
    for (const t of tasks) {
      const bodies = [];
      async function get(path) {
        const body = await read(path);
        bodies.push(body);
        return body;
      }
      if (strategy === "search") {
        const results = JSON.parse(await get("query?q=" + t.key + "&limit=5"));
        const match = results.items.find(n => n.title.includes(t.key));
        if (match) await get("pages/" + match.id);
      } else if (strategy === "wiki") {
        const outline = JSON.parse(await get(index + "?view=outline"));
        const heading = outline.headings.find(h => {
          const [first, last] = h.text.split(" - ");
          return first <= t.key && t.key <= last;
        });
        if (heading) {
          const page = JSON.parse(await get(index + "?section=" + encodeURIComponent(heading.text)));
          const id = page.content_md.split("\n").find(line => line.includes("[" + t.key + " "))?.match(/\/pages\/([a-f0-9-]+)/)?.[1];
          if (id) await get("pages/" + id + "?section=" + encodeURIComponent(t.section));
        }
      } else if (strategy === "select") {
        const status = JSON.parse(await get(t.path + "?view=status"));
        const outline = JSON.parse(await get(t.path + "?view=outline"));
        if (status.version === outline.version && outline.headings.some(h => h.text === t.section))
          await get(t.path + "?section=" + encodeURIComponent(t.section));
      } else if (strategy === "delta") await get(t.path + "?since_version=1");
      else if (strategy === "pack") await get("context-pack");
      else {
        const body = await get(t.path + "?format=" + strategy);
        transport.push({ key: t.key, format: strategy, tokens: tokens(body), hit: body.includes(t.evidence) });
      }
      runs.push({ calls: bodies.length, tokens: sum(bodies.map(tokens)), hit: bodies.some(body => body.includes(t.evidence)) });
    }
    strategies[strategy] = aggregate(runs, baseline);
  }
  return { name: names[kind], count, tasks: tasks.map(({ question, section, evidence }) => ({ question, section, evidence })),
    strategies, bytes304, initial, repeatSaved: savings(strategies.delta.tokens, strategies.json.tokens),
    toonSaved: savings(strategies.toon.tokens, strategies.json.tokens), transport };
}

export async function runBench({ createBraidlogApp, NodeSqliteAdapter, quick = false, wiki = 1000 }) {
  const credentials = Array.from({ length: 3 }, () => randomUUID());
  const bootstrapTokens = Object.fromEntries(credentials.map((key, i) => [key, { agentId: "agent" + i, role: "write" }]));
  const results = [];
  const original = globalThis.Date;
  const uuid = crypto.randomUUID;
  let counter = 0;
  try {
    // Only fixture IDs and timestamps are seeded. Credentials never enter the report.
    globalThis.Date = class extends original {
      constructor(...args) { super(...(args.length ? args : [Date.now()])); }
      static now() { return 1798848000000 + counter * 1000; }
    };
    crypto.randomUUID = () => {
      const hex = createHash("sha256").update("braidlog-" + ++counter).digest("hex");
      return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-4" + hex.slice(13, 16) + "-a" + hex.slice(17, 20) + "-" + hex.slice(20, 32);
    };
    for (const [kind, count] of [48, 40, 10, 16, wiki, 12].entries()) {
      const storage = new NodeSqliteAdapter(":memory:", sql);
      try {
        const app = createBraidlogApp({ storage, bootstrapTokens, buildSha: "benchmark" });
        results.push(await dataset(app, storage, credentials, kind, quick ? 4 : count, quick));
      } finally { storage.close(); }
    }
  } finally {
    globalThis.Date = original;
    crypto.randomUUID = uuid;
  }
  return results;
}

if (import.meta.main) {
  const quick = process.argv.includes("--quick");
  const wiki = Number(process.argv.find(a => a.startsWith("--wiki="))?.split("=")[1] ?? 1000);
  if (![1000, 10000].includes(wiki)) throw Error("--wiki=1000|10000");
  const log = console.log;
  console.log = (...args) => { if (!String(args[0]).startsWith('{"evt":"write.timing"')) log(...args); };
  const results = await runBench({ quick, wiki, ...await import("../dist/app.js"), ...await import("../dist/storage/sqlite-adapter.js") });
  console.log = log;
  const rows = results.flatMap(r => Object.entries(r.strategies).map(([strategy, values]) => ({ name: r.name, strategy, ...values })));
  console.table(rows);
  if (!quick) {
    const path = new URL("../docs/bench-token-savings-20270102", import.meta.url);
    writeFileSync(new URL(path.href + ".json"), JSON.stringify(results, null, 2) + "\n");
    writeFileSync(new URL(path.href + ".md"), report(results, rows));
  }
}

function report(results, rows) {
  const table = (titles, data) => [
    titles.join(" | "), titles.map(() => "---").join(" | "), ...data.map(row => row.join(" | ")),
  ].join("\n");
  const minimum = key => Math.min(...results.map(r => r.strategies[key].saved));
  const recall = Math.min(...rows.map(r => r.recall));
  const drop = Math.max(...rows.map(r => r.drop));
  return [
    "# Braidlog 입력 토큰 벤치마크 · 2027-01-02",
    "로컬 SQLite에서 실제 API 응답 본문만 cl100k_base 기준으로 세었다. 모델·토크나이저에 따라 달라지며 Notion 실측 비교가 아니다. 요청, 시스템 프롬프트, 출력 토큰은 제외했다.",
    "재현 명령은 `npm run build:server && node scripts/bench-token-savings.mjs`이다. Node 26에서 실행했다. --quick은 결과 파일을 덮어쓰지 않는다. --wiki=10000은 위키 규모를 늘린다.",
    "## P2-2 목표와 결과",
    "전체 읽기 대비 절감은 여섯 데이터셋 중 최솟값으로 판정했다. 회수율은 모든 전략 중 최저치다. 정답 근거 문자열이 하나 이상의 응답에 포함되면 회수로 센다. 모델 답변을 채점하지 않아 실제 정답률 하락은 알 수 없다.",
    table(["지표", "목표", "실측", "판정"], [
      ["반복 작업 증분 읽기", "≥80%", minimum("delta") + "%", minimum("delta") >= 80 ? "달성" : "미달"],
      ["위키 우선", "≥60%", minimum("wiki") + "%", minimum("wiki") >= 60 ? "달성" : "미달"],
      ["근거 회수율", "≥95%", recall + "%", recall >= 95 ? "달성" : "미달"],
      ["근거 회수율 하락 (대리 지표)", "≤2%p", drop + "%p", drop <= 2 ? "달성" : "미달"],
      ["정답률 하락", "≤2%p", "미측정", "판정 보류"],
    ]),
    "## 평가 방법",
    "데이터셋마다 독립 질문 네 건의 합계다. 질문과 근거는 동봉한 JSON에 있다. full은 인덱스 한 건을 포함한 모든 활성 노트의 본문을 읽는다. 동일 응답은 한 번 측정해 질문마다 합산했다. search는 참조 번호 검색 후 제목이 맞는 문서를 읽고 wiki는 인덱스 개요에서 번호 범위를 찾아 해당 목록과 대상 문서의 일정 섹션만 읽는다.",
    "select는 대상 ID를 알고 status, outline, section을 읽는다. pack은 질문 대상 네 건이 고정된 세션에서 context_pack을 읽는다. json과 toon은 동일한 대상 문서 전체를 같은 버전에서 읽는다. delta는 첫 읽기 후 일정 한 줄을 변경하고 since_version=1로 읽은 비용이다. 초기 읽기와 쓰기는 아래 표의 절감률에서 제외했다.",
    "협업은 세 에이전트의 생성·수정·댓글을 포함한다. 복구는 폐기 문서 삭제와 오래된 버전의 PUT 충돌(409)을 재현하고 질문 하나의 스냅샷을 제거했다. 질문은 현재 일정에 한정했다. 고정된 참조 번호와 제목을 쓰므로 자연어 검색이나 임의의 장기기억 회수 성능으로 일반화하기 어렵다.",
    table(["자료", "전략", "입력 토큰", "절감 %", "호출", "회수 %", "회수 하락 %p"],
      rows.map(r => [r.name, r.strategy, r.tokens, r.saved, r.calls, r.recall, r.drop])),
    "## 같은 문서만 다시 읽는 경우",
    "증분과 TOON 절감률은 각각 변경 후 같은 문서를 JSON 전체로 재조회한 비용을 기준으로 했다. 각 자료에서 첫 대상 문서에 대해 ETag 조건부 요청을 따로 한 번 검증했다.",
    table(["자료", "노트 수", "최초 전체", "변경 후 전체", "변경 후 증분", "증분 절감 %", "TOON 절감 %", "304 바이트"],
      results.map(r => [r.name, r.count, r.initial, r.strategies.json.tokens, r.strategies.delta.tokens, r.repeatSaved, r.toonSaved, r.bytes304])),
    "",
  ].join("\n\n");
}
