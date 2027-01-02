// 배포 순서 ① 코드 커밋 ② node scripts/write-build-info.mjs ③ 스탬프 파일 커밋
// ④ npm run build:server && npm --prefix web run build ⑤ npm run verify:build-id ⑥ wrangler deploy
import { readFileSync } from "node:fs";

const read = path => readFileSync(path, "utf8");
const stamp = path => read(path).match(/GENERATED_BUILD_SHA\s*=\s*"([0-9a-f]{4,64})"/i)?.[1];
try {
  const sha = stamp("src/generated-build-info.ts");
  const entry = read("dist-web/index.html").match(/<script\b[^>]*\bsrc=["']\/?(assets\/index-[\w-]+\.js)["']/)?.[1];
  if (!sha || sha !== stamp("dist/generated-build-info.js") || !entry ||
      !read("dist-web/" + entry).includes(JSON.stringify(sha))) {
    throw new Error("빌드 식별자 불일치");
  }
  console.log("서버와 웹 빌드 일치", sha);
} catch {
  console.error("빌드 파일이 없거나 식별자가 다릅니다. node scripts/write-build-info.mjs → npm run build:server → npm --prefix web run build 순서로 다시 빌드하세요.");
  process.exit(1);
}
