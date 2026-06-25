const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("playwright");

const BASE_URL = process.env.EVAL_URL || "http://172.25.25.150/student/default/index";
const ARTIFACT_DIR = path.join(__dirname, "artifacts");

const args = new Set(process.argv.slice(2));
const isCheckLogin = args.has("--check-login");
const isInspect = args.has("--inspect");
const isInspectEval = args.has("--inspect-eval");
const shouldSubmit = args.has("--submit");
const headless = args.has("--headless");
const loginWaitSeconds = Number(process.env.LOGIN_WAIT_SECONDS || 180);

const unevaluatedPattern = /(未评|待评|未评价|未完成|进入评价|评教)/;
const evaluatedPattern = /(已评|已评价|已完成|查看|完成)/;
const savePattern = /^(保存|暂存|存为草稿|保\s*存)$/;
const submitPattern = /(提交|确认提交|最终提交|完成提交)/;

async function main() {
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });

  const browser = await chromium.launch({
    headless,
  });

  const context = await browser.newContext({
    viewport: { width: 1366, height: 860 },
    acceptDownloads: true,
  });

  const page = await context.newPage();
  page.setDefaultTimeout(8000);

  try {
    await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
    await waitForLoginIfNeeded(page);

    if (isInspectEval) {
      await gotoEvaluationList(page);
      await saveArtifacts(page, "inspect-eval");
      console.log("已保存评教列表快照到 artifacts 目录。当前页面：", page.url());
      return;
    }

    if (isCheckLogin) {
      await saveArtifacts(page, "check-login");
      console.log("登录态检查完成。当前页面：", page.url());
      return;
    }

    if (isInspect) {
      await saveArtifacts(page, "inspect");
      console.log("已保存页面快照到 artifacts 目录。当前页面：", page.url());
      return;
    }

    await gotoEvaluationList(page);
    const courses = await findEvaluationCourses(page);
    console.log(`发现 ${courses.length} 个疑似未评教入口。`);

    for (let i = 0; i < courses.length; i += 1) {
      console.log(`处理第 ${i + 1}/${courses.length} 个：${courses[i].label}`);
      await openCourse(page, courses[i]);
      if (shouldSubmit) {
        if (await isFinalSubmitted(page)) {
          console.log("Already submitted, skipped.");
        } else {
          await fillEvaluationForm(page);
          await clickSubmitFinal(page);
        }
      } else {
        await fillEvaluationForm(page);
        await clickSaveOnly(page);
      }
      await gotoEvaluationList(page);
    }

    console.log("处理完成：仅点击保存/暂存，没有点击提交。");
  } catch (error) {
    await saveArtifacts(page, "error").catch(() => {});
    throw error;
  } finally {
    if (!isCheckLogin && !isInspect) {
      await saveArtifacts(page, "last-run");
    }
    await context.close();
    await browser.close();
  }
}

async function waitForLoginIfNeeded(page) {
  for (let i = 0; i < loginWaitSeconds; i += 1) {
    const bodyText = await page.locator("body").innerText({ timeout: 2000 }).catch(() => "");
    if (looksLoggedIn(page.url(), bodyText)) return;

    if (i === 0) {
      console.log("如果浏览器显示企业微信二维码，请扫码登录。脚本会等待登录完成并持久保存登录态。");
    }
    if (/统一身份认证登录/.test(bodyText)) {
      const unifiedLogin = page.locator("#btnlogin_tysf, button:has-text('统一身份认证登录'), input[value*='统一身份认证']").first();
      if (await unifiedLogin.isVisible().catch(() => false)) {
        await unifiedLogin.click().catch(() => {});
        await page.waitForLoadState("domcontentloaded").catch(() => {});
      }
    }
    await page.waitForTimeout(1000);
  }
  throw new Error("等待登录超时。请重新运行脚本并完成扫码登录。");
}

async function gotoEvaluationList(page) {
  const target = withSessionPath(page.url(), "/student/pygl/wsjxpj");
  await page.goto(target, { waitUntil: "domcontentloaded" });
}

