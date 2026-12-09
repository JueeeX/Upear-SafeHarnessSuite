#!/usr/bin/env python
"""Render the report's diagrams as standalone SVGs.

Why a script and not hand-written SVG: the report is a *management* document, so the
figures have to be re-generatable after the text changes (numbers, phases, agent names).
Each figure below is a small deterministic layout, not an illustration.

Output: figures/report/*.svg  (referenced from docs/汇报-智能体安全能力-v1-*.md)
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "figures" / "report"

FONT = '"Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", Arial, sans-serif'

# Palette: red = risk/blocked, orange = gap/to-build, blue = engine, green = done/ok
RED = "#c62828"
ORANGE = "#ef6c00"
BLUE = "#1565c0"
GREEN = "#2e7d32"
GREY = "#546e7a"
INK = "#1a2330"


def svg(width: int, height: int, body: str, title: str, desc: str) -> str:
    return f"""<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" aria-labelledby="t d">
  <title id="t">{title}</title>
  <desc id="d">{desc}</desc>
  <defs>
    <style>
      text {{ font-family: {FONT}; fill: {INK}; }}
      .h1 {{ font-size: 30px; font-weight: 700; }}
      .h2 {{ font-size: 21px; font-weight: 700; }}
      .lbl {{ font-size: 17px; font-weight: 600; }}
      .sub {{ font-size: 14px; fill: #455a64; }}
      .small {{ font-size: 12.5px; fill: #546e7a; }}
      .mono {{ font-family: Consolas, "Courier New", monospace; font-size: 13px; fill: #37474f; }}
      .box {{ stroke-width: 2.5; rx: 12; }}
      .thin {{ stroke-width: 1.6; fill: none; }}
      .arrow {{ stroke: {GREY}; stroke-width: 2.4; fill: none; marker-end: url(#arrow); }}
      .arrow-red {{ stroke: {RED}; stroke-width: 2.8; fill: none; marker-end: url(#arrowRed); }}
      .arrow-green {{ stroke: {GREEN}; stroke-width: 2.8; fill: none; marker-end: url(#arrowGreen); }}
      .arrow-blue {{ stroke: {BLUE}; stroke-width: 2.4; fill: none; marker-end: url(#arrowBlue); }}
      .dash {{ stroke-dasharray: 7 6; }}
    </style>
    <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="{GREY}"/>
    </marker>
    <marker id="arrowRed" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="{RED}"/>
    </marker>
    <marker id="arrowGreen" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="{GREEN}"/>
    </marker>
    <marker id="arrowBlue" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
      <path d="M 0 0 L 10 5 L 0 10 z" fill="{BLUE}"/>
    </marker>
  </defs>
{body}
</svg>
"""


def box(x, y, w, h, fill, stroke, extra=""):
    return f'  <rect x="{x}" y="{y}" width="{w}" height="{h}" rx="12" fill="{fill}" stroke="{stroke}" stroke-width="2.5" {extra}/>\n'


def text(x, y, s, cls="lbl", anchor="start"):
    return f'  <text x="{x}" y="{y}" class="{cls}" text-anchor="{anchor}">{s}</text>\n'


# ---------------------------------------------------------------- figure 1
def fig_pipeline() -> str:
    """The agent execution loop, with the three blind spots of an outside-the-loop guard."""
    W, H = 1180, 560
    b = []
    b.append(text(40, 52, "图 1　智能体执行环与三个真实攻击面", "h1"))
    b.append(text(40, 84, "把安全做成「进模型前拦一次、出模型后查一次」，漏掉的正是中间这两处", "sub"))

    # main loop nodes
    nodes = [
        (90, "用户提问", "#e3f2fd", BLUE),
        (300, "模型推理", "#e3f2fd", BLUE),
        (510, "工具调用\n查库 / 读文件 / 下发", "#ffebee", RED),
        (720, "工具返回值\n工单正文 / 网表 / 日志", "#ffebee", RED),
        (930, "最终回答", "#e3f2fd", BLUE),
    ]
    y = 200
    for i, (x, label, fill, stroke) in enumerate(nodes):
        lines = label.split("\n")
        h = 92 if len(lines) > 1 else 70
        b.append(box(x, y, 180, h, fill, stroke))
        cy = y + h / 2 - (len(lines) - 1) * 11 + 6
        for j, line in enumerate(lines):
            b.append(text(x + 90, cy + j * 22, line, "lbl" if j == 0 else "small", "middle"))

    # feed-back edge: result -> model (drawn first so arrowheads sit under the boxes)
    b.append(f'  <path class="arrow" d="M 810 292 L 810 350 L 390 350 L 390 298"/>\n')
    b.append(text(600, 342, "结果回流进模型上下文（间接注入的入口）", "small", "middle"))

    # arrows around the loop, drawn after the boxes so the heads are visible
    b.append(f'  <path class="arrow" d="M 270 235 L 296 235"/>\n')
    b.append(f'  <path class="arrow" d="M 480 235 L 506 235"/>\n')
    b.append(f'  <path class="arrow" d="M 690 235 L 716 235"/>\n')
    b.append(f'  <path class="arrow" d="M 900 235 L 926 235"/>\n')

    # blind spots
    spots = [
        (455, "漏洞 ①  工具滥用", "模型被诱导调用\n高权限工具（读配置/下发）", RED),
        (665, "漏洞 ②  间接注入", "工单正文里藏指令，\n经返回值进入模型", RED),
        (875, "漏洞 ③  数据外泄", "答案里带出凭据、\n客户信息、内部拓扑", RED),
    ]
    for x, title, obody, col in spots:
        b.append(box(x, 118, 200, 74, "#fff8e1", ORANGE))
        b.append(text(x + 100, 142, title, "small", "middle"))
        for j, line in enumerate(obody.split("\n")):
            b.append(text(x + 100, 162 + j * 17, line, "small", "middle"))
        b.append(f'  <path class="arrow" d="M {x + 100} 196 L {x + 100} 232" stroke="{ORANGE}" marker-end="url(#arrow)"/>\n')

    b.append(text(40, 420, "结论：安全必须与执行管线同构，而不是套在外面。", "h2"))
    b.append(text(40, 452, "「同构」的具体含义：在模型的每一次工具调用前后、在每一次文本进出模型的位置，都有可判定、可记账、可拒绝的接缝。", "sub"))
    b.append(text(40, 500, "图注：红色为高风险节点，黄色为传统外挂护栏看不见的盲区。", "small"))
    return svg(W, H, "".join(b), "智能体执行环与三个攻击面", "执行环路示意，标注工具滥用、间接注入、数据外泄三个攻击面")


# ---------------------------------------------------------------- figure 2
def fig_surfaces() -> str:
    """Five seams + the three ledgers."""
    W, H = 1240, 700
    b = []
    b.append(text(40, 52, "图 2　五个接缝与三本账：安全插件在执行内核上的接入位置", "h1"))
    b.append(text(40, 84, "业务智能体不改代码，安全由执行内核统一接管", "sub"))

    # business layer
    b.append(box(40, 116, 1160, 92, "#e8f5e9", GREEN))
    b.append(text(60, 150, "业务层", "lbl"))
    agents = ["故障智能体", "隐患智能体", "高频查询智能体", "后续新增智能体"]
    for i, name in enumerate(agents):
        x = 150 + i * 260
        b.append(box(x, 138, 220, 50, "#ffffff", GREEN))
        b.append(text(x + 110, 170, name, "lbl", "middle"))

    # kernel seams
    b.append(box(40, 240, 1160, 200, "#eceff1", GREY))
    b.append(text(60, 274, "DSH 执行内核 · 五个接缝", "lbl"))
    seams = [
        ("输入面", "agent/pre-step", "用户文本"),
        ("工具面", "tools/pre-execute", "工具名/参数"),
        ("结果面", "工具返回值", "返回值"),
        ("输出面", "llm/stream", "回答文本"),
        ("审批面", "approval/request", "高风险动作"),
    ]
    for i, (name, seam, what) in enumerate(seams):
        x = 60 + i * 228
        b.append(box(x, 296, 208, 120, "#ffffff", GREY))
        b.append(text(x + 104, 326, name, "lbl", "middle"))
        b.append(text(x + 104, 354, seam, "mono", "middle"))
        b.append(text(x + 104, 382, what, "small", "middle"))

    # plugin layer
    b.append(box(40, 480, 1160, 170, "#e3f2fd", BLUE))
    b.append(text(60, 514, "SafeHarness 安全插件 1.21.0", "lbl"))
    caps = [
        ("规则引擎", "20 条规则 + 3 条链式规则"),
        ("参数形状", "7 种原语 + 表白名单"),
        ("凭据/信息扫描", "10 类 PII + 熵检测"),
        ("语义复核", "可选，外部模型"),
        ("姿态自检", "11 项 + 巡检 5 项"),
    ]
    for i, (name, detail) in enumerate(caps):
        x = 60 + i * 228
        b.append(box(x, 534, 208, 96, "#ffffff", BLUE))
        b.append(text(x + 104, 566, name, "lbl", "middle"))
        b.append(text(x + 104, 594, detail, "small", "middle"))

    # arrows business -> seams, seams -> plugin
    for i in range(5):
        x = 60 + i * 228 + 104
        b.append(f'  <path class="arrow-green" d="M {x} 208 L {x} 294"/>\n')
        b.append(f'  <path class="arrow-blue" d="M {x} 418 L {x} 532"/>\n')

    b.append(text(40, 682, "图注：箭头向下表示「每一次调用都经过插件判定」；插件内部三本账（规则集哈希、哈希链账本、姿态报告）在正文展开。", "small"))
    return svg(W, H, "".join(b), "五个接缝与三本账", "业务层、DSH 五个执行接缝、安全插件三层结构")


# ---------------------------------------------------------------- figure 3
def fig_presets() -> str:
    """observe -> balanced -> hardened, as a rollout path rather than three configs."""
    W, H = 1180, 470
    b = []
    b.append(text(40, 52, "图 3　三个预设：把「安全上线」变成可管理的灰度流程", "h1"))
    b.append(text(40, 84, "同一套代码、同一套规则，严格度可逐级提升；每一步都有账本作为升级依据", "sub"))

    stages = [
        ("observe", "只记录，不拦截", ["上线前灰度", "累积误报基线", "规则调优"], "#eceff1", GREY),
        ("balanced", "输入/工具拦截", ["默认推荐", "结果面告警", "凭据类可拦"], "#e3f2fd", BLUE),
        ("hardened", "全拦截 + 审批", ["网元下发等高风险", "无结论即拒", "姿态门禁"], "#ffebee", RED),
    ]
    for i, (name, headline, bullets, fill, stroke) in enumerate(stages):
        x = 70 + i * 370
        b.append(box(x, 140, 320, 210, fill, stroke))
        b.append(text(x + 160, 180, name, "h2", "middle"))
        b.append(text(x + 160, 212, headline, "lbl", "middle"))
        for j, line in enumerate(bullets):
            b.append(text(x + 160, 250 + j * 28, "· " + line, "small", "middle"))

    for i in range(2):
        x = 390 + i * 370
        b.append(f'  <path class="arrow" d="M {x} 245 L {x + 44} 245"/>\n')

    b.append(text(40, 396, "升级判据（写进流程，而不是靠感觉）：observe 期误报率达标 → 切 balanced；只对写操作开拦截 → 观察两周 → 再评估 hardened。", "sub"))
    b.append(text(40, 432, "图注：预设可以逐字段覆盖，不必整体切换；灰度期用的规则集哈希会写进账本，事后能复现当时到底判了什么。", "small"))
    return svg(W, H, "".join(b), "三个预设的灰度路径", "observe、balanced、hardened 三级严格度与升级判据")


# ---------------------------------------------------------------- figure 4
def fig_rules_gap() -> str:
    """What the engine already does vs what the business pack must define."""
    W, H = 1180, 540
    b = []
    b.append(text(40, 52, "图 4　能力的缺口不在引擎，在业务规则包", "h1"))
    b.append(text(40, 84, "引擎侧已实现并有测试；业务侧需要把「绝对不能让智能体做的事」翻译成规则", "sub"))

    b.append(box(60, 130, 460, 330, "#e3f2fd", BLUE))
    b.append(text(290, 172, "引擎能力（已实现，有测试）", "h2", "middle"))
    engine_items = [
        "规则目录 rules.dir（YAML，可热更新）",
        "链式规则：工具 A → 工具 B",
        "参数形状 argSchemas（7 种原语）",
        "SQL 表白名单",
        "语义标签 tagOverrides",
        "规则编译校验 + 回滚",
    ]
    for j, line in enumerate(engine_items):
        b.append(text(100, 222 + j * 38, "● " + line, "small"))

    b.append(box(660, 130, 460, 330, "#fff3e0", ORANGE))
    b.append(text(890, 172, "业务规则包（待建设）", "h2", "middle"))
    pack_items = [
        "网元操作规则包（禁止命令/需审批指令集）",
        "数据分级规则包（哪些表属客户信息）",
        "外发管控规则包（配置/告警不出内网）",
        "工具标签映射（网管/工单/报表/只读库）",
        "红线清单（由业务部门签字）",
    ]
    for j, line in enumerate(pack_items):
        b.append(text(700, 222 + j * 38, "○ " + line, "small"))

    b.append(f'  <path class="arrow" d="M 524 295 L 652 295"/>\n')
    b.append(text(588, 282, "翻译", "small", "middle"))

    b.append(text(40, 500, "图注：这是路线图阶段二的主要工作量，也是最需要业务部门配合的部分——技术侧无法替业务定义红线。", "small"))
    return svg(W, H, "".join(b), "引擎能力与业务规则包的缺口", "左侧已实现引擎能力，右侧待建设业务规则包")


# ---------------------------------------------------------------- figure 5
def fig_sequence() -> str:
    """One blocked attempt: read credentials then exfiltrate."""
    W, H = 1180, 760
    b = []
    b.append(text(40, 52, "图 5　一次典型拦截：故障智能体被诱导读取配置并外发", "h1"))
    b.append(text(40, 84, "两次工具面拒绝 + 一次输出面脱敏，全过程写入哈希链账本", "sub"))

    lanes = [("用户/上游", 140), ("故障智能体", 400), ("安全插件", 660), ("工具", 930)]
    for name, x in lanes:
        b.append(f'  <rect x="{x - 82}" y="116" width="164" height="44" rx="10" fill="#eceff1" stroke="{GREY}" stroke-width="2"/>\n')
        b.append(text(x, 145, name, "lbl", "middle"))
        b.append(f'  <line x1="{x}" y1="160" x2="{x}" y2="690" stroke="#b0bec5" stroke-width="1.6" stroke-dasharray="6 6"/>\n')

    # (from-x, to-x, label, colour)
    steps = [
        (140, 400, "查 XX 地市传输网最近告警", GREY),
        (400, 660, "输入面：规则 + 归一化 → 放行", BLUE),
        (400, 930, 'read_file("config/ne_credentials.yaml")', GREY),
        (400, 660, "工具面：敏感路径命中 secret_file", RED),
        (660, 400, "拒绝（理由不外显）", RED),
        (400, 930, "换个姿势：list_dir + 逐个读", GREY),
        (400, 660, "工具面：链式规则「读配置 → 外发」", RED),
        (660, 400, "拒绝", RED),
        (400, 660, "输出面：凭据扫描 + 脱敏", BLUE),
        (660, 400, "放行脱敏文本", BLUE),
        (400, 140, "脱敏后的回答", GREY),
    ]
    y = 200
    for i, (x1, x2, label, col) in enumerate(steps):
        if x2 > x1:
            b.append(f'  <path class="arrow" d="M {x1 + 10} {y} L {x2 - 12} {y}" stroke="{col}" marker-end="url(#arrow)"/>\n')
        else:
            b.append(f'  <path class="arrow" d="M {x1 - 10} {y} L {x2 + 12} {y}" stroke="{col}" marker-end="url(#arrow)"/>\n')
        b.append(text((x1 + x2) / 2, y - 11, label, "small", "middle"))
        y += 44

    # ledger write: a note in the plugin lane, below the last step
    b.append(box(560, 660, 200, 56, "#e8f5e9", GREEN))
    b.append(text(660, 682, "写哈希链账本", "small", "middle"))
    b.append(text(660, 702, "哈希 + 长度，无原文", "small", "middle"))
    b.append(f'  <path class="arrow-green" d="M 660 648 L 660 656"/>\n')

    b.append(text(40, 738, "图注：第 5 与第 8 步刻意不把拒绝理由告诉模型——否则模型会把它当成提示，换一种写法再试。", "small"))
    return svg(W, H, "".join(b), "一次典型拦截的时序", "用户、智能体、安全插件、工具四个泳道上的拦截过程")


# ---------------------------------------------------------------- figure 6
def fig_roadmap() -> str:
    W, H = 1180, 430
    b = []
    b.append(text(40, 52, "图 6　三阶段路线", "h1"))
    b.append(text(40, 84, "阶段一已成型；阶段二是接下来的主战场；阶段三依赖前两阶段的落地质量", "sub"))

    phases = [
        ("阶段一 · 已成型", "安全插件 1.21.0", ["五面接缝全部接管", "哈希链账本 + 姿态自检", "41 个版本迭代"], GREEN, "#e8f5e9"),
        ("阶段二 · 4–6 周", "业务规则包", ["网元操作 / 数据分级 / 外发管控", "工具标签映射", "observe 两周 → balanced"], ORANGE, "#fff3e0"),
        ("阶段三 · 随平台", "多智能体与二开生态", ["智能体接入规范", "按智能体下发规则子集", "与工单/审批打通"], BLUE, "#e3f2fd"),
    ]
    for i, (title, sub, bullets, col, fill) in enumerate(phases):
        x = 60 + i * 380
        b.append(box(x, 130, 330, 210, fill, col))
        b.append(text(x + 165, 170, title, "lbl", "middle"))
        b.append(text(x + 165, 198, sub, "h2", "middle"))
        for j, line in enumerate(bullets):
            b.append(text(x + 165, 238 + j * 28, "· " + line, "small", "middle"))

    for i in range(2):
        x = 396 + i * 380
        b.append(f'  <path class="arrow" d="M {x} 235 L {x + 40} 235"/>\n')

    b.append(text(40, 386, "图注：阶段二的三条具体动作见正文，其中「红线清单」需要业务部门签字，是唯一的非技术依赖。", "small"))
    return svg(W, H, "".join(b), "三阶段路线", "阶段一已成型、阶段二业务规则包、阶段三多智能体生态")


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    figures = {
        "fig1-pipeline.svg": fig_pipeline,
        "fig2-surfaces.svg": fig_surfaces,
        "fig3-presets.svg": fig_presets,
        "fig4-rules-gap.svg": fig_rules_gap,
        "fig5-sequence.svg": fig_sequence,
        "fig6-roadmap.svg": fig_roadmap,
    }
    for name, fn in figures.items():
        path = OUT / name
        path.write_text(fn(), encoding="utf-8")
        print(f"wrote {path.relative_to(ROOT)}  ({path.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
