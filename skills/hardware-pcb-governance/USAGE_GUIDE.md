# Hardware PCB Governance v1.1 使用说明（新用户必读）

> **方案定位**：本方案为**强约束引导式（Human-in-the-Loop）四层 PCB 三权分立治理流程**，**不是**“输一句话就无人值守一键出 Gerber”的全自动端到端流水线。所有关键设计、换料、布局放行与投板下单均按门禁分步推进、由使用人拍板确认，易错的验板/对账/清场/截图环节则由确定性脚本自动执行。

---

## 一、开始前环境准备（3 项检查）

1. **嘉立创EDA专业版（EasyEDA）**：打开目标工程，确认 `Run API Gateway` 扩展已连接（本地 Bridge 端口 `49620–49629`）。
2. **MCP 服务就绪**：确认 `jlceda` MCP Server 已加载最新编译产物（`tools/jlcmcp/dist/index.js`）；如需开启 **3 号独立审计官**，建议在独立会话中设置环境变量 **`JLCEDA_READONLY=1`**（或启动参数 `--readonly`），从工具注册层机械禁用所有写/删及 `pcb_execute_code`。
3. **明确板卡信息**：确定板卡名称、目录路径、拓扑类型（`power_flyback` / `sic_driver` / `mixed`）及当前起始门禁阶段。

---

## 二、四步标准使用流程

### 第 1 步：立项初始化
运行脚手架脚本一键创建 `01_~06_` 标准目录、按拓扑生成的 `geom_rules.json`、审核宪章、卡点台账、`Gate 6` 回板记录表与 `checkpoint.json`：
- 生成后请第一时间把本板的**真实板框、高压隔离带与安装孔禁铜圆坐标**填入 `04_第三方审核方案与监控报告/geom_rules.json`。

### 第 2 步：按 `Gate 0 → Gate 6` 分步推进（三权分立）
- **1 号 Agent（调研与选型专家）**：查共享知识库与一手原厂 PDF、算电应力/热/$I^2 t$/MLCC 偏压、做 LTspice 仿真、核 LCSC 现货页；对 EDA **仅只读**。
- **2 号 Agent（方案与实施工程师）**：先写书面行动方案并跑通离线预检；**获放行后**再修改原理图/BOM/PCB，跑自检并如实记卡点。
- **3 号 Agent（独立第三方审计官）**：对 EDA **100% 机械只读**（`JLCEDA_READONLY=1`）；独立复跑 DRC/G4/几何校验并目视审查分层截图，拥一票否决权（`VETO/REJECT`）。
- **局部 ECO 变更**：Gate 3 之后若发生局部换封装/换器件，无需推倒重来，走“局部重跑 Gate 0.5 → 同步 SCH/BOM/PCB → 重跑 `g4` / `drc` / `g1-clean` / 局部截图 → `update_checkpoint.py`”轻量回归通道。

### 第 3 步：牢牢把住 3 处“人类强制签字闸门”
| 必签闸门 | 签字前您应确认的内容 |
| :--- | :--- |
| **Gate 0.5（原理图与选型冻结）** | 选型计算、LTspice 仿真波形、LCSC 现货与无停售错号、`sch_Drc` 与原理图美学目检图 |
| **Gate 2A（布局方案放行）** | 书面布局方案、`verify_geometry_4layer.py` 全零错误、布局评优打分卡 **Scorecard ≥ 85 分** |
| **Gate 5（投板与 BOM 下单）** | Gerber/钻孔/BOM、替换料已反向回写 EDA、装配工艺卡（**立创合并总量表配单套数锁定为 `1`，严禁填 `5`**） |

### 第 4 步：交付验收三联动作 & 断线无损接棒
- 每次重大改板交付前，务必跑齐 **`drc` → `g1-clean` → `screenshots`**，并肉眼查看 5 张分层图（确认丝印绝对阅读方向正立、物理铣槽可见、画布**零黄色 `X`**）。
- 遇到断线 / HTTP 429 / 换新会话时，新 Agent 只需读取 `checkpoint.json` 与 `卡点问题与解决方案记录.md` 末尾条目，再跑一次只读 `snapshot` 对账即可从 `nextAction` 30 秒无损续跑。
- 回板焊接调试完成后，按 `Gate6_回板实测与反哺记录.md` 把实测结果沉淀回 `Knowledge_Base/`。

---

## 三、常用 PowerShell 命令速查

```powershell
# 1. 新板立项初始化（按拓扑选择 power_flyback | sic_driver | mixed）
python skills/hardware-pcb-governance/scripts/init_board_workspace.py --dir <board_dir> --name <board_name> --profile <power_flyback|sic_driver|mixed>

# 2. 只读全量快照 / 双模式 DRC / 双向 G4 / G1 清场 / 一键五视图
node tools/pcb_audit_kit/run_eda_audit.mjs --mode snapshot --out snapshot.json
node tools/pcb_audit_kit/run_eda_audit.mjs --mode drc --out drc_raw.json
node tools/pcb_audit_kit/run_eda_audit.mjs --mode g4 --out g4_diff.json
node tools/pcb_audit_kit/run_eda_audit.mjs --mode g1-clean
node tools/pcb_audit_kit/run_eda_audit.mjs --mode screenshots --out-dir ./screenshots

# 3. 四层几何与安规离线全扫（有 ERROR 强制退出码 1）
python tools/pcb_audit_kit/verify_geometry_4layer.py --snapshot snapshot.json --rules geom_rules.json --json-out geom_report.json

# 4. 自动回写检查点与 SHA-256 证据哈希（保护冻结的 Gate 0 baseline）
python skills/hardware-pcb-governance/scripts/update_checkpoint.py --checkpoint <board_dir>/checkpoint.json --snapshot snapshot.json --drc drc_raw.json --g4 g4_diff.json --geom geom_report.json --gate "Gate 4" --status SEALED --agent "Agent-3"

# 5. 工具箱离线自测（绝不触碰真实 EasyEDA 窗口）
python tools/pcb_audit_kit/verify_geometry_4layer.py --self-test
node tools/jlcmcp/scripts/test-fixes.mjs
node tools/jlcmcp/scripts/smoke-bridge.mjs
```

---

## 四、首次开工前，请先确认这 3 个问题

1. **板卡名称与拓扑类型**：叫什么名字、目录放在哪里？属于 `power_flyback`（反激电源）、`sic_driver`（SiC 驱动）还是 `mixed`（混合板）？
2. **当前起始阶段**：是从 `Gate 0` 全新立项，还是接手已有原理图/PCB（具体从哪个门禁开始）？
3. **现成工程与角色分工**：嘉立创EDA 中是否已建好工程并连上 Bridge？本会话是担任主控/实施，还是独立只读审计（3 号 Agent）？

> 详细门禁标准与 VETO 红线见 [SKILL.md](./SKILL.md)；完整设计规范见 [PCB_Design_Rules_Library.md](../../docs/PCB_Design_Rules_Library.md) 与 [rules/AGENTS.md](../../rules/AGENTS.md)。
