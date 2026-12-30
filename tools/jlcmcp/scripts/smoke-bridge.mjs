#!/usr/bin/env node
/**
 * smoke-bridge.mjs — 无真实 EDA 的端到端协议验证
 *
 * 启动官方 Bridge Server → 以 mock EDA 客户端连接（handshake/register）→
 * 对全部经典动作执行 actionToCode 生成的代码 → POST /execute 验证结果。
 *
 * 用法：npm run build && npm run test:bridge
 */
import { createServer } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { BridgeClient } from '../dist/bridge-client.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// ─── 1. 启动完全隔离的本地 Mock HTTP 网关（端口 0，绝不触碰真实 49620-49629 EDA 窗口！）────────
async function startIsolatedMockBridge(fakeEdaObj) {
  const server = createServer((req, res) => {
    const url = req.url || '/';
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && url === '/health') {
      res.end(JSON.stringify({ service: 'easyeda-bridge', status: 'ok', edaConnected: true, edaWindowCount: 1, activeWindowId: 'mock-win-1', pendingRequests: 0, timestamp: Date.now() }));
      return;
    }
    if (req.method === 'GET' && url === '/eda-windows') {
      res.end(JSON.stringify({ windows: [{ windowId: 'mock-win-1', connected: true, active: true }], activeWindowId: 'mock-win-1', count: 1 }));
      return;
    }
    if (req.method === 'POST' && url === '/eda-windows/select') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw || '{}');
        res.end(JSON.stringify({ success: true, activeWindowId: body.windowId || 'mock-win-1' }));
      });
      return;
    }
    if (req.method === 'POST' && url === '/execute') {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', async () => {
        try {
          const { code } = JSON.parse(raw || '{}');
          const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor;
          const fn = new AsyncFunction('eda', code);
          const result = await fn(fakeEdaObj);
          res.end(JSON.stringify({ success: true, result: result !== undefined ? result : null }));
        } catch (err) {
          res.statusCode = 500;
          res.end(JSON.stringify({ success: false, error: String(err?.message || err) }));
        }
      });
      return;
    }
    res.statusCode = 404;
    res.end(JSON.stringify({ error: 'not found' }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  return { server, port: addr.port };
}

// ─── 2. Mock EDA 客户端（对齐官方 EasyEDA Pro SDK 真实契约）─────────────
const mockComps = [
  { id: 'prim-U1', designator: 'U1', uid: 'uid-U1', x: 1000, y: 2000, rotation: 0 },
  { id: 'prim-R1', designator: 'R1', uid: 'uid-R1', x: 1000, y: 2000, rotation: 0 },
];
const mockPins = {
  'prim-U1': [
    { id: 'pad1', num: '1', net: 'GND', x: 10, y: 20 },
    { id: 'pad2', num: '2', net: 'VCC', x: 100, y: 200 },
    { id: 'pad5', num: '5', net: 'SDA', x: 1200, y: 700 },
    { id: 'pad6', num: '6', net: 'USB_DP', x: 300, y: 400 },
    { id: 'pad8', num: '8', net: 'USB_DN', x: 320, y: 420 },
  ],
  'prim-R1': [
    { id: 'pad3', num: '1', net: 'VCC', x: 500, y: 600 },
    { id: 'pad4', num: '2', net: 'SDA', x: 900, y: 300 },
    { id: 'pad7', num: '3', net: 'USB_DP', x: 700, y: 900 },
    { id: 'pad9', num: '4', net: 'USB_DN', x: 720, y: 920 },
  ],
};
function pinRow(p, des) {
  return {
    getState_PrimitiveId: () => p.id,
    getState_PadNumber: () => p.num,
    getState_Net: () => p.net,
    getState_Layer: () => 1,
    getState_X: () => p.x,
    getState_Y: () => p.y,
    getState_Rotation: () => 0,
    getState_Designator: () => des,
    getState_Pad: () => ['RECT', 30, 30, 0],
    getState_PrimitiveLock: () => false,
  };
}
function compRow(designator) {
  const c = mockComps.find((m) => m.designator === designator) || { id: 'prim-' + designator, designator, uid: 'uid-' + designator, x: 1000, y: 2000, rotation: 0 };
  return {
    getState_PrimitiveId: () => c.id,
    getState_Designator: () => c.designator,
    getState_UniqueId: () => c.uid,
    getState_OtherProperty: () => ({ 'Channel ID': 'CH1' }),
    getState_Name: () => 'R-10k',
    getState_X: () => c.x,
    getState_Y: () => c.y,
    getState_Rotation: () => c.rotation,
    getState_Layer: () => 1,
    getState_PrimitiveLock: () => false,
  };
}

const fakeEda = {
  pcb_Layer: {
    getAllLayers: async () => [
      { id: 1, name: 'TopLayer', type: 'signal', layerStatus: 1 },
      { id: 2, name: 'BottomLayer', type: 'signal', layerStatus: 1 },
      { id: 15, name: 'InnerLayer1', type: 'plane', layerStatus: 1 },
      // layerStatus=2 (HIDDEN): 已启用但当前隐藏，仍必须计入 4 层！
      { id: 16, name: 'InnerLayer2', type: 'plane', layerStatus: 2 },
    ],
  },
  pcb_PrimitiveComponent: {
    getAll: async () => [compRow('U1'), compRow('R1')],
    getAllPinsByPrimitiveId: async (pid) => {
      const c = mockComps.find((m) => m.id === pid);
      return (mockPins[pid] || []).map((p) => pinRow(p, c?.designator || ''));
    },
    modify: async (id, props) => {
      const c = mockComps.find((m) => m.id === id);
      if (c) {
        if (props.x !== undefined) c.x = props.x;
        if (props.y !== undefined) c.y = props.y;
        if (props.rotation !== undefined) c.rotation = props.rotation;
      }
      (fakeEda.__modifyLog ||= []).push({ id, props });
    },
    create: async (c, layer, x, y, rotation, lock) => { mockComps.push({ id: 'prim-NEW1', designator: 'NEW1', uid: 'uid-NEW1', x, y, rotation: rotation ?? 0 }); return compRow('NEW1'); },
    delete: async (ids) => { (fakeEda.__deleted ||= []).push({ cls: 'Component', ids }); return true; },
  },
  pcb_Net: {
    getAllNetsName: async () => ['GND', 'VCC', 'SDA'],
    getNetLength: async (n) => (n === 'GND' ? 123.4 : 56.7),
  },
  pcb_PrimitiveLine: {
    // 严格仅暴露官方真实方法 getState_LineWidth()（禁止暴露不存在的 getState_Width）
    getAll: async (net, layer) => [{
      getState_PrimitiveId: () => 't1',
      getState_Net: () => net || 'GND',
      getState_Layer: () => layer ?? 1,
      getState_StartX: () => 0, getState_StartY: () => 0,
      getState_EndX: () => 100, getState_EndY: () => 100,
      getState_LineWidth: () => 10,
    }],
    create: async () => true,
    delete: async (ids) => { (fakeEda.__deleted ||= []).push({ cls: 'Line', ids }); return true; },
  },
  pcb_PrimitiveArc: {
    getAll: async () => [],
    delete: async () => true,
  },
  pcb_PrimitivePad: {
    getAll: async () => [],
    delete: async () => true,
  },
  pcb_PrimitiveVia: {
    getAll: async () => [],
    create: async (net, x, y, hole, dia) => {
      (fakeEda.__vias ||= []).push({ net, x, y, hole, dia });
      return { getState_PrimitiveId: () => 'via-new' };
    },
    delete: async (ids) => { (fakeEda.__deleted ||= []).push({ cls: 'Via', ids }); return true; },
  },
  pcb_PrimitiveString: {
    getAll: async () => [],
    modify: async () => true,
    delete: async () => true,
  },
  pcb_PrimitiveAttribute: {
    getAll: async () => [{
      getState_PrimitiveId: () => 'attr-U1',
      getState_ParentPrimitiveId: () => 'prim-U1',
      getState_Key: () => 'Designator',
      getState_Value: () => 'U1',
      getState_Layer: () => 3,
      getState_X: () => 1000,
      getState_Y: () => 2050,
      getState_Rotation: () => 0,
      getState_FontSize: () => 32,
      getState_LineWidth: () => 6,
      getState_ValueVisible: () => true,
    }],
    modify: async (id, props) => { (fakeEda.__attrModify ||= []).push({ id, props }); return true; },
  },
  pcb_Primitive: {
    // 官方 SDK 仅含查询方法，严禁 mock 不存在的 pcb_Primitive.delete
    getPrimitivesBBox: async () => ({ minX: 0, minY: 0, maxX: 100, maxY: 100 }),
  },
  pcb_MathPolygon: {
    createPolygon: (s) => s,
    createComplexPolygon: (s) => s,
  },
  pcb_PrimitiveRegion: {
    create: async (layer, poly, ruleTypes) => {
      (fakeEda.__regions ||= []).push({ layer, poly, ruleTypes });
      return { getState_PrimitiveId: () => 'region-1' };
    },
    delete: async () => true,
  },
  pcb_PrimitivePour: {
    create: async () => ({ getState_PrimitiveId: () => 'pour-1' }),
    rebuildCopperRegions: async () => { fakeEda.__rebuilt = true; return []; },
    rebuildCopperRegionsByLayer: async (layer) => { fakeEda.__rebuilt = layer; return []; },
    delete: async () => true,
  },
  pcb_PrimitiveFill: {
    getAll: async () => [],
    delete: async () => true,
  },
  pcb_Drc: {
    check: async () => [],
    createDifferentialPair: async () => true,
    deleteDifferentialPair: async () => true,
    getAllDifferentialPairs: async () => [{ name: 'USB', positiveNet: 'USB_DP', negativeNet: 'USB_DN' }],
    createEqualLengthNetGroup: async () => true,
    deleteEqualLengthNetGroup: async () => true,
    getAllEqualLengthNetGroups: async () => [{ name: 'DATA', nets: ['D0', 'D1'] }],
  },
  dmt_Board: {
    getCurrentBoardInfo: async () => ({ name: 'TEST', pcb: { uuid: 'pcb-u1', name: 'PCB1' }, schematic: { uuid: 'sch-u1', name: 'SCH1' } }),
  },
  dmt_Schematic: {
    getSchematicInfo: async () => ({ uuid: 'sch-u1', page: [{ uuid: 'page-1', name: 'P1' }] }),
  },
  dmt_EditorControl: {
    openDocument: async (uuid) => 'tab-' + uuid,
    waitForDocumentReady: async () => true,
    activateDocument: async () => true,
    zoomToAllPrimitives: async () => true,
    getCurrentRenderedAreaImage: async () => undefined,
  },
  dmt_SelectControl: {
    getCurrentDocumentInfo: async () => ({ uuid: 'pcb-u1', tabId: 'tab-pcb-u1' }),
  },
  pcb_Document: {
    exportImage: async () => 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    save: async () => true,
  },
  pcb_SelectControl: {
    doSelectPrimitives: async () => true,
    getAllSelectedPrimitives: async () => [
      { getState_PrimitiveId: () => 't-sel-1', getState_PrimitiveType: () => 'Line' },
    ],
    getAllSelectedPrimitives_PrimitiveId: async () => ['t-sel-1'],
  },
  sch_PrimitiveComponent: {
    getAll: async () => [{
      getState_PrimitiveId: () => 'sc1',
      getState_UniqueId: () => 'uid-U1',
      getState_Designator: () => 'U1',
      getState_Name: () => 'R-10k',
      getState_Component: () => ({ libraryUuid: 'lib-1', uuid: 'cmp-1' }),
      getState_OtherProperty: () => ({ 'Channel ID': 'CH1' }),
      getState_X: () => 100,
      getState_Y: () => 200,
      getState_Rotation: () => 0,
    }],
  },
  sch_PrimitivePin: { getAll: async () => [] },
  sch_PrimitiveWire: { getAll: async () => [] },
  sch_Netlist: {
    getNetlist: async () => JSON.stringify({
      components: {
        'uid-U1': { props: { Designator: 'U1', Name: 'R-10k', 'Channel ID': 'CH1' }, pinInfoMap: { '1': { net: 'GND' } } },
      },
    }),
    setNetlist: async (type, netlist) => { fakeEda.__setNetlist = { type, netlist }; return undefined; },
  },
  sch_Drc: { check: async () => true },
  sys_Canvas: { toDataURL: async () => undefined },
};

// ─── 3. 执行测试（完全隔离的本地 Mock Server，绝不触碰真实 EDA！）───────
const { server: mockServer, port } = await startIsolatedMockBridge(fakeEda);
console.log('✔ Isolated Mock Bridge Server @', port, '(NEVER touches 49620-49629)');
const health = await (await fetch('http://127.0.0.1:' + port + '/health')).json();
console.log('✔ health.edaConnected =', health.edaConnected, '| windows =', health.edaWindowCount);

// 从 dist 导入 codegen（需先 npm run build）
const codegen = await import(pathToFileURL(path.join(ROOT, 'dist/codegen.js')).href);
const { actionToCode, SUPPORTED_ACTIONS } = codegen;
console.log('✔ actions from codegen:', SUPPORTED_ACTIONS.length);

async function execAction(action, params = {}) {
  const code = actionToCode(action, params);
  const res = await fetch('http://127.0.0.1:' + port + '/execute', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  });
  const body = await res.json();
  if (!body.success) throw new Error(action + ' → ' + body.error);
  return body.result;
}

