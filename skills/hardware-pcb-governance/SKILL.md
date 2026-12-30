---
name: hardware-pcb-governance
description: >-
  Use this skill when designing, reviewing, auditing, or modifying schematics,
  BOMs, or 4-layer PCBs in EasyEDA (嘉立创EDA), especially for new boards,
  high-voltage isolated power supplies, SiC gate drivers, or multi-agent
  three-branch governance (research/design, implementation, independent audit).
  This is a guided (引导式, Human-in-the-Loop) Gate 0 through Gate 6 workflow
  with mandatory first-step user onboarding usage instructions before execution.
---

# Hardware & 4-Layer PCB Governance Skill (v1.1 · 引导式)

本 Skill 将 `PCB2`（800V 隔离反激四层电源板）与 `PCB4`（800V SiC 驱动四层子板）验证成功的**三权分立门禁制**沉淀为**强约束引导式（Human-in-the-Loop）**标准流程（**暂不做无人值守全自动端到端编排**）。v1.1 内置 **首次使用说明强制引导**、**3 点人类强制签字闸门**、**`JLCEDA_READONLY=1` 机械只读隔离**、**局部 ECO 回归通道**、**`update_checkpoint.py` 自动对账**、**`--mode screenshots` 一键五视图**与 **Gate 6 回板实测反哺闭环**。

> **必读强制规则**：启动本流程前必须同时遵守本插件 [rules/AGENTS.md](../../rules/AGENTS.md) 中的原理图美学、G1–G10 与器件选型/四层板核心规则。

---

## 零、首次使用强制引导规则（必先告知使用人）

- **触发条件**：当使用人首次启用本方案、发起新板立项、或未明确表示跳过说明时。
- **强制动作**：Agent 在执行**任何**立项脚本、修改原理图/BOM 或连接 EasyEDA 操作**之前**，**必须先向使用人简明播报核心使用说明**：
  1. **定位**：本方案是**强约束引导式**流程（人机协同分步放行，非全自动端到端黑盒流水线）；
  2. **流程**：按 `Gate 0 → Gate 6` 推进，采用 1 号（调研选型）/ 2 号（实施）/ 3 号（`JLCEDA_READONLY=1` 机械只读审计）三权分立；
  3. **3 处人类必签闸门**：`Gate 0.5`（原理图与选型冻结）、`Gate 2A`（布局 Scorecard ≥ 85 放行）、`Gate 5`（Gerber/BOM 投板下单，套数锁 `1`）；
  4. **环境检查**：嘉立创EDA 已连接 `Run API Gateway`（`49620–49629`），`jlceda` MCP Server 已加载最新 `dist/index.js`；
  5. **完整手册入口**：附上 [USAGE_GUIDE.md](./USAGE_GUIDE.md) 链接，并向使用人确认 **板卡名与拓扑类型 / 起始门禁阶段 / 是否已有现成工程与角色分工** 后再开始执行。
- **免重复条件**：若当前会话内已播报过说明，或使用人明确指令“跳过说明直接执行”，则不再重复播报。

---

## 一、三权分立角色与机械权限边界

| 角色 | 核心职责 | 硬性权限边界 |
| :--- | :--- | :--- |
| **1 号 Agent（调研与选型专家）** | 查阅共享知识库与一手原厂 PDF、器件电应力/热/$I^2 t$/偏压计算、LTspice 仿真、LCSC 商品页核页、撰写研究规范。 | 对 EasyEDA **仅只读**（推荐挂载 `JLCEDA_READONLY=1`）；结论附已归档 PDF 页码/公式。 |
| **2 号 Agent（方案与实施工程师）** | 编制书面行动方案、跑通离线几何预检、**获门禁放行后**修改原理图/BOM/PCB、执行 DRC 与 G1–G8 自检、记录卡点。 | **严禁先改后补**（未获书面 `PASS` 及人类必签节点批准严禁写 PCB）。 |
| **3 号 Agent（独立第三方审计官）** | 直接对用户负责；立项审核方案、逐级门禁裁决、独立复跑官方 DRC/网表/几何校验与分层截图目视验收、拥一票否决权（`VETO/REJECT`）。 | **机械强制 100% 只读**：启动 `tools/jlcmcp` 时设 `JLCEDA_READONLY=1`（或 `--readonly`），从注册层移除全部写/删及 `pcb_execute_code`。 |

---

## 二、八级门禁全闭环 SOP（Gate 0 → Gate 6）

新板立项首先运行脚手架脚本生成标准目录、`geom_rules.json`（按 `--profile` 自动配置 `min_slot_count` 等规则）、`Gate6_回板实测与反哺记录.md` 与 `checkpoint.json`：
```powershell
python skills/hardware-pcb-governance/scripts/init_board_workspace.py --dir <board_dir> --name <board_name> --profile <power_flyback|sic_driver|mixed>
```
模板文件：[audit_charter_template.md](./resources/audit_charter_template.md)、[checkpoint_schema.json](./resources/checkpoint_schema.json)、[blocker_log_template.md](./resources/blocker_log_template.md)、[gate6_bringup_template.md](./resources/gate6_bringup_template.md)。

