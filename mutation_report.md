# 变异体检报告（本机实测）

命令：`node scripts/make_mutants.js && node scripts/run_mutants.js`（Node v22.23.4，零第三方依赖，无网络）。
6 个单点 P0/P1 变异体从 `solution/miniprogram/` 生成到 `verification/mutants/`，逐一由 `verifier/verify.js` 判定；期望全部被拦截。原始输出见 `verification/mutants-make.log`、`verification/mutants-run.log` 与 `verification/mutation-*.log`；结构化结果见 `verification/mutation-summary.json`。所有变异日志均经 `scripts/run_mutants.js` 的 `sanitize` 脱敏。

| 变异体 | 级别 | 注入的缺陷 | 检查结果 |
|---|---|---|---|
| `mP0A` | P0 | CAS 冲突重试次数由 3 改为 1 | `RESULT FAIL`（5 项失败，含 `cas: retry after SLOT_CONFLICT succeeds`、生成式回归对照） |
| `mP0B` | P0 | 时段冲突或 `SLOT_FULL` 时移除 `passUnfreeze` 补偿 | `RESULT FAIL`（10 项失败，含 `cas: pass fully restored`、`slotFull: pass restored`、复合故障补偿检查） |
| `mP1A` | P1 | `bookingCreate` 失败时移除 `slotRelease` 补偿 | `RESULT FAIL`（2 项失败，含 `createFail: compensation slotRelease then passUnfreeze`） |
| `mP1B` | P1 | 驱动器中关闭 Promise 网关分支 | `RESULT FAIL`（`async: sync vs Promise gateway snapshots/errors/trace equal`） |
| `mP1C` | P1 | 移除核销窗口 `TOO_EARLY` 守卫 | `RESULT FAIL`（8 项失败，含 `redeem: too early -> TOO_EARLY`） |
| `mP1D` | P1 | 移除过期退卡 `PASS_HAS_ACTIVE_HOLDS` 守卫 | `RESULT FAIL`（7 项失败，含 `refund: active holds -> PASS_HAS_ACTIVE_HOLDS`） |

结论：`MUTATION PASS (6/6 intercepted)`，退出码 0。变异体只作 verifier 体检，不进入 `solution/` 参考实现。
