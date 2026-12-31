#!/usr/bin/env python3
"""WorkBuddy 交付前四闸门自检（从协作仓库质量指南与审核报告内化而来）。

用法: python verify_delivery.py <交付目录>
不修改交付物，只输出 PASS / WARN / FAIL 与具体缺失项。

四道闸门（优先级按 DSH 在 Issue #19 的复验经验排序）：
1. 需求/验收矩阵：每条验收标准 -> 怎么验 -> 证据在哪
2. 真实行为冒烟：环境、命令、原始输出、退出码、截图/行为日志，未测必须写"未验证"（最高优先，决定可宣称范围）
3. 统一证据口径 + 干净克隆最终闸门：HEAD、git status、LICENSE/来源声明、只留一个版本结论
4. 变异测试：仅作 verifier 体检（WARN 非阻断）；10 分钟内写不出就记未验证，不拖延交付
"""
import os
import re
import sys
import subprocess

ROOT = sys.argv[1] if len(sys.argv) > 1 else "."
if not os.path.isdir(ROOT):
    print("FAIL: 目录不存在:", ROOT)
    sys.exit(2)


def read(rel):
    p = os.path.join(ROOT, rel)
    return open(p, encoding="utf-8", errors="ignore").read() if os.path.isfile(p) else ""


def files():
    out = []
    for dp, _, fns in os.walk(ROOT):
        for fn in fns:
            out.append(os.path.relpath(os.path.join(dp, fn), ROOT).replace("\\", "/"))
    return out


ALL = files()
LOWER = "\n".join(ALL).lower()
results = []


def check(gate, name, ok, detail="", soft=False):
    level = "PASS" if ok else ("WARN" if soft else "FAIL")
    results.append((level, gate, name, detail))


# 闸门 1：验收矩阵
ac = read("ACCEPTANCE.md") or read("ACCEPTANCE_MATRIX.md") or read("README.md")
has_matrix = bool(re.search(r"验收|acceptance", ac, re.I)) and bool(
    re.search(r"\|.*\|.*\|", ac) or re.search(r"怎么验|验证方式|evidence", ac, re.I)
)
check("G1 验收矩阵", "每条要求->验证方式->证据位置", has_matrix,
      "在 ACCEPTANCE.md 或 README.md 写三列表")

# 闸门 2：真实行为证据
ver = read("VERIFICATION.md")
env = read("verification/environment.txt") or read("environment.txt")
behav = [f for f in ALL if f.startswith("verification/") and
         any(k in f.lower() for k in ("behavior", "smoke", "browser", "gui", "cdp", "screen", "shot"))]
raw = [f for f in ALL if "verification/" in f and f.endswith((".txt", ".log", ".json"))]
check("G2 行为证据", "环境快照", bool(env.strip()), "verification/environment.txt")
check("G2 行为证据", "真实行为/截图证据或显式未验", bool(behav) or ("未验" in ver),
      "verification/ 下放行为脚本输出与截图；确实测不了就唯一注明'未验'")
check("G2 行为证据", "命令原始输出与退出码", len(raw) >= 1 and bool(re.search(r"exit|退出码|\b0\b", ver)),
      "VERIFICATION.md 写明命令、退出码与原始输出路径")

# 闸门 2b：给人用（不是只给 AI 评审看）
# 注：评审是 AI，但需求来自真实用户与真实场景。脚本只能查"有没有写/有没有测"，
# 文案是否说人话、第一步是否走得通，必须由自己真的以用户身份走一遍。
user_view = ver + "\n" + read("README.md") + "\n" + (read("USER_GUIDE.md") or "")
has_user_story = bool(re.search(r"谁用|面向|使用场景|用户故事|真实场景", user_view))
check("G2b 给人用", "写明谁用、什么场景、解决什么问题", has_user_story,
      "在 README/VERIFICATION 顶部用一两句说清真实用户与场景，不写工程黑话")
has_first_step = bool(re.search(r"第一步|首次打开|上手|怎么用|入门|快速开始", user_view, re.I))
check("G2b 给人用", "首次打开到完成核心任务的操作路径", has_first_step,
      "写清第一步点什么、看到什么，配套关键路径截图/录屏")
has_fail_path = bool(re.search(r"空状态|失败|出错|错误提示|恢复|重新导入|异常", ver))
check("G2b 给人用", "失败/空状态有提示与恢复路径", has_fail_path,
      "至少验证一条用户会遇到的失败路径（无数据/导入错误/格式不对），确认有可读提示且能恢复")