function withSessionPath(currentUrl, nextPath) {
  const url = new URL(currentUrl);
  const session = url.pathname.match(/^\/\(S\([^)]+\)\)/)?.[0] || "";
  return `${url.origin}${session}${nextPath}`;
}

function looksLoggedIn(url, text) {
  if (/login|oauth|connect|weixin|wechat|qrcode/i.test(url)) return false;
  if (/(企业微信|扫码|二维码|登录|授权)/.test(text) && !/(学生|课程|评教|评价)/.test(text)) return false;
  return /(学生|课程|评教|评价|教师|学年|学期)/.test(text);
}

async function findEvaluationCourses(page) {
  await page.waitForLoadState("domcontentloaded");
  const rows = await page.evaluate(async () => {
    const response = await fetch("wsjxpjlist", { credentials: "include" });
    const text = await response.text();
    return JSON.parse(text);
  });

  const candidates = shouldSubmit
    ? rows.filter((row) => row.yxpj === "1")
    : rows.filter((row) => row.yxpj === "1" && row.sfpj === "0");

  return candidates
    .map((row) => ({
      bjid: row.bjid,
      jsbh: row.jsbh,
      label: compact([row.termname, row.kcmc, row.bjmc, row.jsxm].filter(Boolean).join(" / ")),
    }));
}

async function openCourse(page, course) {
  const target = withSessionPath(page.url(), `/student/pygl/wsjxpj_pj?bjid=${encodeURIComponent(course.bjid)}&jsbh=${encodeURIComponent(course.jsbh)}`);
  await page.goto(target, { waitUntil: "domcontentloaded" });
}

