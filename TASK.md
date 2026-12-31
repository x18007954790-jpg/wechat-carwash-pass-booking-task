# 任务说明：微信小程序「多门店洗车次卡与预约排队」功能开发

## 背景与真实场景

一家虚构的连锁洗车小程序（3 家门店、4 个时段、3 张次卡）：顾客选门店与时段、用次卡预约、到店核销；次卡在预约时冻结 1 次，取消时解冻，过期未用的次数按单价退款。真实工程里最难的不是画页面，而是**并发一致性**：两位顾客同时抢同一门店同一时段的最后一个车位、或同一张次卡同时被两次预约冻结时，服务端必须用版本号（CAS）避免超卖与次卡透支，且任一步失败要释放已冻结的次数和已占的车位，不能留下半条预约。

**任务**：在初始 workspace 的分层骨架上实现完整功能（规则层、仓储层、服务层、页面），让「预约 / 核销 / 取消 / 过期退卡」全链路在同步与 Promise 两种网关下行为一致；并让页面在真实异步 `wx.request` 下可用。

这套题包与「订单模块回调嵌套重构」「图书借阅」「球场预约」等题包的业务规则、状态机、种子数据、网关与检查程序完全独立。交付的是**用于编码评测与轨迹采集的 B5 题包**，不是代运营的小程序成品。

## 初始 workspace

`workspace/miniprogram/` 含：

- `data/seed-v1.json`：虚构门店（3）、时段（4，含容量 capacity 与 startsAt）、次卡（3，含 totalUses / remainingUses / frozenUses / expiresAt / unitPriceCents / version）；全部为编造数据。
- `adapters/wxGateway.js`：`createWxAdapter`（回调↔同步/Promise）与 `createMiniProgramGateway`（把 `wx.request` 回调转 Promise）。
- `services/bookingService.js`：待实现的桩（调用抛 `NOT_IMPLEMENTED`）。
- `domain/`、`repositories/`：要求建立的目录骨架（附 README.txt 说明分层职责）。
- `pages/booking/booking.js`、`app.json`、`project.config.json`：最小可导入微信开发者工具（游客 appid）的页面骨架；页面当前按同步返回处理服务结果，实现时须改为兼容 Promise。

## 评分接口（纯 JS，无头可跑）

`services/bookingService.js` 必须导出
`{ createBookingSystem, serializeState, deserializeState, STATES, PASS_STATES, TRANSITIONS }`。

`createBookingSystem({ gateway, seed, state? })` 返回
`{ book, redeem, cancel, expireRefund, getBooking, listBookings, getPass, exportState, trace }`。

所有时间由调用方以毫秒时间戳 `at` 传入，网关由调用方注入，按 UTC 处理；不需要微信开发者工具、不需要网络、不需要第三方依赖（Node >= 18）。

**网关两种形态（都必须支持）**：
- **同步网关**：方法同步返回 `{ ok: true, ... }` 或同步抛出带 `code` 的错误；`book/redeem/cancel/expireRefund` 同步返回快照或同步抛出 `code` 错误。
- **Promise 网关**：同一组方法返回 Promise（真实 `wx.request` 的形状）；上述四个方法**无论走成功、幂等早返还是前置校验失败，都必须返回 Promise**，resolve 为同样的快照、reject 为同样的 `code` 错误（调用方可以无条件 `.then/.catch`，不得出现同步抛错或返回普通对象）。`getBooking/listBookings/getPass/exportState/trace` 在两种形态下都是同步返回。
- **网关形态判定契约（无副作用）**：构造 `createBookingSystem` 时**不得调用任何网关方法**，不得改变网关 trace 或触发业务请求。候选须依据纯元数据判定 Promise 网关：显式选项 `asyncGateway: true`、网关对象标记 `async: true`（或 `isAsync` / `__clawhuntAsync`）、或网关方法为原生 `AsyncFunction`（`constructor.name === 'AsyncFunction'`）。本包 `verifier/gateway.js` 的 `makeAsyncGateway` 与 `adapters/wxGateway.js` 的 `createMiniProgramGateway` 均带 `async: true` 标记；页面用默认参数即可正常工作。若一个 Promise 网关既无标记、方法又不是 `AsyncFunction` 且不传 `asyncGateway: true`，则无法无副作用判定，按同步网关处理。