has_jargon = bool(re.search(r"verifier|pytest|mutant|DOM 桩|jsdom|render", read("README.md"), re.I))
check("G2b 给人用", "README 面向使用者而非开发者自嗨", not has_jargon,
      "README 开头先讲用户怎么用；实现与测试细节放到 VERIFICATION 或 DEV.md", soft=True)

# 闸门 3：变异测试
mut = read("mutation_report.md") or read("verification/mutation_report.md") or read("VERIFICATION.md")
check("G3 变异体检(软)", "P0/P1 变异体与拦截结果", bool(re.search(r"变异|mutant", mut, re.I)) and
      bool(re.search(r"拦截|fail|失败|caught", mut, re.I)),
      "只对最高风险 1 个 guard 做廉价变异；写不出就明确记未验证，不拖延交付", soft=True)

# 闸门 4：干净克隆与口径一致
git = os.path.join(ROOT, ".git")
head = ""
if os.path.isdir(git) or os.path.isfile(git):
    try:
        head = subprocess.check_output(["git", "-C", ROOT, "rev-parse", "HEAD"], text=True).strip()
        dirty = subprocess.check_output(["git", "-C", ROOT, "status", "--porcelain"], text=True).strip()
    except Exception:
        dirty = "unknown"
    check("G4 最终闸门", "工作树干净", dirty == "", dirty[:120])
    # 记录 HEAD：当前 HEAD 的短 hash 出现在 VERIFICATION.md 即通过；
    # 若当前 HEAD 是公开仓库在内容提交之上追加的回填提交（提交无法包含自身 hash），
    # 则接受「VERIFICATION.md 中记录的某个 commit 是当前 HEAD 的祖先」，并在明细中注明。
    if head:
        ok_head = head[:12] in ver
        detail = "HEAD=" + head[:12]
        if not ok_head:
            for cand in sorted(set(re.findall(r"\b[0-9a-f]{12,40}\b", ver)), key=len, reverse=True):
                try:
                    subprocess.check_output(["git", "-C", ROOT, "cat-file", "-e", cand + "^{commit}"],
                                            stderr=subprocess.DEVNULL)
                    subprocess.check_output(["git", "-C", ROOT, "merge-base", "--is-ancestor", cand, "HEAD"],
                                            stderr=subprocess.DEVNULL)
                except Exception:
                    continue
                ok_head = True
                detail = ("HEAD=" + head[:12] + "；记录 commit " + cand[:12] +
                          " 是当前 HEAD 的祖先（公开仓库在内容提交之上另有回填提交）")
                break
            if not ok_head:
                detail += "；VERIFICATION 未记录当前 HEAD 或其祖先 commit（浅克隆请改用完整克隆）"
        check("G4 最终闸门", "VERIFICATION 记录 HEAD", ok_head, detail)
    else:
        check("G4 最终闸门", "VERIFICATION 记录 HEAD", False, "无法读取 HEAD")
else:
    check("G4 最终闸门", "git 仓库存在", False, "无 .git，无法核对 HEAD 与干净克隆")

lic = any("licen" in f.lower() for f in ALL)
prov = any("provenance" in f.lower() or "sources" in f.lower() for f in ALL)
check("G4 最终闸门", "LICENSE 全文", lic, "需要完整授权文本，不只是摘要")
check("G4 最终闸门", "来源/授权声明", prov, "PROVENANCE.md 列清自研与第三方来源")

# 文档口径一致性：不能同时出现互相矛盾的 GUI 结论
gui_claims = re.findall(r"(GUI[^。\n]{0,40}(?:通过|已验|未验|失败))", ver)
check("G4 口径一致", "GUI/实机结论唯一", len(set(gui_claims)) <= 1,
      "发现多份冲突结论：" + " / ".join(gui_claims[:3]) if len(set(gui_claims)) > 1 else "")

fails = [r for r in results if r[0] == "FAIL"]
warns = [r for r in results if r[0] == "WARN"]
print("交付四闸门自检:", ROOT)
for level, gate, name, detail in results:
    print(f"  [{level}] {gate} · {name}" + (f" -> {detail}" if detail else ""))
print(f"结果: {len(results)-len(fails)-len(warns)}/{len(results)} 通过, {len(fails)} 项必补, {len(warns)} 项建议")
sys.exit(1 if fails else 0)