const results = [];
const cases = [
  ['ping', {}],
  ['get_state', {}],
  ['get_feature_support', {}],
  ['get_board_info', {}],
  ['get_tracks', {}],
  ['get_pads', {}],
  ['get_net_primitives', { net: 'GND' }],
  ['get_silkscreens', {}],
  ['move_component', { designator: 'U1', x: 1500, y: 2500, rotation: 90 }],
  ['relocate_component', { designator: 'R1', x: 800, y: 900 }],
  ['select_component', { designator: 'U1' }],
  ['delete_selected', {}],
  ['create_via', { net: 'GND', x: 500, y: 600, holeDiameter: 10 }],
  ['delete_via', { primitiveId: 'v1' }],
  ['delete_tracks', { primitiveId: 't1' }],
  ['route_track', { net: 'GND', points: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }], layer: 1, width: 10 }],
  ['create_keepout_rect', { x1: 0, y1: 0, x2: 100, y2: 100 }],
  ['delete_region', { primitiveId: 'r1' }],
  ['create_pour_rect', { net: 'GND', x1: 0, y1: 0, x2: 200, y2: 200, layer: 1 }],
  ['delete_pour', { primitiveId: 'p1' }],
  ['create_differential_pair', { name: 'USB', positiveNet: 'USB_DP', negativeNet: 'USB_DN' }],
  ['list_differential_pairs', {}],
  ['delete_differential_pair', { name: 'USB' }],
  ['create_equal_length_group', { name: 'DATA', nets: ['D0', 'D1'] }],
  ['list_equal_length_groups', {}],
  ['delete_equal_length_group', { name: 'DATA' }],
  ['run_drc', {}],
  ['get_schematic_state', {}],
  ['get_netlist', {}],
  ['run_sch_drc', {}],
  ['open_document', { uuid: 'sch-u1' }],
  ['create_pcb_component', { component: { libraryUuid: 'lib-1', uuid: 'cmp-1' }, layer: 1, x: 100, y: 100 }],
  ['auto_silkscreen', {}],
  ['move_silkscreen', { primitiveId: 'silk-1', x: 1, y: 2 }],
  ['screenshot', {}],
];

