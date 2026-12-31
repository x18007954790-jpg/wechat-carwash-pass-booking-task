# 参考完成版说明（`solution/miniprogram/`）

## 分层结构

| 路径 | 职责 |
|---|---|
| `domain/bookingRules.js` | 前置校验顺序、错误码构造、次卡状态推导、幂等入参比较 |
| `domain/bookingStateMachine.js` | 预约状态机 `STATES` / `TRANSITIONS` 与合法转移检查 |
| `repositories/bookingRepository.js` | 内存状态容器、深拷贝快照、次卡版本递增与历史记录 |
| `services/bookingService.js` | `createBookingSystem` 与同步/Promise 双形态驱动、网关调用序列、CAS 重试、失败补偿、序列化 |
| `pages/booking/booking.js` | 面向用户的预约页：加载空列表、点「预约」、重复点击幂等、可读错误提示 |
| `adapters/wxGateway.js`、`data/seed-v1.json`、`app.json`、`project.config.json` | 与初始 workspace 一致的网关适配与虚构数据 |

## 关键实现要点

- **生成器 + `drive()`**：业务流以 `yield {step, call}` 声明网关步骤；`drive()` 检测返回值是否为 thenable，同一份流程代码在同步网关与真实 `wx.request` Promise 网关下产生一致快照、错误码与调用顺序。
- **Promise API 形态**：`detectAsyncGateway` 仅凭元数据判定网关形态（显式 `asyncGateway` 选项、`async: true` 标记、或原生 `AsyncFunction` 方法；构造期零网关调用）；`wrapWrite` 保证 Promise 网关下四个写方法无论成功、幂等早返还是前置校验失败都返回 Promise（同步网关仍同步返回/抛错）。
- **trace 口径**：`step()` 在调用发起时写入 `{op, step, result}`，结算时改为 `OK` 或错误码；同步/异步路径的 trace 序列逐项一致。
- **并发一致性**：`slotQuery` 取版本号 → `passLock(expectedVersion=pass.version)` 冻结次数 → `slotReserve(expectedVersion=query.version)`；遇到 `SLOT_CONFLICT` 重新查询并重试，总计最多 3 次。
- **统一失败补偿**：`passLock` 之后直到 `bookingCreate` 成功之前的所有失败（含重试期 `slotQuery` 失败、`SLOT_FULL`、3 次冲突耗尽、`bookingCreate` 失败、补偿调用本身失败）都在单一 `try/catch` 中按已占车位情况尝试 `slotRelease → passUnfreeze`，无条件回退本地次卡的 `frozenUses`/`remainingUses`/`status`，并抛出原始错误码；`cancel` 中 `passUnfreeze` 失败时重新 `slotQuery + slotReserve` 恢复车位占用。
- **过期退卡**：未过期 → `PASS_NOT_EXPIRED`；仍有冻结预约 → `PASS_HAS_ACTIVE_HOLDS`；已退款幂等返回；否则按 `remainingUses × unitPriceCents` 调用 `refund`。
- **页面 Promise 兼容**：`settle()` 同时接受同步结果与 Promise；同一 `bookingId` 在途时拒绝重复点击；失败时展示 `预约失败：<错误码>` 并保留既有列表。

## 自检命令

```bash
node verifier/verify.js solution/miniprogram/services/bookingService.js
node verifier/verify.js --fixtures
node scripts/smoke.js && node scripts/page-smoke.js
node scripts/make_mutants.js && node scripts/run_mutants.js
python tools/verify_delivery.py .
```
