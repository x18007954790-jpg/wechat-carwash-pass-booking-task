# 多门店洗车次卡与预约排队 · 功能开发题包

**面向谁、什么场景**：面向构造「真实开发场景全栈任务 / 用户轨迹」的编码评测数据集工程师，以及带新人做小程序预约功能与并发一致性训练的团队负责人。真实使用场景是：给一位工程师（或模型）一份只有骨架与虚构数据的微信小程序工程，要求他实现「次卡冻结 / 核销 / 过期退卡 + 多门店时段容量并发控制」，再用一套独立检查程序判定做没做对。

交付的是**用于编码评测与轨迹采集的 B5 题包**，不是代运营的洗车小程序。选题与「订单模块回调嵌套重构」「图书借阅」「球场预约」等业务规则、状态机、种子数据、网关和检查程序完全独立。

## 快速开始（第一步）

装好 Node.js 18 以上版本即可（本包零第三方依赖，不需要 `npm install`、不需要微信开发者工具、不需要网络）。第一步运行：

```bash
node verifier/verify.js solution/miniprogram/services/bookingService.js
```

终端打印 `node: v22.x.x, checks: 142, failures: 0` 与 `RESULT PASS`。看「不同正确实现能否都通过、不完整或取巧实现是否被拦下」：

```bash
node verifier/verify.js --fixtures
```

六个对照全部符合预期（`FIXTURES PASS (6 cases)`）：参考解与结构完全不同的替代实现 PASS；不完整实现、静态/动态规避探针、初始桩均 FAIL。

看真实页面路径（异步 `wx.request` 桩，用 `setTimeout` 风格的回调模拟）：

```bash
node scripts/page-smoke.js
```

初始工程在 `workspace/miniprogram/`（导入微信开发者工具游客 appid 可见骨架页）；参考完成版在 `solution/`，实现说明见 `solution/SOLUTION.md`。`data/seed-v1.json` 是 3 家虚构门店、4 个时段与 3 张虚构次卡。

## 包内有什么

| 目录 / 文件 | 内容 |
|---|---|
| `TASK.md` | 任务说明：背景、初始 workspace、评分接口、业务规则、页面要求与约束 |
| `workspace/` | 初始工程：种子数据、网关适配、页面骨架、待实现的 `services/bookingService.js` 桩与分层目录说明 |
| `solution/` | 参考完成版：规则层、状态机层、仓储层、服务层、页面与 `SOLUTION.md` |
| `verifier/` | 独立检查程序、确定性 CAS 网关、事件生成器、独立规范对照 oracle、替代正确实现、反例与隔离守卫 |
| `scripts/` | 行为冒烟、页面冒烟、6 个 P0/P1 变异体生成与执行、一键验证脚本 |
| `tools/verify_delivery.py` | 四闸门自检脚本（随包，离线可复跑） |
| `ACCEPTANCE.md` | 逐条验收要求 → 怎么验 → 证据在哪 |
| `VERIFICATION.md` | 本机真实运行记录：环境、命令、原始输出、退出码与结论 |
| `PROVENANCE.md` / `SOURCES.md` / `LICENSE` | 来源与授权说明 |

## 使用者会遇到的失败路径

打开页面时预约列表为空；预约按钮在异步返回前不重复发请求；时段已满时显示 `预约失败：SLOT_FULL` 且保留原有列表；并发冲突时 `slotReserve` 按版本号重试 3 次，仍失败则释放冻结次数；`bookingCreate` 失败时按 `slotRelease → passUnfreeze` 补偿，不留半条预约；过早核销提示 `TOO_EARLY`；次卡尚有冻结预约时过期退卡提示 `PASS_HAS_ACTIVE_HOLDS`。真实运行结果见 `VERIFICATION.md` 与 `verification/`。
