/**
 * 새로 설치한 직후(데이터가 하나도 없는 DB)에 모든 화면이 열리는지 본다.
 * smoke-sweep 은 시드가 가득 찬 DB 를 돈다 — 새 지점은 회원·회차·요금표가 0 인 상태에서 시작하고, 거기서 깨지는 화면은 그 순회로는 안 보인다.
 *
 *   pnpm db:reset:e2e
 *   DATABASE_URL=postgres://byeolha_app:byeolha_app@localhost:5432/byeolha_e2e pnpm exec next dev -p 3230
 *   node scripts/fresh-install-sweep.mjs [--base http://localhost:3230] [--no-branch]
 *
 * --no-branch: 본사 계정만 있고 지점이 없는 DB(예전 처음 설정이 허용하던 상태)에서 시작한다.
 *   그 상태로는 아무도 로그인할 수 없으므로 '첫 지점 만들기' 화면으로 복구되는지를 먼저 확인한다.
 *   DB 에 본사 계정을 직접 넣으므로 DATABASE_URL(기본 byeolha_e2e)이 그 서버의 DB 와 같아야 한다.
 */
import { chromium } from "@playwright/test";
import bcrypt from "bcryptjs";
import postgres from "postgres";

const arg = (k) => (process.argv.includes(k) ? process.argv[process.argv.indexOf(k) + 1] : undefined);
const base = arg("--base") ?? "http://localhost:3230";
const noBranch = process.argv.includes("--no-branch");
// 버려지는 로컬 시험 DB 전용 값
const HQ = { id: "hq", pw: "FreshSweep1234" };
const MGR = { id: "freshmgr", pw: "FreshSweep5678" };

const ROUTES = [
  "/", "/hq", "/members", "/members/new", "/members/import",
  "/counsel/weekly", "/counsel/schedule", "/counsel/focus", "/counsel/entry",
  "/mock-exams", "/rounding", "/rounding/history", "/daily-checks",
  "/meals", "/meals/daily", "/meals/settlement", "/meals/settings",
  "/worklog", "/worklog/daily", "/worklog/monthly", "/worklog/settings",
  "/payments", "/reports", "/search", "/handover", "/issues", "/issues/new", "/alimtalk", "/alimtalk/history", "/notifications",
  "/settings/branch", "/settings/branches", "/settings/users", "/settings/seats",
  "/settings/fees", "/settings/penalty-rules", "/settings/board-items",
  "/settings/custom-fields", "/settings/alimtalk-templates", "/settings/webhooks", "/settings/audit", "/settings/security", "/settings/errors",
  "/account", "/switch",
];

async function loginAs(page, acc) {
  await page.goto(`${base}/login`);
  await page.getByLabel("아이디").fill(acc.id);
  await page.getByLabel("비밀번호").fill(acc.pw);
  await page.getByRole("button", { name: "로그인" }).click();
  await page.waitForURL((u) => !u.pathname.includes("/login"), { timeout: 20000 });
}

async function sweep(page, label, errors) {
  let problems = 0;
  console.log(`\n===== ${label} =====`);
  for (const route of ROUTES) {
    errors.length = 0;
    const res = await page.goto(base + route, { waitUntil: "networkidle", timeout: 30000 }).catch(() => null);
    const status = res?.status() ?? 0;
    const text = await page.evaluate(() => document.body.innerText.slice(0, 4000));
    const flags = [];
    if (status >= 500 || status === 0) flags.push(`서버오류 ${status}`);
    if (/문제가 발생했습니다|Application error|Internal Server Error|Unhandled Runtime Error|This page couldn.t load/.test(text)) flags.push(`오류 화면: ${text.match(/문제가 발생했습니다[^\n]*\n?[^\n]*|Application error[^\n]*/)?.[0]?.replace(/\n/g, " ").slice(0, 200) ?? ""}`);
    if (status === 404) flags.push("404");
    if (/NaN|undefined|Invalid Date|\bnull\b/.test(text)) flags.push(`화면에 ${text.match(/NaN|undefined|Invalid Date|\bnull\b/)[0]} 가 보임`);
    if (errors.length) flags.push(`콘솔오류 ${errors.length}: ${errors[0]}`);
    if (flags.length) { problems += 1; console.log(`  ✗ ${route} → ${new URL(page.url()).pathname}  ${flags.join(" · ")}`); }
    else console.log(`  ✓ ${route}${new URL(page.url()).pathname !== route ? ` → ${new URL(page.url()).pathname}` : ""}`);
  }
  return problems;
}