async function fillEvaluationForm(page) {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => window.pjzb && document.querySelector("#lnksave"), null, { timeout: 10000 });

  await page.evaluate(() => {
    for (const item of window.pjzb || []) {
      const id = `#txt${item.zbid}`;
      if (item.zblx === "1") {
        if (window.$ && $(id).numberbox) {
          $(id).numberbox("setValue", "10");
        } else {
          const input = document.querySelector(id);
          if (input) input.value = "10";
        }
      } else if (item.zblx === "2") {
        const radios = [...document.querySelectorAll(`input[type=radio][name="${CSS.escape(item.zbid)}"]`)];
        const scored = radios.map((radio) => {
          const labels = [...document.querySelectorAll(`label[for="${CSS.escape(radio.id)}"]`)].map((label) => label.innerText).join(" ");
          const score = Number((labels.match(/\d+(\.\d+)?/g) || []).at(-1) || 0);
          return { radio, score, labels };
        });
        const best = scored.find((entry) => /10|优秀|非常满意|满意/.test(entry.labels)) || scored.sort((a, b) => b.score - a.score)[0];
        if (best) best.radio.checked = true;
      } else if (item.zblx === "3") {
        const checks = [...document.querySelectorAll(`input[type=checkbox][name="${CSS.escape(item.zbid)}"]`)];
        const best = checks.find((check) => {
          const labels = [...document.querySelectorAll(`label[for="${CSS.escape(check.id)}"]`)].map((label) => label.innerText).join(" ");
          return /10|优秀|非常满意|满意/.test(labels);
        }) || checks.at(-1);
        if (best) best.checked = true;
      } else if (item.zblx === "4") {
        const input = document.querySelector(id);
        if (input) {
          input.value = "无";
          input.dispatchEvent(new Event("input", { bubbles: true }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
        }
      }
    }
  });

  const radios = page.locator("input[type=radio]");
  const radioCount = await radios.count();
  const groups = new Map();
  for (let i = 0; i < radioCount; i += 1) {
    const radio = radios.nth(i);
    if (!(await radio.isVisible().catch(() => false))) continue;
    const name = await radio.getAttribute("name").catch(() => null);
    if (!name) continue;
    if (!groups.has(name)) groups.set(name, []);
    groups.get(name).push(radio);
  }

  for (const group of groups.values()) {
    const choice = await bestTenPointRadio(group);
    if (choice) await choice.check({ force: true }).catch(() => {});
  }

  const inputs = page.locator("input[type=text], input:not([type]), textarea");
  const count = await inputs.count();
  const visibleFields = [];
  for (let i = 0; i < count; i += 1) {
    const field = inputs.nth(i);
    if (await field.isVisible().catch(() => false)) visibleFields.push(field);
  }

  for (let i = 0; i < visibleFields.length; i += 1) {
    const value = i === visibleFields.length - 1 ? "无" : "10";
    await visibleFields[i].fill(value).catch(async () => {
      await visibleFields[i].evaluate((el, nextValue) => {
        el.value = nextValue;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, value);
    });
  }

  const selects = page.locator("select");
  const selectCount = await selects.count();
  for (let i = 0; i < selectCount; i += 1) {
    const select = selects.nth(i);
    if (!(await select.isVisible().catch(() => false))) continue;
    const options = await select.locator("option").evaluateAll((nodes) =>
      nodes.map((option) => ({ value: option.value, text: option.textContent.trim() }))
    );
    const best = options.find((option) => /10|优秀|非常满意|满意/.test(option.text)) || options.at(-1);
    if (best) await select.selectOption(best.value).catch(() => {});
  }
}

async function isFinalSubmitted(page) {
  await page.waitForLoadState("domcontentloaded");
  await page.waitForFunction(() => window.pjzb && document.querySelector("#lnksubmit"), null, { timeout: 10000 });
  return page.locator("#lnksubmit").first().evaluate((button) => {
    return button.disabled || button.hasAttribute("disabled");
  });
}

async function bestTenPointRadio(group) {
  let fallback = null;
  for (const radio of group) {
    const meta = await radio.evaluate((el) => {
      const id = el.id;
      const label = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
      const parent = el.closest("label, td, li, div");
      return [
        el.value,
        el.title,
        el.getAttribute("aria-label"),
        label?.innerText,
        parent?.innerText,
      ].filter(Boolean).join(" ");
    });
    if (/10|优秀|非常满意|满意/.test(meta)) return radio;
    fallback = radio;
  }
  return fallback;
}

async function clickSaveOnly(page) {
  const saveButton = page.locator("#lnksave").first();
  if (await saveButton.isVisible().catch(() => false)) {
    await saveButton.click();
    await waitForEasyUiMessage(page);
    console.log("Saved");
    return;
  }

  const controls = page.locator("button, input[type=button], input[type=submit], a");
  const count = await controls.count();
  for (let i = 0; i < count; i += 1) {
    const control = controls.nth(i);
    if (!(await control.isVisible().catch(() => false))) continue;
    const label = await control.evaluate((el) =>
      (el.innerText || el.value || el.title || el.getAttribute("aria-label") || "").trim()
    );
    if (submitPattern.test(label)) continue;
    if (savePattern.test(label)) {
      await Promise.all([
        page.waitForLoadState("domcontentloaded").catch(() => {}),
        control.click(),
      ]);
      await page.waitForTimeout(800);
      console.log(`已点击：${label}`);
      return;
    }
  }
  throw new Error("没有找到保存/暂存按钮。为避免误提交，已停止。");
}

async function clickSubmitFinal(page) {
  const submitButton = page.locator("#lnksubmit").first();
  if (!(await submitButton.isVisible().catch(() => false))) {
    throw new Error("Submit button #lnksubmit was not found.");
  }

  await submitButton.click();
  await waitForEasyUiMessage(page);
  console.log("Submitted");
}

async function waitForEasyUiMessage(page) {
  await page.waitForTimeout(1200);
  const okButton = page.locator(".messager-button a, .messager-button button").first();
  if (await okButton.isVisible().catch(() => false)) {
    await okButton.click().catch(() => {});
    await page.waitForTimeout(300);
  }
}

async function saveArtifacts(page, name) {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const base = path.join(ARTIFACT_DIR, `${stamp}-${name}`);
  await page.screenshot({ path: `${base}.png`, fullPage: true }).catch(() => {});
  fs.writeFileSync(`${base}.url.txt`, page.url(), "utf8");
  fs.writeFileSync(`${base}.html`, await page.content(), "utf8");
}

function compact(value) {
  return value.replace(/\s+/g, " ").slice(0, 160);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