let pass = 0, fail = 0;
for (const [action, params] of cases) {
  try {
    const data = await execAction(action, params);
    const preview = typeof data === 'object' && data !== null ? JSON.stringify(data).slice(0, 90) : String(data);
    console.log('  ✔ ' + action.padEnd(28) + ' → ' + preview);
    pass++;
  } catch (e) {
    console.log('  ✗ ' + action.padEnd(28) + ' → ' + e.message.slice(0, 160));
    fail++;
  }
}

// 校验关键数据
const state = await execAction('get_state');
const assert = (cond, msg) => { if (!cond) { console.log('✗ ASSERT FAIL: ' + msg); fail++; } else { console.log('  ✔ assert: ' + msg); pass++; } };
assert(state.components?.length === 2, 'get_state returns 2 components');
assert(state.nets?.length === 3, 'get_state returns 3 nets');
assert(state.layerCount === 4 && Array.isArray(state.enabledCopperLayers) && state.enabledCopperLayers.includes(16), 'get_state counts hidden copper layer (layerStatus=2) as enabled');
const moveCall = (fakeEda.__modifyLog || []).find((m) => m.id === 'prim-U1');
assert(moveCall?.props?.x === 1500, 'move_component modified x=1500');
assert(moveCall?.props?.rotation === 90, 'move_component modified rotation=90');


