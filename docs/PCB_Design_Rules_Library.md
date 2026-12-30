# 四层 PCB 设计规范与 EasyEDA 避坑技术库

> 本文档为 [rules/AGENTS.md](../rules/AGENTS.md) 的详细技术参考手册，完整沉淀 `PCB2`（`Flyback_ISO_Power_V0.1`）与 `PCB4`（`Driver_Board_PCB4_Overnight`）两轮实战量化数据与平台踩坑解法。

---

## 一、嘉立创免费 4 层叠层参数与寄生公式

| 叠层型号 | Prepreg ($H_1/H_2$) | Core ($H_{\text{core}}$) | `W=1.50 mm` 微带线 ($Z_0 / L'$) | `L1→L2` 单孔电感 (`d=0.3mm`) | `L1→L3` 跨芯孔电感 |
| :--- | :---: | :---: | :---: | :---: | :---: |
| **`JLC04161H-7628`**（免费常规） | `0.2104 mm` | `1.0650 mm` | `19.23–19.56 Ω` / `0.124–0.126 nH/mm` | **`0.085 nH`** | `0.988–1.050 nH` (`11.7–12.4×`) |
| **`JLC04161H-3313`**（优选低感） | `0.110 mm` | `1.265 mm` | `11.28 Ω` / `0.075 nH/mm` (`-40%`) | **`0.030 nH`** | `~1.05+ nH` |

- **宽微带线模型**：凡 $W/H > 2$ 一律使用 **Hammerstad-Jensen 精确公式**（已固化于 `tools/jlcmcp/src/calculators.ts`）；窄线近似 `87/√(Er+1.41)·ln(5.98H/(0.8W+T))` 在 `W=1.8mm/H=0.21mm` 下会给出 `-5.8 Ω` 负阻抗。
- **过孔电感公式**（`TI SLLA284G` Eq.2）：$L_{\text{via}}[\text{nH}] = 5.08 h_{\text{in}} [\ln(4 h_{\text{in}}/d_{\text{in}})+1]$。
- **二阶 RLC 阻尼**（`TI SLUA618A` Eq.15）：要求 $Q = \frac{1}{R}\sqrt{L/C_{\text{iss}}} \le 0.70$；`PCB4` 关断态 $R=3.35\,\Omega, C_{\text{iss}}=2.5\text{ nF} \Rightarrow L_{\text{tot,max}}=13.7\text{ nH}$，扣外部 `6.5 nH` 后锁定 **`L_PCB ≤ 6.50 nH`**（终板实测 `7628: 5.81/5.24 nH`、`3313: 4.74/4.31 nH`）。

---

## 二、`PCB2`（隔离反激电源板）实战指标与 V0.2 改进备忘

- **核心结论**：`L15 = GND_PRI / VEE2`、`L16 = VIN_PRI / KS_COM`（LTspice `571,543` 步实测对比反铺：整流振铃降 **`3.03×`** `50.3 vs 152.7 mV`，共模位移电流降 **`125.7×`** `9.32 µA vs 1.17 mA`）。
- **关键节点挖空**：`ISO_800V ×4`（内层净距 `8.407 mm`）+ `RFB_L15 ×1`（`91 kΩ` 零电容）+ `SEC_A`（`L15/L16` 双层挖空防 $N^2=9\times$ 放大）；`SW_NODE` 下保留完整 `GND_PRI`。
- **外层策略**：`outer_pours = 0`，仅 5 处局部 LDO 热填充（`L2 VCC2` 保持精确倒 T 避让 `D1.1/D2.2`，严禁合并成外接大矩形；`U5` 仅底层散热 `0` 穿层孔）。
- **V0.2 若改版优先修补 4 项**：
  1. 合并 `SEC_A` 两块内层挖空消除中间 `0.762 mm` 铜舌；
  2. 肉眼归正顶层 `+5V / R5` 倒置与 `270°` 位号，移开 `C10` 过孔压字；
  3. 规整 7 颗 1P 电源单针至 `2.54 mm` 整数格并内缩 `JP1/JP2` 距板边 `≥ 1.0 mm`；
  4. 将 `V[29]/V[0]/V[1]/V[4]/V[2]` 5 颗紧邻焊盘过孔外拉至 `≥ 0.15 mm`。

---

## 三、`PCB4`（800V SiC 驱动子板）三轮演进与量化标准

- **演进路径**：`Rev 1 (30 Top / 2 Bot, 4.93/5.25 nH)` → `Rev 2 (23 Top / 9 Bot, 4.28/4.68 nH)` → **`Rev 3 (21 Top / 11 Bot, D1=DSK34 SOD-123FL, SPEC-01 3.77/3.99 nH)`**。
- **关键规律**：
  1. `100 nF`（SRF `16.9 MHz`）锁 Top 紧贴 IC（`L1→L2 = 0.085 nH`）；`1/10 µF`（SRF `3.15 MHz`）迁 Bottom 紧贴 `L3`（`L4→L3 = 0.085 nH`，比 `L1→L3` 降感 `12.4×`）；
  2. 保护级 `D2/D3 > R8/C11 > R7` 集中放 Bottom 3 列直连 `H1` 双面 PTH（**0 新增信号过孔**），Top 输出级仅剩 3 条 `0°` 水平超级直道；
  3. `U3.4/U3.6` 须 `0.55 mm` 短颈右引至 `X=43.10` 绕开 `U3.5 (NC)` 再扩宽；`L3_VEE2` 左竖干 `3.10 mm` 拉直消除窄颈；
  4. 双段 `Layer 12 MULTI` 物理铣槽宽 `2.00 mm`（`SLOT1/SLOT2`）保留 `3.0/4.0/3.0 mm` 三连桥；绕槽端爬电 `10.34 mm`；副边 `SCREW1` 尼龙 M3 柱 + 全 4 层退让 `≥ 4.70 mm`。

---

## 四、EasyEDA Pro API 十大隐蔽陷阱速查

| # | 陷阱现象 | 根因 | 标准解法 |
| :-: | :--- | :--- | :--- |
| 1 | 未布线跑 DRC 后满屏黄色 `X` | UI 标记持久化 | 交付前 `save → close → reopen`（G1） |
| 2 | `NetFlag.modify({net})` 静默分裂网络 | API 不更新电气网名 | 删旧重建 + `sch_Drc` + G4（G3） |
| 3 | 删建器件导致布局重置/丢网 | `Unique ID` 断裂 | 原地 `modify` + 换料 `importChanges` 核 `Channel ID`（G2/G8） |
| 4 | 无过滤删填充误删物理隔离槽 | `Layer 12 MULTI` 槽是 `PCB_PrimitiveFill` | 硬编码铜层白名单 `Set([1,2,15,16])` + `primitiveLock=true`（G5） |
| 5 | DRC 自检误报 `0` 错误（`VETO-LOG-01`） | 错遍历 `group.children`（实际为 `item.name/count/list`） | 直接原始输出官方双模式数组（G6） |
| 6 | 24 颗位号重开后静默回滚（`[B9]`） | 内嵌封装改 `Attribute` 未标脏父器件 | 父器件 `±0.1 mil` 零净位移标脏 + 重开验真（G7） |
| 7 | `Layer 4` 自定义丝印变反字 | 引擎自动底面镜像，再传 `mirror:true` 负负得正 | Top/Bot 均传 `rot:0, reverse:false, expansion:0, mirror:false`（G7） |
| 8 | JSON `attr_rot` 合规但实图 `+5V/R5` 倒置 | 封装相对旋转叠加 | 强制肉眼看分层渲染图核绝对阅读角（G7） |
| 9 | Bridge 报错 `EPCB_LayerId is not defined` | `eval` 沙盒未注入 TS 枚举 | 先查 `pcb_Layer.getAllLayers()` 用数字层号（G8） |
| 10 | `fill.getState_Polygon()` 抛 `TypeError` | `Fill/Pour` 几何 getter 名不同 | 改用 `getState_ComplexPolygon()`（G8） |