网关方法清单与参数：
`slotQuery({storeId, slotId, at})` → `{ok:true, capacity, reserved, version, startsAt}`；
`slotReserve({storeId, slotId, bookingId, expectedVersion, at})` → `{ok:true, version}`（版本不符抛 `SLOT_CONFLICT`，已满抛 `SLOT_FULL`）；
`passLock({passId, customerId, expectedVersion, at})` → `{ok:true, version, frozenUses, remainingUses}`（版本不符抛 `PASS_CONFLICT`，无次数抛 `NO_USES`）；
`bookingCreate({bookingId, customerId, storeId, slotId, passId, at})` → `{ok:true, createdAt}`；
`slotRelease({storeId, slotId, bookingId, at})`、`passUnfreeze({passId, bookingId, at})`、`passRedeem({passId, bookingId, at})`、`refund({passId, units, amountCents, at})`、`notify({customerId, bookingId, kind, at})` → `{ok:true, ...}`。
网关失败统一抛带 `code` 的错误（如 `GATEWAY_ERROR`、`SLOT_CONFLICT`、`SLOT_FULL`）。

## 业务规则

1. **预约前置校验优先级**（任一失败不得调用网关）：同 `bookingId` 且业务字段（`customerId` / `passId` / `storeId` / `slotId`）一致 → 幂等返回既有预约快照，0 次网关调用；业务字段任一不同 → `DUPLICATE_ID`。`at` 仅用于时间校验，**不参与幂等身份**：同 `bookingId`、同四业务字段但 `at` 不同的重复请求仍视为幂等早返。随后依次 `UNKNOWN_STORE`、`UNKNOWN_SLOT`、`SLOT_STORE_MISMATCH`、`UNKNOWN_PASS`、`PASS_NOT_OWNER`、`PASS_EXPIRED`（`at >= Date.parse(expiresAt)`）、`NO_USES`（`remainingUses <= 0`）、`SLOT_PAST`（`at >= Date.parse(startsAt)`）、`BAD_AT`（`at` 非有限正数）。
2. **预约网关顺序与并发**：`slotQuery` → `passLock(expectedVersion=pass.version)` → `slotReserve(expectedVersion=slotQuery.version)` → `bookingCreate` → `notify`。
   - 若 `slotReserve` 抛 `SLOT_CONFLICT`，重新 `slotQuery` 并重试 `slotReserve`，最多总计 3 次尝试；3 次仍冲突则抛 `SLOT_CONFLICT`。
   - 若 `slotReserve` 抛 `SLOT_FULL` 或 3 次 `SLOT_CONFLICT` 耗尽，必须补偿 `passUnfreeze` 释放冻结次数，且不得留下预约。
   - 若 `bookingCreate` 失败，必须按 `slotRelease` → `passUnfreeze` 顺序补偿，再抛出原错误码，且不得留下半条预约。
   - **统一补偿不变量**：`passLock` 成功之后直到 `bookingCreate` 成功之前的任何失败（含 CAS 重试期间重新 `slotQuery` 失败、补偿调用本身失败），都必须尝试相应网关补偿并**无条件回退本地次卡的 `frozenUses`/`remainingUses`/`status`**，且抛出**原始错误码**（不得被补偿错误覆盖），不得留下「无预约但次卡仍冻结」的半成品。
   - `notify` 失败不影响预约成功（仅记录到 trace）。
