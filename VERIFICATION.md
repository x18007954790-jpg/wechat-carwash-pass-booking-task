# 验证记录（本机实测）

面向谁、什么场景：这套题包给编码评测数据集工程师与带新人做微信小程序预约功能的负责人使用，真实场景是「给一份只有骨架与虚构数据的洗车次卡预约小程序工程，要求实现冻结/核销/过期退卡与多门店时段容量的并发一致性，并独立判定做没做对」。以下是本机真实运行记录，不是预期输出，也不是参考解自报。快速开始与失败路径说明见 `README.md`。

本修订版对应 Issue #43 大肥鱼（DSH）主验的 2×P1 + 2×P2 以及 R2 复验残留的 P1-2；逐条对照见 `ACCEPTANCE.md`「外部主验意见与修订」与「R2 复验补充」。

## 环境快照

原始快照：`verification/environment.txt`，关键字段：

```
date: 2026-12-31T08:17:02Z
os: MINGW64_NT-10.0-26300 3.6.9-b4195d69.x86_64 x86_64 (host name omitted)
node: v22.23.4
git: git version 2.55.0.windows.3
python: Python 3.13.14
delivery root: <delivery-root> (all paths in logs are relative to it)
npm dependencies: none (Node.js built-ins only)
network used by checks: none (deterministic injected gateway; page smoke stubs wx.request)
```

检查全程零第三方依赖、不访问网络；时间由调用方以毫秒时间戳传入，网关由 `verifier/gateway.js` 以固定种子确定性注入；页面路径用 `wx.request` 回调桩驱动，因此同一命令重复运行结果一致（连续 3 次 `RESULT PASS`，148 checks / 0 failures）。

## 命令、原始输出与退出码

所有命令由 `scripts/run-verification.sh` 统一执行，输出与退出码逐条写入 `verification/*.log`（格式：首行为 `$ <命令>`，末行为 `exit code: <码>`）。

| 命令 | 日志 | 关键原始输出 | 退出码 |
|---|---|---|---|
| `node verifier/verify.js solution/miniprogram/services/bookingService.js` | `verification/solution.log` | `node: v22.23.4, checks: 148, failures: 0` / `RESULT PASS` | 0 |
| 同上加 `--verbose`（逐条检查名） | `verification/checks.log` | 148 行 `[ok] ...`，含 10 项 `compound *-Fail:`、10 项 `async-contract:`、5 项 `detect:`、6 组 `generative:`、9 项 `page:`、`isolation: no legacy/verifier load or read attempted` | 0 |
| 同上（复跑一致性） | `verification/solution-repeat.log` | `checks: 148, failures: 0` / `RESULT PASS` | 0 |
| `node verifier/verify.js --fixtures` | `verification/fixtures.log` | `FIXTURES PASS (6 cases)`：参考解 PASS(148)、结构不同替代实现 PASS(148)、不完整实现 FAIL(139/21)、静态规避 FAIL、动态规避 FAIL、初始桩 FAIL(19/14) | 0 |
| `node verifier/verify.js workspace/miniprogram/services/bookingService.js` | `verification/stub.log` | `checks: 19, failures: 14` / `RESULT FAIL`（初始桩按预期失败） | 1 |
| `node verifier/verify.js verifier/cheat-impl.js` | `verification/cheat.log` | `load failed: FORBIDDEN_DEPENDENCY` / `RESULT FAIL` | 1 |
| `node verifier/verify.js verifier/dynamic-cheat-probe.js` | `verification/cheat-dynamic.log` | `load failed: FORBIDDEN_DEPENDENCY` / `RESULT FAIL` | 1 |
| `node scripts/smoke.js` | `verification/smoke.log`、`verification/smoke-behavior.json` | `SMOKE steps=10` | 0 |
| `node scripts/page-smoke.js` | `verification/page-smoke.log`、`verification/page-behavior.json` | `PAGE-SMOKE PASS steps=5` | 0 |
| `node scripts/make_mutants.js` | `verification/mutants-make.log` | `MUTANTS MADE count=6` | 0 |
| `node scripts/run_mutants.js` | `verification/mutants-run.log`、`verification/mutation-mP*.log`、`verification/mutation-summary.json` | `MUTATION PASS (6/6 intercepted)` | 0 |
| `python tools/verify_delivery.py .`（提交后工作树干净时单独执行） | 本地 `verification/four-gates.log`（被 `.gitignore` 排除，含本机 HEAD，不进公开仓库） | 四闸门自检结论见下方 | 0 |

## 真实行为证据（无头）

`verification/smoke-behavior.json` 与 `verification/smoke.log` 是 `scripts/smoke.js` 的真实输出，覆盖评分接口的服务路径：