| 门禁 | 核心任务与交付物 | 放行门禁（PASS Criteria） |
| :--- | :--- | :--- |
| **Gate 0**<br>基线冻结 | 初始化 `01_~06_`、`geom_rules.json`、`checkpoint.json`；执行 `run_eda_audit.mjs --mode snapshot` 确认真实启用层与基线图元/槽孔。 | 审核宪章冻结；基线 JSON 与 SHA-256 写入 `checkpoint.json`。 |
| **Gate 0.5**<br>原理图与选型预审 *(人类必签)* | 边界工况/故障态/最恶劣温升、脉冲二极管 $I^2 t$ 与封装瘦身、MLCC 偏压（`≥ 20×Ciss`）、跨品牌逐脚核验、LTspice 仿真、LCSC 核页、`sch_Drc` 与美学目检。 | 无硬伤且仿真收敛；**需用户签字冻结（`humanSignoffs["Gate 0.5"]=APPROVED`）**。 |
| **Gate 1**<br>原厂文献核验 | 先查 [PCB_Design_Rules_Library.md](../../docs/PCB_Design_Rules_Library.md) 与本项目已归档原厂手册，仅补缺最新官方 PDF（强制 `%PDF-` 魔数 + `> 50 KB` + 实读正文核标题）。 | 3 号独立校验原件真伪与引文页码 100% 真实。 |
| **Gate 2A / 2B**<br>布局方案与实板 *(2A 人类必签)* | **2A**：书面布局方案 + `verify_geometry_4layer.py --rules geom_rules.json` 全零错误 + 预演图 + **《布局评优打分卡》`≥ 85`**。<br>**2B**：落位实板，核翻面焊盘极性、G4 零差、G5 槽孔完好、Top/Bot 截图目视确认。 | 3 号独立复测通过；**2A 需用户签字放行**方可动板。 |
| **Gate 3A / 3B**<br>走线/铺铜/丝印 | **3A**：4 层分工、细脚 `0.45–0.60 mm` 短颈绕 `NC` 脚、Hammerstad-Jensen/Wadell 电感与 RLC 阻尼、去孤岛防窄颈预检全绿。<br>**3B**：实板落地 + 快照/几何全扫通过 + `L2` 零切割 + 隔离带零侵入。 | 所有 Mandatory Finding 闭环；G5 `layer=12` 槽孔完好。 |
| **Gate 4**<br>终审封卷 | `run_eda_audit.mjs --mode drc`（双模式 `[]`）+ `--mode g4`（100% 焊盘级 0 差异）+ `--mode g1-clean` + **`--mode screenshots --out-dir ...`** 导出 5 张分层图**肉眼复核丝印方向与 0 黄色 `X`**。 | 3 号独立签署 `FINAL PASS (SEALED)`。 |
| **Gate 5**<br>生产交付包 *(人类必签)* | 导出 Gerber/钻孔/坐标/BOM（核对采购替换料回写及上传套数锁定 `1`），输出装配工艺卡（尼龙 M3 柱、平剪+Kapton、禁 V-Cut、骨架卡尺复测）。 | **需用户签字批准下单（`humanSignoffs["Gate 5"]=APPROVED`）**。 |
| **Gate 6**<br>回板实测反哺 *(v1.1 新增)* | 按 `Gate6_回板实测与反哺记录.md` 实测 `SW_NODE` 尖峰、`V_BUS`/`R5`、栅极振铃、温升与骨架尺寸。 | 实测结论反向沉淀至 `本板优选料号表` 与 `PCB_Design_Rules_Library.md`。 |

---

## 三、局部 ECO 变更轻量回归通道（v1.1）

若在 Gate 3 之后发生局部换封装/换器件（如 `SMA → SOD-123FL`）或微调电路，无需推倒重来，按以下子流程增量回归并记入 `checkpoint.json` 的 `ecoHistory`：
1. 局部重跑 **Gate 0.5** 核对新器件电应力、脚位与 LCSC 现货；
2. 同步修改 SCH + BOM + PCB（保护 `Unique ID`，执行 `importChanges()`）；
3. 必跑 `run_eda_audit.mjs --mode g4`（`diffs === 0`）、`--mode drc`、`--mode g1-clean` 与 `verify_geometry_4layer.py` + 局部截图目检；
4. 用 `update_checkpoint.py` 自动更新证据哈希与门禁状态。

---

## 四、断线 / HTTP 429 无损接棒与自动对账协议

1. **自动回写检查点**（严禁仅凭手填伪造数据）：
   ```powershell
   python skills/hardware-pcb-governance/scripts/update_checkpoint.py `
     --checkpoint <board_dir>/checkpoint.json `
     --snapshot snapshot.json --drc drc_raw.json --g4 g4_diff.json --geom geom_report.json `
     --gate "Gate 4" --status SEALED --agent "Agent-3"
   ```
2. **新 Agent 接棒 SOP（30 秒恢复）**：首轮仅读 `checkpoint.json` 与 `卡点问题与解决方案记录.md` 末尾条目 → 跑一次只读 `run_eda_audit.mjs --mode snapshot` 核对图元数/槽孔 ID 与哈希 → 从 `nextAction` 无损续跑。

---

## 五、配套标准文档与工具

- **使用说明手册（新用户必读）**：[USAGE_GUIDE.md](./USAGE_GUIDE.md)
- **脚手架初始化**：[scripts/init_board_workspace.py](./scripts/init_board_workspace.py)（含 per-profile `geom_rules.json` 与 `Gate 6` 模板）
- **检查点自动对账器**：[scripts/update_checkpoint.py](./scripts/update_checkpoint.py)（自动解析工具 JSON 与计算 SHA-256）
- **通用只读快照 / DRC / G4 / G1 清场 / 一键五视图 CLI**：[tools/pcb_audit_kit/run_eda_audit.mjs](../../tools/pcb_audit_kit/run_eda_audit.mjs)
- **通用四层全几何预检器**：[tools/pcb_audit_kit/verify_geometry_4layer.py](../../tools/pcb_audit_kit/verify_geometry_4layer.py)
- **增强修复版 EasyEDA MCP 服务**：[tools/jlcmcp/](../../tools/jlcmcp/README.md)（支持 `JLCEDA_READONLY=1` / `--readonly` 机械只读隔离、Wadell/Hammerstad-Jensen 阻抗、按类型安全删除、SCH↔PCB 自动切页 G4）