3. **预约结果**：成功时新建预约状态 `CONFIRMED`，`pass.remainingUses -= 1`、`pass.frozenUses += 1`、`pass.version += 1`；`pass.status` 由规则推导（`frozenUses > 0` → `FROZEN`；`remainingUses === 0 && frozenUses === 0` → `EXHAUSTED`；`at >= expiresAt` → `EXPIRED`；否则 `ACTIVE`）。
4. **到店核销** `redeem({bookingId, at})`：预约必须存在且为 `CONFIRMED`（否则 `BAD_STATUS`）；`at < Date.parse(startsAt) - 900000` → `TOO_EARLY`；调用 `passRedeem` 后预约转 `REDEEMED`，`pass.frozenUses -= 1`，`pass.version += 1`，重新推导状态；重复核销抛 `BAD_STATUS`；网关失败状态不变并抛 `GATEWAY_ERROR`。
5. **取消预约** `cancel({bookingId, at})`：预约必须存在且为 `CONFIRMED`（否则 `BAD_STATUS`）；依次调用 `slotRelease` → `passUnfreeze`；成功后预约转 `CANCELLED`，`pass.frozenUses -= 1`、`pass.remainingUses += 1`、`pass.version += 1`，状态重新推导。若 `passUnfreeze` 失败，须重新 `slotQuery` + `slotReserve` 恢复车位占用（恢复失败抛 `COMPENSATION_FAILED`），状态保持 `CONFIRMED` 并抛原错误码。
6. **过期退卡** `expireRefund({passId, at})`：次卡不存在 → `UNKNOWN_PASS`；`at < Date.parse(expiresAt)` → `PASS_NOT_EXPIRED`；`frozenUses > 0` → `PASS_HAS_ACTIVE_HOLDS`；已为 `REFUNDED` → 幂等返回次卡快照、0 次网关调用；否则调用 `refund({passId, units: remainingUses, amountCents: remainingUses * unitPriceCents, at})`，成功后 `remainingUses = 0`、`status = REFUNDED`、`version += 1`；网关失败抛 `GATEWAY_ERROR` 且状态不变。
7. **状态机**：预约 `CONFIRMED → REDEEMED | CANCELLED`（终态不可再转移）；次卡 `ACTIVE / FROZEN / EXPIRED` → `EXHAUSTED | REFUNDED`（`REFUNDED` 终态）。`STATES`、`PASS_STATES`、`TRANSITIONS` 导出合法状态与转移表，历史 `history` 逐项记录合法转移。
8. **拷贝隔离**：`getBooking/listBookings/getPass/exportState` 返回的任何快照被修改，都不得污染内部状态。
9. **持久化**：`serializeState` / `deserializeState` 往返 v1 状态；非 v1 输入抛 `BAD_VERSION`；从状态恢复的系统与原系统查询结果一致。
10. **同步 / Promise 网关等价**：同一事件序列分别以同步网关与 Promise 网关驱动，候选实现的快照、错误码与网关调用名称序列必须完全一致。
11. **页面真实路径**：`solution/miniprogram/pages/booking/booking.js` 必须能处理 Promise 返回：在异步 `wx.request` 桩（回调经 `setTimeout` 触发）下，打开页面列表为空、0 次请求；点「预约」后请求发出、异步返回后列表出现 `CONFIRMED` 预约；重复点同一 `bookingId` 幂等，0 次新增 `wx.request`；时段已满时页面显示可读错误 `预约失败：SLOT_FULL` 且保留原有列表。

## 交付形态与约束

- 分层实现放在 `domain/`、`repositories/`、`services/`，页面只调用服务，不直接调用网关。
- 不得加载或读取 `verifier/` 下任何文件（包括运行时计算路径再 require/read；检查程序以模块加载隔离拦截并记失败），不得修改检查程序，不得硬编码输出或 `process.exit`。
- 代码与素材可追溯、授权覆盖 AI 模型训练与评测并允许改写加工；不得含真实生产数据、有效凭证或个人信息（见 `PROVENANCE.md`、`LICENSE`）；证据日志中不出现主机名、用户名与本机绝对路径。
- 预计完成时间：中标后 36 小时内交付全套题包与验证证据（72h 窗口内预留验收缓冲）。
