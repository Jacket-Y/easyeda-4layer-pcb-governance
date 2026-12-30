#!/usr/bin/env node
/**
 * Zero-dependency CLI for EasyEDA Pro (嘉立创EDA专业版) governance checks.
 *
 * Modes:
 *   snapshot     Read-only full PCB + SCH JSON snapshot (real enabled layers, ComplexPolygon, G5 slots, arcs)
 *   drc          Raw official dual-mode DRC check (normal + strict, no group.children bug)
 *   g4           100% pad-level SCH <-> PCB netlist / Unique ID / Channel ID diff (auto SCH<->PCB tab switch)
 *   g1-clean     Save -> close -> reopen active PCB and zoomToAllPrimitives to clear yellow X
 *   screenshots  Export 5-view PNG set (01_all / 02_L1_top / 03_L2_inner1 / 04_L3_inner2 / 05_L4_bot)
 *
 * Usage:
 *   node tools/pcb_audit_kit/run_eda_audit.mjs --mode snapshot --out snapshot.json
 *   node tools/pcb_audit_kit/run_eda_audit.mjs --mode screenshots --out-dir ./screenshots
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const PORT_START = 49620;
const PORT_END = 49629;
const SERVICE_ID = 'easyeda-bridge';

function parseArgs(argv) {
  const args = { mode: 'snapshot', out: null, outDir: './screenshots', windowId: null };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--mode' && argv[i + 1]) args.mode = argv[++i];
    else if (a === '--out' && argv[i + 1]) args.out = argv[++i];
    else if (a === '--out-dir' && argv[i + 1]) args.outDir = argv[++i];
    else if (a === '--window' && argv[i + 1]) args.windowId = argv[++i];
    else if (a === '--help' || a === '-h') args.help = true;
  }
  return args;
}

async function fetchJson(url, opts = {}, timeoutMs = 4000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...opts, signal: ctrl.signal });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } finally {
    clearTimeout(timer);
  }
}

async function discoverBridgePort() {
  let fallback = null;
  for (let port = PORT_START; port <= PORT_END; port += 1) {
    try {
      const { ok, data } = await fetchJson(`http://127.0.0.1:${port}/health`, {}, 400);
      if (ok && data?.service === SERVICE_ID) {
        if (data.edaConnected === true) return port;
        if (fallback === null) fallback = port;
      }
    } catch {
      // port not listening
    }
  }
  return fallback;
}

async function executeCode(port, code, windowId) {
  const body = windowId ? { code, windowId } : { code };
  const { ok, status, data } = await fetchJson(
    `http://127.0.0.1:${port}/execute`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    60_000,
  );
  if (!ok || data?.success === false) {
    throw new Error(data?.error || `HTTP ${status}`);
  }
  return data?.result;
}

const CODE_SNAPSHOT = `
const layersRaw = (await eda.pcb_Layer.getAllLayers?.()) || [];
const enabledCopperLayers = layersRaw
  .filter((l) => [1, 2, 15, 16, 17, 18, 19, 20].includes(Number(l.id)) && Number(l.layerStatus) !== 0)
  .map((l) => ({ id: Number(l.id), name: l.name, type: l.type }));
const boardInfo = await eda.dmt_Board.getCurrentBoardInfo?.();
const compsRaw = (await eda.pcb_PrimitiveComponent.getAll?.()) || [];
const pcbComps = [];
for (const c of compsRaw) {
  const pid = c.getState_PrimitiveId();
  const pinsRaw = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId?.(pid)) || [];
  const other = c.getState_OtherProperty?.() || {};
  pcbComps.push({
    id: pid,
    des: c.getState_Designator?.() || '',
    uid: c.getState_UniqueId?.() || '',
    name: c.getState_Name?.() || '',
    channelId: other['Channel ID'] || '',
    layer: Number(c.getState_Layer?.() ?? 1),
    x: Number(c.getState_X?.() ?? 0),
    y: Number(c.getState_Y?.() ?? 0),
    rot: Number(c.getState_Rotation?.() ?? 0),
    locked: Boolean(c.getState_PrimitiveLock?.()),
    pins: pinsRaw.map((p) => ({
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
  id: l.getState_PrimitiveId(),
  net: l.getState_Net?.() || '',
  layer: Number(l.getState_Layer?.() ?? 0),
  sx: Number(l.getState_StartX?.() ?? 0),
  sy: Number(l.getState_StartY?.() ?? 0),
  ex: Number(l.getState_EndX?.() ?? 0),
  ey: Number(l.getState_EndY?.() ?? 0),
  w: Number(l.getState_LineWidth?.() ?? 0),
}));
const vias = ((await eda.pcb_PrimitiveVia.getAll?.()) || []).map((v) => ({
  id: v.getState_PrimitiveId(),
  net: v.getState_Net?.() || '',
  x: Number(v.getState_X?.() ?? 0),
  y: Number(v.getState_Y?.() ?? 0),
  d: Number(v.getState_Diameter?.() ?? 0),
  hd: Number(v.getState_HoleDiameter?.() ?? 0),
}));
const arcs = ((await eda.pcb_PrimitiveArc?.getAll?.()) || []).map((a) => ({
  id: a.getState_PrimitiveId(),
  net: a.getState_Net?.() || '',
  layer: Number(a.getState_Layer?.() ?? 0),
  sx: Number(a.getState_StartX?.() ?? 0),
  sy: Number(a.getState_StartY?.() ?? 0),
  ex: Number(a.getState_EndX?.() ?? 0),
  ey: Number(a.getState_EndY?.() ?? 0),
  arcAngle: Number(a.getState_ArcAngle?.() ?? 0),
  w: Number(a.getState_LineWidth?.() ?? 0),
}));
const readPoly = (p) => {
  const g = p.getState_ComplexPolygon?.() || p.getState_Polygon?.() || null;
  return g && typeof g.getSource === 'function' ? g.getSource() : g;
};
const pours = ((await eda.pcb_PrimitivePour.getAll?.()) || []).map((p) => ({
  id: p.getState_PrimitiveId(),
  net: p.getState_Net?.() || '',
  layer: Number(p.getState_Layer?.() ?? 0),
  poly: readPoly(p),
}));
const fills = ((await eda.pcb_PrimitiveFill.getAll?.()) || []).map((f) => ({
  id: f.getState_PrimitiveId(),
  net: f.getState_Net?.() || '',
  layer: Number(f.getState_Layer?.() ?? 0),
  locked: Boolean(f.getState_PrimitiveLock?.()),
  poly: readPoly(f),
}));
const regions = ((await eda.pcb_PrimitiveRegion.getAll?.()) || []).map((r) => ({
  id: r.getState_PrimitiveId(),
  layer: Number(r.getState_Layer?.() ?? 0),
  ruleTypes: r.getState_RuleType?.() || null,
  poly: readPoly(r),
}));
const outlines = ((await eda.pcb_PrimitivePolyline.getAll?.()) || [])
  .filter((o) => Number(o.getState_Layer?.()) === 11)
  .map((o) => ({ id: o.getState_PrimitiveId(), layer: 11, poly: o.getState_Polygon?.() || null }));
const designators = ((await eda.pcb_PrimitiveAttribute?.getAll?.()) || [])
  .filter((a) => a.getState_Key?.() === 'Designator')
  .map((a) => ({
    id: a.getState_PrimitiveId(),
    parent: a.getState_ParentPrimitiveId?.() || '',
    value: a.getState_Value?.() || '',
    layer: Number(a.getState_Layer?.() ?? 0),
    x: Number(a.getState_X?.() ?? 0),
    y: Number(a.getState_Y?.() ?? 0),
    rot: Number(a.getState_Rotation?.() ?? 0),
    fontSize: Number(a.getState_FontSize?.() ?? 0),
    lineWidth: Number(a.getState_LineWidth?.() ?? 0),
    visible: Boolean(a.getState_ValueVisible?.()),
  }));
return {
  schemaVersion: '1.1',
  units: 'mil',
  capturedAt: new Date().toISOString(),
  boardInfo: {
    name: boardInfo?.name || '',
    schematicUuid: boardInfo?.schematic?.uuid || '',
    pcbUuid: boardInfo?.pcb?.uuid || '',
  },
  enabledCopperLayers,
  pcb: { components: pcbComps, lines, arcs, vias, pours, fills, regions, outlines, designators },
};
`;

const CODE_DRC = `
const normalRaw = await eda.pcb_Drc.check(false, false, true);
const strictRaw = await eda.pcb_Drc.check(true, false, true);
const normalize = (arr) => Array.isArray(arr)
  ? arr.map((item) => ({ name: item?.name, count: item?.count ?? (Array.isArray(item?.list) ? item.list.length : 0), list: item?.list || [] }))
  : arr;
return {
  checkedAt: new Date().toISOString(),
  normal: normalize(normalRaw),
  strict: normalize(strictRaw),
  normalPass: Array.isArray(normalRaw) ? normalRaw.length === 0 : normalRaw === true,
  strictPass: Array.isArray(strictRaw) ? strictRaw.length === 0 : strictRaw === true,
};
`;

const CODE_G4 = `
const cur = await eda.dmt_SelectControl?.getCurrentDocumentInfo?.();
const boardInfo = await eda.dmt_Board?.getCurrentBoardInfo?.();
const schUuid = boardInfo?.schematic?.uuid || boardInfo?.schematicUuid || '';
const pcbUuid = boardInfo?.pcb?.uuid || boardInfo?.pcbUuid || '';
let schComps = {};
let pcbCompsRaw = [];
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
  const schNetRaw = await eda.sch_Netlist.getNetlist('JLCEDA');
  const schJson = typeof schNetRaw === 'string' ? JSON.parse(schNetRaw) : schNetRaw;
  schComps = schJson?.components || {};
  if (pcbUuid) {
    const pcbTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
    await eda.dmt_EditorControl.waitForDocumentReady?.(pcbTab || pcbUuid, 15000);
  }
  pcbCompsRaw = (await eda.pcb_PrimitiveComponent.getAll?.()) || [];
  fills = (await eda.pcb_PrimitiveFill.getAll?.()) || [];
} finally {
  if (cur?.tabId) {
    await eda.dmt_EditorControl.activateDocument?.(cur.tabId);
  }
}
const pcbByUid = {};
for (const c of pcbCompsRaw) {
  const pid = c.getState_PrimitiveId();
  const uid = c.getState_UniqueId?.() || '';
  const des = c.getState_Designator?.() || '';
  const other = c.getState_OtherProperty?.() || {};
  const pins = (await eda.pcb_PrimitiveComponent.getAllPinsByPrimitiveId?.(pid)) || [];
  const pinMap = {};
  for (const p of pins) {
    pinMap[String(p.getState_PadNumber?.() ?? '')] = String(p.getState_Net?.() ?? '');
  }
  pcbByUid[uid || ('NO_UID_' + des)] = { des, uid, channelId: other['Channel ID'] || '', pinMap };
}
const uidMismatches = [];
const desDiffs = [];
const channelIdDiffs = [];
const netDiffs = [];
const emptyNetPads = [];
const schUids = Object.keys(schComps);
const pcbUids = Object.keys(pcbByUid);
for (const uid of schUids) {
  if (!pcbByUid[uid]) uidMismatches.push({ side: 'missing_in_pcb', uid, des: schComps[uid]?.props?.Designator });
}
for (const uid of pcbUids) {
  if (!schComps[uid]) {
    uidMismatches.push({ side: 'missing_in_sch', uid, des: pcbByUid[uid]?.des });
    continue;
  }
  const sc = schComps[uid];
  const pc = pcbByUid[uid];
  const schDes = String(sc?.props?.Designator || '').trim();
  if (schDes && pc.des && schDes !== pc.des) {
    desDiffs.push({ uid, schDes, pcbDes: pc.des });
  }
  const schChan = sc?.props?.['Channel ID'] || '';
  if (schChan && pc.channelId && schChan !== pc.channelId) {
    channelIdDiffs.push({ des: pc.des, uid, schChan, pcbChan: pc.channelId });
  } else if (schChan && !pc.channelId) {
    channelIdDiffs.push({ des: pc.des, uid, schChan, pcbChan: '' });
  }
  const pinInfoMap = sc?.pinInfoMap || {};
  const allPins = new Set([...Object.keys(pinInfoMap), ...Object.keys(pc.pinMap)]);
  for (const pinNum of allPins) {
    const schNet = String(pinInfoMap[pinNum]?.net || '');
    const pcbNet = String(pc.pinMap[pinNum] ?? '');
    if (schNet !== pcbNet) {
      netDiffs.push({ des: pc.des, uid, pin: pinNum, schNet, pcbNet });
    }
    if (!pcbNet) emptyNetPads.push({ des: pc.des, pin: pinNum });
  }
}
const slotCount = fills.filter((f) => Number(f.getState_Layer?.()) === 12).length;
return {
  board: boardInfo?.name || '',
  schCompCount: schUids.length,
  pcbCompCount: pcbUids.length,
  uidMismatches,
  desDiffs,
  channelIdDiffs,
  netDiffs,
  emptyNetPads,
  slotCountLayer12: slotCount,
  passed: schUids.length === pcbUids.length && uidMismatches.length === 0 && desDiffs.length === 0 && channelIdDiffs.length === 0 && netDiffs.length === 0,
};
`;

const CODE_G1_CLEAN = `
const cur = await eda.dmt_SelectControl.getCurrentDocumentInfo();
const boardInfo = await eda.dmt_Board.getCurrentBoardInfo();
const pcbUuid = boardInfo?.pcb?.uuid || boardInfo?.pcbUuid || cur?.uuid;
if (!pcbUuid) {
  throw new Error('Cannot resolve pcbUuid for G1 reload; aborting before closeDocument');
}
await eda.pcb_Document.save();
if (cur?.tabId) {
  await eda.dmt_EditorControl.closeDocument(cur.tabId);
}
const newTab = await eda.dmt_EditorControl.openDocument(pcbUuid);
await eda.dmt_EditorControl.waitForDocumentReady?.(newTab || pcbUuid, 15000);
await eda.dmt_EditorControl.zoomToAllPrimitives(newTab);
return { cleaned: true, pcbUuid, newTab };
`;

const CODE_SCREENSHOTS = `
const cur = await eda.dmt_SelectControl?.getCurrentDocumentInfo?.();
const layers = (await eda.pcb_Layer.getAllLayers?.()) || [];
const origVisibleIds = layers.filter((l) => Number(l.layerStatus) === 1).map((l) => Number(l.id));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const blobToBase64 = async (blob) => {
  if (!blob) return null;
  if (typeof blob === 'string') {
    const idx = blob.indexOf(',');
    return idx >= 0 ? blob.slice(idx + 1) : blob;
  }
  const buf = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < buf.length; i += chunk) {
    binary += String.fromCharCode.apply(null, buf.subarray(i, i + chunk));
  }
  return btoa(binary);
};
const views = [
  { name: '01_all', layers: origVisibleIds },
  { name: '02_L1_top', layers: [1, 3, 11, 12] },
  { name: '03_L2_inner1', layers: [15, 11, 12] },
  { name: '04_L3_inner2', layers: [16, 11, 12] },
  { name: '05_L4_bot', layers: [2, 4, 11, 12] },
];
const images = [];
try {
  await eda.dmt_EditorControl.zoomToAllPrimitives?.(cur?.tabId);
  for (const v of views) {
    if (v.layers.length > 0) {
      await eda.pcb_Layer.setLayerVisible(v.layers, true);
    }
    await sleep(250);
    const blob = await eda.dmt_EditorControl.getCurrentRenderedAreaImage(cur?.tabId);
    const base64 = await blobToBase64(blob);
    images.push({ name: v.name, layers: v.layers, mimeType: blob?.type || 'image/png', base64 });
  }
} finally {
  if (origVisibleIds.length > 0) {
    await eda.pcb_Layer.setLayerVisible(origVisibleIds, true);
  }
}
return { capturedAt: new Date().toISOString(), restoredLayers: origVisibleIds, images };
`;

async function main() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log('Usage: node run_eda_audit.mjs --mode snapshot|drc|g4|g1-clean|screenshots [--out file.json] [--out-dir ./screenshots] [--window id]');
    return 0;
  }
  const codeMap = {
    snapshot: CODE_SNAPSHOT,
    drc: CODE_DRC,
    g4: CODE_G4,
    'g1-clean': CODE_G1_CLEAN,
    screenshots: CODE_SCREENSHOTS,
  };
  const code = codeMap[args.mode];
  if (!code) {
    console.error(`Unknown --mode: ${args.mode}`);
    return 2;
  }
  const port = await discoverBridgePort();
  if (port === null) {
    console.error(`No EasyEDA bridge found on ports ${PORT_START}-${PORT_END}`);
    return 1;
  }
  const result = await executeCode(port, code, args.windowId);
  if (args.mode === 'screenshots') {
    const outDir = path.resolve(args.outDir);
    mkdirSync(outDir, { recursive: true });
    const manifest = [];
    for (const img of result?.images || []) {
      if (!img?.base64) {
        manifest.push({ name: img?.name, layers: img?.layers, saved: false });
        continue;
      }
      const fp = path.join(outDir, `${img.name}.png`);
      const bytes = Buffer.from(img.base64, 'base64');
      writeFileSync(fp, bytes);
      manifest.push({ name: img.name, layers: img.layers, saved: true, path: fp, bytes: bytes.length });
    }
    const manifestOut = { capturedAt: result?.capturedAt, outDir, files: manifest };
    console.log(JSON.stringify(manifestOut, null, 2));
    return manifest.some((m) => !m.saved) ? 1 : 0;
  }
  const text = JSON.stringify(result, null, 2);
  if (args.out) {
    const outPath = path.resolve(args.out);
    mkdirSync(path.dirname(outPath), { recursive: true });
    writeFileSync(outPath, text + '\n', 'utf-8');
    console.log(`Saved ${args.mode} output to ${outPath}`);
  } else {
    console.log(text);
  }
  if (args.mode === 'drc' && (!result?.normalPass || !result?.strictPass)) return 1;
  if (args.mode === 'g4' && !result?.passed) return 1;
  return 0;
}

main()
  .then((rc) => process.exit(rc))
  .catch((err) => {
    console.error('run_eda_audit failed:', err?.message || err);
    process.exit(1);
  });