async function main() {
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 1000 }, locale: "ko-KR", timezoneId: "Asia/Seoul" });
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text().slice(0, 200)); });
  page.on("pageerror", (e) => errors.push("pageerror: " + e.message.slice(0, 200)));

  let problems = 0;
  const fail = (msg) => { problems += 1; console.log(`  ✗ ${msg}`); };
  const fillBranch = async () => {
    await page.locator("#branchCode").fill("NEW1");
    await page.locator("#branchName").fill("새지점");
    await page.locator("#managerLoginId").fill(MGR.id);
    await page.locator("#managerName").fill("새지점장");
    await page.locator("#managerPassword").fill(MGR.pw);
  };

  if (noBranch) {
    const url = process.env.DATABASE_URL ?? "postgres://localhost:5432/byeolha_e2e";
    if (!/byeolha_(test|e2e)/.test(url)) throw new Error(`시험용 DB 에서만 돌립니다: ${url}`);
    const sql = postgres(url, { max: 1 });
    const [{ n }] = await sql`select count(*)::int as n from users`;
    if (n !== 0) throw new Error("DB 가 비어 있지 않습니다 — pnpm db:reset:e2e 후 다시 실행하세요");
    await sql`insert into users (login_id, name, password_hash, is_hq_admin) values (${HQ.id}, '본사운영', ${await bcrypt.hash(HQ.pw, 12)}, true)`;
    await sql.end();

    console.log("\n===== 본사 계정만 있고 지점이 없는 상태 =====");
    await page.goto(`${base}/login`);
    if (new URL(page.url()).pathname !== "/setup") fail(`/login 이 첫 지점 만들기로 넘어가지 않음 (${new URL(page.url()).pathname})`);
    else console.log("  ✓ /login → /setup (첫 지점 만들기)");
    if (!(await page.getByRole("heading", { name: "첫 지점 만들기" }).isVisible())) fail("첫 지점 만들기 화면이 아님");
    await page.locator("#hqLoginId").fill(HQ.id);
    await page.locator("#hqPassword").fill("WrongPassword00");
    await fillBranch();
    await page.locator('button[type="submit"]').click();
    const alert = await page.getByRole("alert").filter({ hasText: /./ }).first().textContent({ timeout: 15000 }).catch(() => null);
    if (!alert || !/아이디 또는 비밀번호/.test(alert)) fail(`틀린 비밀번호인데 안내가 다름: ${alert}`);
    else console.log("  ✓ 틀린 비밀번호는 거절");
    await page.locator("#hqLoginId").fill(HQ.id);
    await page.locator("#hqPassword").fill(HQ.pw);
    await fillBranch();
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((u) => u.pathname !== "/setup", { timeout: 30000 });
    console.log(`  ✓ 첫 지점 생성 → ${new URL(page.url()).pathname}`);
  } else {
    await page.goto(`${base}/setup`);
    if (new URL(page.url()).pathname !== "/setup") throw new Error("처음 설정 화면이 안 열립니다 — DB 를 먼저 비우세요 (pnpm db:reset:e2e)");
    await page.locator("#hqPassword").fill(HQ.pw);
    await page.locator("#hqPasswordConfirm").fill(HQ.pw);
    await fillBranch();
    await page.locator('button[type="submit"]').click();
    await page.waitForURL((u) => u.pathname !== "/setup", { timeout: 30000 });
    console.log(`처음 설정 완료 → ${new URL(page.url()).pathname}`);
  }

  await page.goto(`${base}/setup`);
  if (new URL(page.url()).pathname === "/setup") fail("설정이 끝났는데 /setup 이 다시 열림");
  await loginAs(page, HQ);
  problems += await sweep(page, "본사 관리자 (새 지점)", errors);
  await ctx.clearCookies();
  await loginAs(page, MGR);
  problems += await sweep(page, "지점장 (새 지점)", errors);
  console.log(`\n== 문제 ${problems}건`);
  await browser.close();
  process.exit(problems ? 1 : 0);
}
main().catch((e) => { console.error(e); process.exit(2); });
