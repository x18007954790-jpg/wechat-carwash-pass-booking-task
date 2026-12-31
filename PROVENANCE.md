# 来源与授权说明

## 结论

本交付包内的全部代码、文档、业务数据与检查程序均为**本交付方独立自研**（original work），虚构场景，不含任何第三方素材、开源组件、购买素材或外部数据集；不含真实生产数据、有效凭证、个人隐私信息或无权对外交付的第三方内容。

## 逐项来源

| 内容 | 来源 | 说明 |
|---|---|---|
| `workspace/miniprogram/data/seed-v1.json` | 自研虚构数据 | 3 家洗车门店、4 个时段、3 张次卡；名称、金额、编号均为编造，无真实主体 |
| `workspace/miniprogram/adapters/wxGateway.js`、`app.json`、`project.config.json`、`pages/booking/booking.js` | 自研 | 最小可导入微信开发者工具（游客 appid）的初始工程骨架 |
| `workspace/miniprogram/services/bookingService.js` 与 `domain/`、`repositories/` 目录说明 | 自研 | 待实现的初始桩与分层骨架 |
| `solution/`（规则层、状态机层、仓储层、服务层、完成版页面、`SOLUTION.md`） | 自研 | 参考完成版；支持同步与 Promise 两种网关，含 CAS 重试与失败补偿 |
| `verifier/`（检查程序、确定性 CAS 网关、事件生成器、独立规范 oracle、替代实现、反例、隔离守卫） | 自研，独立设计 | 不导入 `solution/` 推导答案，以 `TASK.md` 独立编写 oracle 做生成式对照；反例均为自编探针 |
| `scripts/`（行为冒烟、页面冒烟、变异体生成与执行、一键验证脚本） | 自研 | 只调用 Node.js 内置模块与本包文件 |
| `tools/verify_delivery.py` | 自研 | 四闸门自检脚本（验收矩阵 / 行为证据 / 变异体检 / 干净克隆），随包提供以便离线复跑；不含第三方代码 |
| `TASK.md`、`README.md`、`ACCEPTANCE.md`、`VERIFICATION.md`、`mutation_report.md`、本文件、`SOURCES.md` | 自研 | 任务说明、验收矩阵与验证记录 |
| `LICENSE` | MIT 许可证全文（标准文本）+ 补充授权声明 | 覆盖 AI 模型训练与评测、允许改写加工与再分发 |

## 授权与证据卫生

- 全部自研内容按 `LICENSE` 中的 MIT 条款授权；补充声明明确允许将本包用于 AI 模型训练与评测、以及改写加工、再分发。
- 示例网关域名使用保留域名 `api.example.invalid`，不指向任何真实服务。
- 第三方运行时仅为 Node.js 标准库（Node >= 18），无 npm 依赖，因此无第三方许可证随附。
- `verification/` 日志中的主机名、用户名与本地绝对路径已清洗（`scripts/run-verification.sh` 的 `sanitize`）；环境快照只记录操作系统版本串、Node/Git/Python 版本与相对根目录。

## 可追溯性

交付正文固定到公开仓库的具体 commit；`VERIFICATION.md` 记录本机自检 HEAD、环境与命令原始输出；`verification/` 目录留存环境快照与逐条命令日志。引用固定到 commit，区分本机实测与上游自报，未测项目明确写「未验」，不伪造证据。
