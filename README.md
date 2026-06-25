# Course Evaluation Bot Public

这是一个无持久登录态版本的课程评教辅助脚本。它不会保存 Chromium 的 Cookies、Local Storage、History 等浏览器登录数据；每次运行都会打开浏览器，并在需要时弹出统一身份认证/企业微信扫码登录页面。

## 为什么不保存登录态

Playwright 可以通过持久化浏览器用户目录复用登录状态，但那个目录会包含 Cookie、本地存储、浏览历史、站点缓存等敏感数据。公开分享项目时，如果误把这些文件上传，就可能泄露账号会话。

这个公开版改用临时浏览器上下文：

- 运行时打开一个干净浏览器。
- 用户扫码登录。
- 脚本在本次会话内完成保存或提交。
- 浏览器关闭后登录态随上下文销毁，不会写入 `.auth-profile`。

## 安装

```powershell
npm install
npx playwright install chromium
```

## 使用

检查登录：

```powershell
npm run check-login
```

只填写并保存，不提交：

```powershell
npm start
```

确认保存结果无误后，最终提交：

```powershell
npm run submit
```

`npm run submit` 会遍历所有允许评价的课程，逐个进入评教页检查是否已经最终提交：

- 如果提交按钮不可用，认为已经提交，跳过。
- 如果提交按钮可用，会补填 `10` 和 `无`，然后点击最终“提交”按钮。

## 配置入口地址

默认入口地址写在 `auto-eval.js` 里：

```text
http://172.25.25.150/student/default/index
```

如果你的学校地址不同，可以用环境变量覆盖：

```powershell
$env:EVAL_URL="http://你的评教系统地址/student/default/index"
npm start
```

## 调试

抓取评教列表页快照：

```powershell
npm run inspect-eval
```

调试快照会保存到 `artifacts/`。这个目录可能包含页面截图、HTML、课程信息、姓名或会话 URL，已经在 `.gitignore` 中忽略，不要上传。