// ─── 4. 高级功能测试（真实 BridgeClient 走官方协议）─────────────────
const pro = await import(pathToFileURL(path.join(ROOT, 'dist/tools/pro.js')).href);
const realBridge = new BridgeClient({ baseUrl: 'http://127.0.0.1:' + port });

const bom = await pro.exportBom(realBridge);
assert(bom.itemCount === 1, 'BOM: 1 类元件（R-10k x2）');
assert(bom.items[0].quantity === 2, 'BOM: R-10k 数量 2');

const conn = await pro.checkConnectivity(realBridge);
assert(conn.totalNets === 3, 'connectivity: 3 个网络');
assert(conn.nets.find((n) => n.net === 'VCC')?.padCount === 2, 'connectivity: VCC 有 2 个焊盘');
const connFiltered = await pro.checkConnectivity(realBridge, { nets: ['VCC'] });
assert(connFiltered.totalNets === 1 && connFiltered.nets[0].net === 'VCC', 'connectivity: nets 过滤生效');

const dens = await pro.currentDensityReport(realBridge);
assert(dens.report.find((n) => n.net === 'GND')?.trackCount === 1, 'density: GND 有 1 条走线');
assert(dens.report.find((n) => n.net === 'GND')?.minWidthMil === 10, 'density: GND 真实线宽 10mil (getState_LineWidth)');
assert(dens.report.find((n) => n.net === 'GND')?.estimatedCurrentA > 0.5, 'density: GND 载流非 0');

