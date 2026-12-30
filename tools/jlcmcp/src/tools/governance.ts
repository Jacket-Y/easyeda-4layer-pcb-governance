/**
 * tools/governance.ts — 沉淀自 PCB2 / PCB4 实战的四层板安全治理 MCP 工具组
 *
 * 内置 G1 / G4 / G5 / G7 护栏：
 *  - pcb_get_full_snapshot: 只读全量快照（真实启用铜层、ComplexPolygon、G5 槽孔、Channel ID）
 *  - pcb_manage_designators: 批量修改位号属性并自动对内嵌封装执行 ±0.1 mil 零净位移标脏（根治 [B9] 回滚）
 *  - pcb_delete_copper_fills_safe: 硬编码铜层白名单 Set([1,2,15,16])，绝不误删 Layer 12 铣槽（G5）
 *  - pcb_run_drc_clean: 官方双模式 DRC 原始解析 + 可选自动 G1 清场重开
 *  - sch_pcb_g4_audit: 100% 焊盘级 SCH <-> PCB 一致性审计（Unique ID / Channel ID / 逐脚网名）
 */
import { z } from 'zod';
import { BridgeClient } from '../bridge-client.js';

export function registerGovernanceTools(server: any, bridge: BridgeClient, opts?: { readOnly?: boolean }) {
  const readOnly = Boolean(opts?.readOnly);
  server.tool(
    'pcb_get_full_snapshot',
    '只读导出 PCB 全量快照（真实启用铜层、板框、器件 Unique ID/Channel ID/焊盘、走线、过孔、ComplexPolygon 铺铜与填充、区分 Layer 12 铣槽、位号丝印）',
    {},
    async () => {
      const code = `
const layersRaw = (await eda.pcb_Layer.getAllLayers?.()) || [];
const enabledCopperLayers = layersRaw
  .filter((l) => [1, 2, 15, 16, 17, 18, 19, 20].includes(Number(l.id)) && Number(l.layerStatus) !== 0)
  .map((l) => ({ id: Number(l.id), name: l.name, type: l.type }));
const boardInfo = await eda.dmt_Board.getCurrentBoardInfo?.();
const compsRaw = (await eda.pcb_PrimitiveComponent.getAll?.()) || [];
const components = [];
for (const c of compsRaw) {
  const pid = c.getState_PrimitiveId();
  const pins = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId?.(pid)) || [];
  const other = c.getState_OtherProperty?.() || {};
  components.push({
    id: pid,
    des: c.getState_Designator?.() || '',
    uid: c.getState_UniqueId?.() || '',
    channelId: other['Channel ID'] || '',
    name: c.getState_Name?.() || '',
    layer: Number(c.getState_Layer?.() ?? 1),
    x: Number(c.getState_X?.() ?? 0),
    y: Number(c.getState_Y?.() ?? 0),
    rot: Number(c.getState_Rotation?.() ?? 0),
    locked: Boolean(c.getState_PrimitiveLock?.()),
    pins: pins.map((p) => ({
      id: p.getState_PrimitiveId?.() || '',
      num: String(p.getState_PadNumber?.() ?? ''),
      net: String(p.getState_Net?.() ?? ''),
      layer: Number(p.getState_Layer?.() ?? 0),
      x: Number(p.getState_X?.() ?? 0),
      y: Number(p.getState_Y?.() ?? 0),
      pad: p.getState_Pad?.() || null,
      rot: Number(p.getState_Rotation?.() ?? 0),
    })),
  });
}
const lines = ((await eda.pcb_PrimitiveLine.getAll?.()) || []).map((l) => ({
  id: l.getState_PrimitiveId(), net: l.getState_Net?.() || '', layer: Number(l.getState_Layer?.() ?? 0),
  sx: Number(l.getState_StartX?.() ?? 0), sy: Number(l.getState_StartY?.() ?? 0),
  ex: Number(l.getState_EndX?.() ?? 0), ey: Number(l.getState_EndY?.() ?? 0),
  w: Number(l.getState_LineWidth?.() ?? 0),
}));
const vias = ((await eda.pcb_PrimitiveVia.getAll?.()) || []).map((v) => ({
  id: v.getState_PrimitiveId(), net: v.getState_Net?.() || '',
  x: Number(v.getState_X?.() ?? 0), y: Number(v.getState_Y?.() ?? 0),
  d: Number(v.getState_Diameter?.() ?? 0), hd: Number(v.getState_HoleDiameter?.() ?? 0),
}));
const arcs = ((await eda.pcb_PrimitiveArc?.getAll?.()) || []).map((a) => ({
  id: a.getState_PrimitiveId(), net: a.getState_Net?.() || '', layer: Number(a.getState_Layer?.() ?? 0),
  sx: Number(a.getState_StartX?.() ?? 0), sy: Number(a.getState_StartY?.() ?? 0),
  ex: Number(a.getState_EndX?.() ?? 0), ey: Number(a.getState_EndY?.() ?? 0),
  arcAngle: Number(a.getState_ArcAngle?.() ?? 0),
  w: Number(a.getState_LineWidth?.() ?? 0),
}));
const readPoly = (p) => {
  const g = p.getState_ComplexPolygon?.() || p.getState_Polygon?.() || null;
  return g && typeof g.getSource === 'function' ? g.getSource() : g;
};
const pours = ((await eda.pcb_PrimitivePour.getAll?.()) || []).map((p) => ({
  id: p.getState_PrimitiveId(), net: p.getState_Net?.() || '', layer: Number(p.getState_Layer?.() ?? 0), poly: readPoly(p),
}));
const fills = ((await eda.pcb_PrimitiveFill.getAll?.()) || []).map((f) => ({
  id: f.getState_PrimitiveId(), net: f.getState_Net?.() || '', layer: Number(f.getState_Layer?.() ?? 0),
  locked: Boolean(f.getState_PrimitiveLock?.()), poly: readPoly(f),
}));
const regions = ((await eda.pcb_PrimitiveRegion.getAll?.()) || []).map((r) => ({
  id: r.getState_PrimitiveId(), layer: Number(r.getState_Layer?.() ?? 0), ruleTypes: r.getState_RuleType?.() || null, poly: readPoly(r),
}));
return {
  units: 'mil',
  boardInfo: { name: boardInfo?.name || '', schematicUuid: boardInfo?.schematic?.uuid || '', pcbUuid: boardInfo?.pcb?.uuid || '' },
  enabledCopperLayers,
  counts: {
    components: components.length,
    lines: lines.length,
    arcs: arcs.length,
    vias: vias.length,
    pours: pours.length,
    copperFills: fills.filter((f) => [1,2,15,16].includes(f.layer)).length,
    slotFillsLayer12: fills.filter((f) => f.layer === 12).length,
    regions: regions.length,
  },
  pcb: { components, lines, arcs, vias, pours, fills, regions },
};`;
      const data = await bridge.executeRaw(code);
      return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  if (!readOnly) {
  server.tool(
    'pcb_manage_designators',
    '批量修改器件 Designator 位号丝印属性，并自动对父器件执行 ±0.1 mil 零净位移标脏以防内嵌封装重开回滚（G7）',
    {
      updates: z.array(z.object({
        designator: z.string(),
        x: z.number().optional(),
        y: z.number().optional(),
        rotation: z.number().optional(),
        fontSize: z.number().optional(),
        lineWidth: z.number().optional(),
        visible: z.boolean().optional(),
      })).describe('位号更新清单 (mil)'),
    },
    async ({ updates }: { updates: Array<{ designator: string; x?: number; y?: number; rotation?: number; fontSize?: number; lineWidth?: number; visible?: boolean }> }) => {
      const code = `
const updates = ${JSON.stringify(updates)};
const comps = (await eda.pcb_PrimitiveComponent.getAll?.()) || [];
const attrs = (await eda.pcb_PrimitiveAttribute.getAll?.()) || [];
const desAttrs = attrs.filter((a) => a.getState_Key?.() === 'Designator');
const compByDes = new Map(comps.map((c) => [c.getState_Designator?.() || '', c]));
const attrByParent = new Map(desAttrs.map((a) => [a.getState_ParentPrimitiveId?.() || '', a]));
const results = [];
for (const u of updates) {
  const c = compByDes.get(u.designator);
  if (!c) { results.push({ designator: u.designator, status: 'comp_not_found' }); continue; }
  const pid = c.getState_PrimitiveId();
  const a = attrByParent.get(pid);
  if (!a) { results.push({ designator: u.designator, status: 'attr_not_found' }); continue; }
  const mod = {};
  if (u.x !== undefined) mod.x = u.x;
  if (u.y !== undefined) mod.y = u.y;
  if (u.rotation !== undefined) mod.rotation = u.rotation;
  if (u.fontSize !== undefined) mod.fontSize = u.fontSize;
  if (u.lineWidth !== undefined) mod.lineWidth = u.lineWidth;
  if (u.visible !== undefined) mod.valueVisible = u.visible;
  await eda.pcb_PrimitiveAttribute.modify(a.getState_PrimitiveId(), mod);
  const cx = Number(c.getState_X());
  const cy = Number(c.getState_Y());
  await eda.pcb_PrimitiveComponent.modify(pid, { x: cx + 0.1, y: cy });
  await eda.pcb_PrimitiveComponent.modify(pid, { x: cx, y: cy });
  results.push({ designator: u.designator, status: 'updated_and_dirtied', attrId: a.getState_PrimitiveId() });
}
return { updated: results.filter((r) => r.status === 'updated_and_dirtied').length, results };`;
      const data = await bridge.executeRaw(code);
      return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.tool(
    'pcb_delete_copper_fills_safe',
    '安全删除铜层填充区域（内置 G5 护栏：严格仅删 layer ∈ {1,2,15,16}，绝不触碰 Layer 12 MULTI 物理铣槽）',
    {
      layers: z.array(z.number()).optional().describe('限定要删除的铜层列表（默认 [1,2,15,16]，拒绝非铜层）'),
      net: z.string().optional().describe('仅删除指定网络的填充（可选）'),
    },
    async ({ layers, net }: { layers?: number[]; net?: string }) => {
      const targetLayers = (layers ?? [1, 2, 15, 16]).filter((l) => [1, 2, 15, 16].includes(l));
      if (targetLayers.length === 0) {
        return {
          content: [{ type: 'text' as const, text: '拒绝执行：G5 护栏仅允许删除铜层 {1,2,15,16} 填充，严禁触碰 Layer 12 槽孔。' }],
          isError: true,
        };
      }
      const code = `
const allowed = new Set(${JSON.stringify(targetLayers)});
const filterNet = ${JSON.stringify(net ?? '')};
const fills = (await eda.pcb_PrimitiveFill.getAll?.()) || [];
const beforeSlots = fills.filter((f) => Number(f.getState_Layer?.()) === 12).length;
const toDelete = fills
  .filter((f) => allowed.has(Number(f.getState_Layer?.())) && (!filterNet || String(f.getState_Net?.() || '') === filterNet))
  .map((f) => f.getState_PrimitiveId());
if (toDelete.length > 0) await eda.pcb_PrimitiveFill.delete(toDelete);
const afterFills = (await eda.pcb_PrimitiveFill.getAll?.()) || [];
const afterSlots = afterFills.filter((f) => Number(f.getState_Layer?.()) === 12).length;
return { deletedCount: toDelete.length, deletedIds: toDelete, slotFillsBefore: beforeSlots, slotFillsAfter: afterSlots, g5Intact: afterSlots === beforeSlots };`;
      const data = await bridge.executeRaw(code);
      return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
    },
  );
  }

  server.tool(
    'pcb_run_drc_clean',
    '运行官方双模式 DRC 并原始返回 {name, count, list}（G6），可选执行 save->close->reopen 清除黄色 X 标记（G1，只读模式下强制禁用写/重开）',
    {
      autoCleanYellowX: z.boolean().optional().describe('是否在 DRC 后自动保存重开清场，默认 false'),
    },
    async ({ autoCleanYellowX }: { autoCleanYellowX?: boolean }) => {
      const doClean = Boolean(autoCleanYellowX) && !readOnly;
      const code = `
const norm = await eda.pcb_Drc.check(false, false, true);
const strict = await eda.pcb_Drc.check(true, false, true);
const fmt = (arr) => Array.isArray(arr) ? arr.map((i) => ({ name: i?.name, count: i?.count ?? (Array.isArray(i?.list) ? i.list.length : 0), list: i?.list || [] })) : arr;
let cleaned = false;
if (${doClean}) {
  const cur = await eda.dmt_SelectControl.getCurrentDocumentInfo();
  const bi = await eda.dmt_Board.getCurrentBoardInfo();
  const pcbUuid = bi?.pcb?.uuid || bi?.pcbUuid || cur?.uuid;
  if (!pcbUuid) throw new Error('Cannot resolve pcbUuid for G1 reload; aborting before closeDocument');
  await eda.pcb_Document.save();
  if (cur?.tabId) await eda.dmt_EditorControl.closeDocument(cur.tabId);
  const newTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
  await eda.dmt_EditorControl.waitForDocumentReady?.(newTab || pcbUuid, 15000);
  await eda.dmt_EditorControl.zoomToAllPrimitives(newTab);
  cleaned = true;
}
return {
  normal: fmt(norm),
  strict: fmt(strict),
  normalPass: Array.isArray(norm) ? norm.length === 0 : norm === true,
  strictPass: Array.isArray(strict) ? strict.length === 0 : strict === true,
  yellowXCleaned: cleaned,
};`;
      const data = await bridge.executeRaw(code);
      return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
    },
  );

  server.tool(
    'sch_pcb_g4_audit',
    '执行 G4 100% 焊盘级 SCH <-> PCB 一致性交叉审计（自动切换 SCH page[0] ↔ PCB 并等待就绪）',
    {},
    async () => {
      const code = `
const cur = await eda.dmt_SelectControl?.getCurrentDocumentInfo?.();
const bi = await eda.dmt_Board?.getCurrentBoardInfo?.();
const schUuid = bi?.schematic?.uuid || bi?.schematicUuid || '';
const pcbUuid = bi?.pcb?.uuid || bi?.pcbUuid || '';
let schComps = {};
let pcbRaw = [];
let fills = [];
try {
  if (schUuid) {
    const schInfo = await eda.dmt_Schematic?.getSchematicInfo?.(schUuid);
    const schPageUuid = schInfo?.page?.[0]?.uuid || '';
    if (schPageUuid && cur?.uuid !== schPageUuid) {
      const schTab = await eda.dmt_EditorControl.openDocument(schPageUuid);
      await eda.dmt_EditorControl.waitForDocumentReady?.(schTab || schPageUuid, 15000);
    }
  }
  const nlRaw = await eda.sch_Netlist.getNetlist('JLCEDA');
  const nl = typeof nlRaw === 'string' ? JSON.parse(nlRaw) : nlRaw;
  schComps = nl?.components || {};
  if (pcbUuid) {
    const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
    await eda.dmt_EditorControl.waitForDocumentReady?.(pcbTab || pcbUuid, 15000);
  }
  pcbRaw = (await eda.pcb_PrimitiveComponent.getAll?.()) || [];
  fills = (await eda.pcb_PrimitiveFill.getAll?.()) || [];
} finally {
  if (cur?.tabId) {
    await eda.dmt_EditorControl.activateDocument?.(cur.tabId);
  }
}
const pcbByUid = {};
for (const c of pcbRaw) {
  const pid = c.getState_PrimitiveId();
  const uid = c.getState_UniqueId?.() || '';
  const des = c.getState_Designator?.() || '';
  const other = c.getState_OtherProperty?.() || {};
  const pins = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId?.(pid)) || [];
  const pinMap = {};
  for (const p of pins) pinMap[String(p.getState_PadNumber?.() ?? '')] = String(p.getState_Net?.() ?? '');
  pcbByUid[uid || ('NO_UID_' + des)] = { des, uid, channelId: other['Channel ID'] || '', pinMap };
}
const uidMismatches = [];
const desDiffs = [];
const channelIdDiffs = [];
const netDiffs = [];
for (const uid of Object.keys(schComps)) {
  if (!pcbByUid[uid]) uidMismatches.push({ side: 'missing_in_pcb', uid, des: schComps[uid]?.props?.Designator });
}
for (const uid of Object.keys(pcbByUid)) {
  if (!schComps[uid]) { uidMismatches.push({ side: 'missing_in_sch', uid, des: pcbByUid[uid]?.des }); continue; }
  const sc = schComps[uid];
  const pc = pcbByUid[uid];
  const schDes = String(sc?.props?.Designator || '').trim();
  if (schDes && pc.des && schDes !== pc.des) desDiffs.push({ uid, schDes, pcbDes: pc.des });
  const schChan = sc?.props?.['Channel ID'] || '';
  if (schChan && pc.channelId !== schChan) channelIdDiffs.push({ des: pc.des, uid, schChan, pcbChan: pc.channelId });
  const pinInfoMap = sc?.pinInfoMap || {};
  const allPins = new Set([...Object.keys(pinInfoMap), ...Object.keys(pc.pinMap)]);
  for (const pn of allPins) {
    const sNet = String(pinInfoMap[pn]?.net || '');
    const pNet = String(pc.pinMap[pn] ?? '');
    if (sNet !== pNet) netDiffs.push({ des: pc.des, uid, pin: pn, schNet: sNet, pcbNet: pNet });
  }
}
const slotCountLayer12 = fills.filter((f) => Number(f.getState_Layer?.()) === 12).length;
return {
  schCompCount: Object.keys(schComps).length,
  pcbCompCount: Object.keys(pcbByUid).length,
  uidMismatches,
  desDiffs,
  channelIdDiffs,
  netDiffs,
  slotCountLayer12,
  passed: Object.keys(schComps).length === Object.keys(pcbByUid).length && uidMismatches.length === 0 && desDiffs.length === 0 && channelIdDiffs.length === 0 && netDiffs.length === 0,
};`;
      const data = await bridge.executeRaw(code);
      return { content: [{ type: 'text' as const, text: JSON.stringify(data, null, 2) }] };
    },
  );
}
