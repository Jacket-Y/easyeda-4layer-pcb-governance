# `tools/pcb_audit_kit` — 通用四层 PCB 验收工具箱

沉淀自 `PCB2`（隔离反激电源板）与 `PCB4`（800V SiC 驱动板）实战排雷，彻底替代一次性临时校验脚本。

## 1. `run_eda_audit.mjs`（零依赖 Node.js 18+ CLI）

自动扫描 `127.0.0.1:49620-49629` 并优先选择 `edaConnected === true` 的健康桥接端口。

```powershell
# 1) 只读导出标准化全量快照（真实启用铜层、ComplexPolygon、G5 槽孔、Channel ID）
node tools/pcb_audit_kit/run_eda_audit.mjs --mode snapshot --out snapshot.json

# 2) 官方双模式 DRC 原始数组直读（严禁手写 group.children 解析器）
node tools/pcb_audit_kit/run_eda_audit.mjs --mode drc --out drc_raw.json

# 3) G4 100% 焊盘级 SCH <-> PCB 一致性交叉审计（自动切换 SCH page[0] ↔ PCB 并等待就绪）
node tools/pcb_audit_kit/run_eda_audit.mjs --mode g4 --out g4_diff.json

# 4) G1 画布清场（save -> close -> reopen -> waitForDocumentReady -> zoomToAllPrimitives）
node tools/pcb_audit_kit/run_eda_audit.mjs --mode g1-clean

# 5) G7 一键导出 5 张分层高清渲染图（01_all / 02_L1_top / 03_L2_inner1 / 04_L3_inner2 / 05_L4_bot）
node tools/pcb_audit_kit/run_eda_audit.mjs --mode screenshots --out-dir ./screenshots
```

## 2. `verify_geometry_4layer.py`（通用四层几何预检器）

同时兼容 `run_eda_audit.mjs` 快照与旧版 `_pcb2_final_live_audit.json` 格式，支持 `ELLIPSE/OVAL/RECT/NGON/POLYGON`、旋转矩形/`CARC`/`C`/多轮廓 `ComplexPolygon`、`Region` 挖空扣减、`arcs` 圆弧离散、C/L 形铜皮局部窄颈扫描及全图元隔离带/禁铜圆校验。发现任意 `ERROR` 强制返回退出码 `1`。

```powershell
# 内置全套历史陷阱与边界自测
python tools/pcb_audit_kit/verify_geometry_4layer.py --self-test

# 对实板快照执行全量体检
python tools/pcb_audit_kit/verify_geometry_4layer.py --snapshot snapshot.json --rules geom_rules.json --json-out geom_report.json
```

可通过 `--rules geom_rules.json`（由 `init_board_workspace.py --profile` 自动生成）覆盖 `library_silk_expansion_mm`、`bot_smd_to_th_error_mm`、`isolation_bands_mm`、`circular_keepouts_mm`、`courtyard_ignore_designators`、`non_soldered_th_regex`、`board_bounds_mm`、`min_slot_count` 等参数。