const fan = await pro.fanoutComponent(realBridge, { designator: 'U1' });
assert(fan.padCount === 5, 'fanout: U1 有 5 个焊盘');
assert(fan.fanoutCreated === 5, 'fanout: 创建 5 个过孔');

const route = await pro.autoRouteNets(realBridge, { nets: ['VCC', 'SDA'] });
assert(route.routedNets === 2, 'auto_route: 布线 2 个网络');
assert(route.totalTrackSegments >= 2, 'auto_route: 生成走线段');

const routeVia = await pro.autoRouteNets(realBridge, { nets: ['VCC'], useVias: true });
const lastVia = (fakeEda.__vias || []).at(-1);
assert(lastVia?.hole === 12 && lastVia?.dia === 24, 'auto_route useVias: 默认免费 4 层过孔 12/24 mil');
assert(routeVia.totalVias >= 1, 'auto_route useVias: 生成过孔');

const origDrc = fakeEda.pcb_Drc.check;
fakeEda.pcb_Drc.check = async () => [{ name: 'Silkscreen Overlap', count: 1, list: [{ msg: 'R1 overlaps U1' }] }];
const fixSilk = await pro.drcAutoFix(realBridge);
assert(fixSilk.fixesApplied.some((f) => f.includes('auto_silkscreen')), 'drc_autofix: 识别新版 categories 丝印问题并自动修复');
assert(fixSilk.remainingIssues.length === 1, 'drc_autofix: 准确返回剩余问题');
fakeEda.pcb_Drc.check = origDrc;
const fix = await pro.drcAutoFix(realBridge);
assert(fix.after.passed === true, 'drc_autofix: DRC 通过');

assert(fakeEda.__rebuilt === 1, 'create_pour_rect: 创建后自动重建覆铜');
assert(JSON.stringify(fakeEda.__regions?.[0]?.ruleTypes) === JSON.stringify([2, 5, 6, 7, 8]), 'create_keepout_rect: 默认合法枚举 [2,5,6,7,8]');
assert((fakeEda.__deleted || []).some((d) => d.cls === 'Line' && d.ids.includes('t-sel-1')), 'delete_selected: 按图元类型分发删除 Line');


// ─── 5. 高级功能 v2 ──────────────────────────────────────────────────
const clear = await pro.componentClearanceCheck(realBridge, {});
assert(clear.componentCount === 2, 'clearance: 2 个元件');
assert(typeof clear.violationCount === 'number', 'clearance: 返回违规数');

const diffs = await pro.routeDifferentialPairs(realBridge, {});
assert(diffs.routedPairs === 1, 'diff_pair: 1 个差分对');
assert(diffs.pairs[0].positiveSegments >= 1, 'diff_pair: 正网络已布线');

const healthRpt = await pro.designHealthReport(realBridge);
assert(healthRpt.summary.nets === 3, 'health: 3 个网络');
assert(typeof healthRpt.score === 'string', 'health: 有评分');

const pipe = await pro.autoFanoutAndRoute(realBridge);
assert(pipe.routing.routedNets >= 2, 'pipeline: 自动布线 >= 2 网络');
assert(typeof pipe.drcAfter.passed === 'boolean', 'pipeline: DRC 复检');