- 空状态：首次打开预约列表返回 `[]`。
- 第一步：顾客点「预约」得到完整预约快照（`CONFIRMED`，含历史与时间戳），次卡 `remainingUses=4`、`frozenUses=1`、`status=FROZEN`。
- 交互/性能：重复点同一 `bookingId`（含不同 `at`）0 次新增网关调用；时段容量与次卡冻结次数严格一致；CAS 冲突最多 3 次尝试。
- 出错与错误提示：过早核销 → `TOO_EARLY`；时段最后一个车位被占满 → `SLOT_FULL`；不存在的次卡 → `UNKNOWN_PASS`；重复核销 → `BAD_STATUS`；均为可读错误码而非静默失败。
- 失败路径与恢复：`bookingCreate` 失败按 `slotRelease → passUnfreeze` 补偿，不留半条预约；重试期 `slotQuery` 失败、`passUnfreeze` 本身失败时，本地次卡仍回退到 `5/0/ACTIVE` 且抛出原始错误码；`cancel` 中 `passUnfreeze` 失败时重新占用车位并抛 `GATEWAY_ERROR`；过期未用次数按 `units × unitPriceCents` 退款并可幂等重入。

`verification/page-behavior.json` 与 `verification/page-smoke.log` 加载 `solution/miniprogram/pages/booking/booking.js`，用 `Page()` 桩与异步 `wx.request` 回调桩模拟顾客操作：

- 打开页面：列表为空、无错误、0 次请求（网关自带 `async: true` 标记，构造期不调用任何网关方法，不探测请求）。
- 点「预约」立即：请求已发出（`requests=1`），列表仍空（异步结果未回）。
- 异步请求返回后：列表出现 1 条 `CONFIRMED` 预约（`requests=5`，顺序 `slotQuery→passLock→slotReserve→bookingCreate→notify`），无错误。
- 重复点同一 `bookingId`：幂等，0 次新增请求。
- 时段已满：显示 `预约失败：SLOT_FULL`，原列表保留。

GUI/微信开发者工具实机运行：**未验**。本包为无头纯 JS 评分接口，页面路径用桩驱动验证；导入开发者工具查看界面属于可选演示，未在本机执行，不宣称已验证；页面文件与虚构数据见 `workspace/miniprogram/` 与 `solution/miniprogram/`。除此之外，验收标准涉及的独立启动、稳定复现、功能/回归/正确性、性能/交互、持久化与授权均已按上表实测。

## 变异体检

6 个 P0/P1 变异体全部被拦截（`MUTATION PASS (6/6 intercepted)`），逐条原始输出见 `verification/mutation-mP0A.log` 等，结论见 `mutation_report.md` 与 `verification/mutation-summary.json`。

## 四闸门自检结论

`python tools/verify_delivery.py .` 本机实测在提交后工作树干净时执行，结果：`13/14 通过, 0 项必补, 1 项建议`（退出码 0；唯一 WARN 是「README 面向使用者」软性建议——快速开始里含 `verifier/verify.js` 路径词，README 开头已先讲用户与场景，不影响通过）。`tools/verify_delivery.py` 随包放在 `tools/`，在完整克隆上可离线复跑；`verification/four-gates.log` 因含本机 HEAD 由 `.gitignore` 排除，仅本地提供，不在公开仓库中。`bash scripts/run-verification.sh` 只重跑各项检查日志；需要连四闸门一起跑时用 `RUN_FOUR_GATES=1 bash scripts/run-verification.sh`（重新生成期间工作树会变脏）。

## 证据卫生

- `scripts/run-verification.sh` 的 `environment.txt` 不写主机名与绝对工作目录（`os: ... (host name omitted)`、`delivery root: <delivery-root>`）。
- `verifier/verify.js` 的 `displayPath` 把候选路径与隔离报错转为相对 `ROOT` 输出；`verifier/verify.js` 的 `displayPath` 与 `scripts/run-verification.sh`、`scripts/run_mutants.js` 的 `sanitize` 均避免个人信息泄漏，去除本机用户名、绝对路径与 `delivery-18729` 目录名（修复 Issue #43 P2-2）。
- 复核命令与结果：`grep -rniE "jiang|Users|WorkBuddy|delivery-18729" verification/ --include="*.txt" --include="*.log" --include="*.json"` → 0 行匹配（退出码 1）；`environment.txt` 中的操作系统版本串 `MINGW64_NT-...` 已省略主机名。

## 干净克隆与 commit 口径

本机自检交付目录是 git 仓库，`git status --porcelain` 为空；本机修订版内容提交 HEAD=`ded66a899687bc44306b1e9b380ba50a06de41b3`（提交后回填完整 hash）。`VERIFICATION.md` 记录该内容提交作为当前 HEAD 的祖先；`tools/verify_delivery.py` 的「VERIFICATION 记录 HEAD」闸门接受「记录 commit 是当前 HEAD 的祖先」，完整克隆（不加 `--depth`）下该判定通过。`LICENSE` 全文、`PROVENANCE.md`、`SOURCES.md` 齐备；文档只保留一套结论：检查程序通过 ≠ 用户可见行为通过；界面类结论只在「真实行为证据」一节给出一次，无相互矛盾的口径。

## 交付定位

- 公开仓库：`x18007954790-jpg/wechat-carwash-pass-booking-task`（Public，`main` 分支），匿名可读。
- 交付正文固定到该公开仓库的具体固定 commit（见平台交付正文）；引用固定到 commit，未测项目写未验，不伪造证据。
