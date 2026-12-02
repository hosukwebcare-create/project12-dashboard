import { expect, test } from "@playwright/test";
import { login } from "./helpers";

/**
 * 화면에서만 드러나는 결함의 재발 방지.
 * 둘 다 "저장은 됐는데(또는 실패했는데) 화면이 다른 말을 하는" 종류라 저장소 테스트로는 잡히지 않는다.
 */

test("설정 줄에서 선택 칸을 바꿔 저장하면 그 값이 화면에 남고, 그 줄을 다시 저장해도 예전 값으로 돌아가지 않는다", async ({ page }) => {
  // 다른 E2E 가 동탄2 사용자 수를 세므로 수원1 에 만든다
  await login(page, "hq");
  await page.getByLabel("지점 선택").selectOption({ label: "수원1" });
  await page.waitForURL("/");
  await page.goto("/settings/users");
  const create = page.locator("form").filter({ has: page.getByPlaceholder("비밀번호 (영문+숫자 10자)") }).first();
  await create.getByPlaceholder("아이디").fill("regress1");
  await create.getByPlaceholder("이름").fill("되돌림시험");
  await create.getByPlaceholder("비밀번호 (영문+숫자 10자)").fill("RegressPass123");
  await create.getByRole("button", { name: "추가" }).click();

  const row = page.locator("form").filter({ has: page.locator('input[name="loginId"][value="regress1"]') });
  await expect(row).toHaveCount(1);
  const role = row.locator('select[name="role"]');
  const before = await role.inputValue();
  const next = before === "mentor" ? "assistant" : "mentor";

  await role.selectOption(next);
  await row.getByRole("button", { name: "저장" }).click();
  await expect(row.getByRole("button", { name: "저장됨" })).toBeVisible();
  // 예전에는 여기서 선택 칸이 처음 값으로 되돌아갔다
  await expect(role).toHaveValue(next);

  // 같은 줄에서 이름만 고쳐 다시 저장한다. 되돌아간 선택 칸이 함께 전송되면 역할이 예전 값으로 덮인다
  await row.locator('input[name="name"]').fill("되돌림확인");
  await row.getByRole("button", { name: /저장/ }).click();
  await expect(row.getByRole("button", { name: "저장됨" })).toBeVisible();
  await page.reload();
  const again = page.locator("form").filter({ has: page.locator('input[name="loginId"][value="regress1"]') });
  await expect(again.locator('select[name="role"]')).toHaveValue(next);
  await expect(again.locator('input[name="name"]')).toHaveValue("되돌림확인");
});

test("회원 등록에서 한 칸이 틀려도 채워 둔 입력이 지워지지 않고, 어느 칸이 틀렸는지 알려 준다", async ({ page }) => {
  await login(page, "manager");
  await page.goto("/members/new");
  await page.locator("#name").fill("입력보존");
  await page.getByLabel("학교", { exact: true }).fill("별하고");
  await page.getByLabel("라운딩 특이사항").fill("수요일 18시 학원");
  await page.getByLabel("연락처", { exact: true }).fill("010-12");
  await page.getByRole("button", { name: "등록", exact: true }).click();

  await expect(page.getByText("회원 연락처 형식이 올바르지 않습니다")).toBeVisible();
  // 예전에는 오류가 나면 폼 전체가 비워졌다
  await expect(page.locator("#name")).toHaveValue("입력보존");
  await expect(page.getByLabel("학교", { exact: true })).toHaveValue("별하고");
  await expect(page.getByLabel("라운딩 특이사항")).toHaveValue("수요일 18시 학원");
  await expect(page).toHaveURL("/members/new");
});