// ─── 6. 高级功能 v3 ──────────────────────────────────────────────────
const place = await pro.autoPlaceComponents(realBridge, { alignOriginToCentroid: true });
assert(place.moved >= 1, 'auto_place: 至少移动 1 个元件');
assert(place.totalComponents === 2, 'auto_place: 2 个元件');

const nl = await pro.netlistReport(realBridge);
assert(nl.componentCount === 2, 'netlist: 2 个元件');
assert(nl.nets.some((n) => n.net === 'VCC'), 'netlist: 含 VCC 网络');

const snap = await pro.designSnapshot(realBridge);
assert(snap.snapshotTaken === true, 'snapshot: 已建立');

// 移动一个元件后 diff
await realBridge.command('move_component', { designator: 'R1', x: 5000, y: 5000, rotation: 0 });
const diff = await pro.designDiff(realBridge);
assert(diff.moved.some((m) => m.designator === 'R1'), 'diff: 检测到 R1 移动');

const routeOA = await pro.autoRouteNets(realBridge, { nets: ['VCC'], clearance: 20 });
assert(routeOA.totalTrackSegments >= 1, 'route_oa: 障碍规避布线生成走线');
assert(routeOA.mode === 'single_layer_obstacle_aware', 'route_oa: 单层障碍规避模式');

const bomLCSC = await pro.exportBom(realBridge, { lcscCodes: { 'R-10k': 'C25744' } });
assert(bomLCSC.items[0].lcscCode === 'C25744', 'bom_lcsc: 料号映射生效');


// ─── 7. 高级功能 v4（网表→原理图 / eprj3）───────────────────────────
const p2 = pro.netlistToProtel2(await pro.netlistReport(realBridge));
assert(p2.includes('[VCC') && p2.includes('U1-1'), 'protel2: VCC 网络含引脚');

const gen = await pro.schGenerateFromNetlist(realBridge, { netlist: p2, type: 'Protel2' });
assert(gen.ok === true, 'sch_gen: setNetlist 调用成功');
assert(fakeEda.__setNetlist?.type === 'Protel2', 'sch_gen: 类型 Protel2');

const genPcb = await pro.schGenerateFromPcb(realBridge, {});
assert(genPcb.ok === true, 'sch_from_pcb: 一键生成成功');
assert(fakeEda.__setNetlist?.netlist.includes('['), 'sch_from_pcb: 网表格式正确');

// eprj3 工程检查器（临时 fixture）
const os = await import('node:os');
const fsx = await import('node:fs');
const fxDir = fsx.mkdtempSync(path.join(os.tmpdir(), 'jlcmcp-eprj3-'));
try {
  fsx.writeFileSync(path.join(fxDir, 'Demo.eprj3'), JSON.stringify({ type: 'PROJECT', name: 'Demo', version: 3 }));
  fsx.mkdirSync(path.join(fxDir, 'sch', 'Main'), { recursive: true });
  fsx.mkdirSync(path.join(fxDir, 'pcb'), { recursive: true });
  fsx.writeFileSync(path.join(fxDir, 'sch', 'Main', 'Sheet1.esch2'), '{"type":"DOCHEAD"}\n{"type":"META","title":"Sheet1"}\n{"type":"COMPONENT","designator":"U1"}\n{"type":"WIRE","net":"GND"}\n');
  fsx.writeFileSync(path.join(fxDir, 'pcb', 'Board.epcb2'), '{"type":"DOCHEAD"}\n{"type":"META"}\n{"type":"COMPONENT"}\n');
  const eprj = await pro.eprj3ProjectInfo(fxDir);
  assert(eprj.kind === 'project-folder', 'eprj3: 目录解析');
  assert(eprj.schematicSheets.includes('sch/Main/Sheet1.esch2'), 'eprj3: 识别原理图');
  assert(eprj.pcbFiles.includes('pcb/Board.epcb2'), 'eprj3: 识别 PCB');
  const eprjFile = await pro.eprj3ProjectInfo(path.join(fxDir, 'sch', 'Main', 'Sheet1.esch2'));
  assert(eprjFile.recordTypes?.COMPONENT === 1, 'eprj3: 源文件记录统计');
} finally {
  fsx.rmSync(fxDir, { recursive: true, force: true });
}

mockServer.close();
console.log('\n==== 结果: ' + pass + ' 通过 / ' + fail + ' 失败 ====');
process.exit(fail > 0 ? 1 : 0);
