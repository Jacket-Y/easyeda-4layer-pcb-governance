#!/usr/bin/env node
/**
 * Offline unit & contract tests verifying all P0/P1/P2 fixes in tools/jlcmcp/dist.
 * Run after `npm.cmd run build`.
 */
import assert from 'node:assert/strict';
import {
  calcImpedance,
  calcWidthForImpedance,
  calcIpcCurrent,
  calcViaInductance,
  calcGateRlcDamping,
} from '../dist/calculators.js';
import { actionToCode, SUPPORTED_ACTIONS } from '../dist/codegen.js';
import { OVERRIDDEN_ACTIONS } from '../dist/codegen/overrides.js';
import { SUPPORTED_ACTIONS as GENERATED_SUPPORTED } from '../dist/codegen/generated.js';
import { registerAllTools } from '../dist/index.js';
import { BridgeClient } from '../dist/bridge-client.js';

const MM_TO_MIL = 1 / 0.0254;

// 1. Hammerstad-Jensen wide microstrip (PCB4 JLC04161H-7628: W=1.5mm, H=0.21mm, T=0.035mm, Er=4.4)
const ms7628 = calcImpedance({
  type: 'microstrip',
  width: 1.5 * MM_TO_MIL,
  height: 0.21 * MM_TO_MIL,
  thickness: 0.035 * MM_TO_MIL,
  er: 4.4,
});
assert.equal(ms7628.model, 'Hammerstad-Jensen');
assert.ok(ms7628.impedance > 18 && ms7628.impedance < 22, `Unexpected Z0: ${ms7628.impedance}`);
assert.ok(
  ms7628.inductanceNhPerMm > 0.11 && ms7628.inductanceNhPerMm < 0.145,
  `Unexpected L': ${ms7628.inductanceNhPerMm}`,
);

// 2. Even wider trace W=1.8mm must stay positive (old formula returned -5.8 Ω!)
const msWide = calcImpedance({
  type: 'microstrip',
  width: 1.8 * MM_TO_MIL,
  height: 0.21 * MM_TO_MIL,
  thickness: 0.035 * MM_TO_MIL,
  er: 4.4,
});
assert.ok(msWide.impedance > 14 && msWide.impedance < 19, `Wide trace collapsed: ${msWide.impedance}`);

// 2b. Narrow microstrip W=3, H=60, T=1.4, Er=4.4 (verifies Hammerstad-Jensen Eq.6 tanh² in numerator!)
const msNarrow = calcImpedance({
  type: 'microstrip',
  width: 3,
  height: 60,
  thickness: 1.4,
  er: 4.4,
});
assert.ok(
  Math.abs(msNarrow.impedance - 165.31) < 0.5,
  `Narrow microstrip Z0 wrong (tanh² bug?): ${msNarrow.impedance}`,
);

// 2c. Wadell stripline & diff_stripline must stay positive even for wide traces!
const slWide = calcImpedance({
  type: 'stripline',
  width: 15,
  height: 10,
  thickness: 1.4,
  er: 4.4,
});
assert.equal(slWide.model, 'Wadell-Stripline');
assert.ok(Math.abs(slWide.impedance - 18.86) < 0.5, `Wide stripline wrong: ${slWide.impedance}`);

const slDiff = calcImpedance({
  type: 'diff_stripline',
  width: 5,
  height: 10,
  thickness: 1.4,
  er: 4.4,
  spacing: 5,
});
assert.equal(slDiff.model, 'Wadell-Diff-Stripline');
assert.ok(Math.abs(slDiff.impedance - 68.37) < 1.0, `Diff stripline wrong: ${slDiff.impedance}`);

const msDiff = calcImpedance({
  type: 'diff_microstrip',
  width: 6,
  height: 8.28,
  thickness: 1.4,
  er: 4.4,
  spacing: 6,
});
assert.ok(typeof msDiff.capacitancePfPerMm === 'number' && msDiff.capacitancePfPerMm > 0, `diff_microstrip must return capacitancePfPerMm, got ${msDiff.capacitancePfPerMm}`);

// 2d. Out-of-range calcWidthForImpedance must report converged: false + warning
const oorHigh = calcWidthForImpedance({
  type: 'microstrip',
  targetImpedance: 500,
  height: 8.28,
  thickness: 1.4,
  er: 4.4,
});
assert.equal(oorHigh.converged, false, 'Out-of-range high impedance must set converged=false');
assert.ok(oorHigh.warning, 'Out-of-range high impedance must include warning');

const oorLow = calcWidthForImpedance({
  type: 'microstrip',
  targetImpedance: 1,
  height: 8.28,
  thickness: 1.4,
  er: 4.4,
});
assert.equal(oorLow.converged, false, 'Out-of-range low impedance must set converged=false');
assert.ok(oorLow.warning, 'Out-of-range low impedance must include warning');

// 3. IPC-2221 exact current formula: 10 mil x 1.4 mil (1oz) @ ΔT=10°C -> ~0.95 A (NOT 15 A!)
const i10mil = calcIpcCurrent(14, 10, 'external');
assert.ok(i10mil > 0.8 && i10mil < 1.15, `Unexpected IPC-2221 current for 10mil 1oz: ${i10mil}`);

// 4. TI SLLA284G Eq.2 via inductance
const vShort = calcViaInductance(0.21, 0.30);
const vShort3313 = calcViaInductance(0.11, 0.30);
const vCore = calcViaInductance(1.35, 0.30);
assert.ok(Math.abs(vShort.inductanceNh - 0.085) < 0.005, `L1->L2 7628 via mismatch: ${vShort.inductanceNh}`);
assert.ok(Math.abs(vShort3313.inductanceNh - 0.030) < 0.003, `L1->L2 3313 via mismatch: ${vShort3313.inductanceNh}`);
assert.ok(Math.abs(vCore.inductanceNh - 1.050) < 0.015, `L1->L3 via mismatch: ${vCore.inductanceNh}`);

// 5. Gate RLC damping (PCB4 Off 7628: 3.35 Ω, 12.5 nH, 2.5 nF)
const rlc = calcGateRlcDamping(3.35, 12.5, 2.5);
assert.ok(Math.abs(rlc.f0Mhz - 28.47) < 0.2, `f0 mismatch: ${rlc.f0Mhz}`);
assert.ok(Math.abs(rlc.zeta - 0.749) < 0.01, `zeta mismatch: ${rlc.zeta}`);
assert.ok(Math.abs(rlc.qFactor - 0.667) < 0.01, `Q mismatch: ${rlc.qFactor}`);
assert.ok(Math.abs(rlc.overshootPercent - 2.87) < 0.15, `Mp mismatch: ${rlc.overshootPercent}`);

// 6. Verify ZERO orphan override keys (every OVERRIDDEN_ACTIONS key matches a real action)
const generatedSet = new Set(GENERATED_SUPPORTED);
const orphanOverrides = Object.keys(OVERRIDDEN_ACTIONS).filter((k) => !generatedSet.has(k));
assert.deepEqual(orphanOverrides, [], `Orphan OVERRIDDEN_ACTIONS keys detected: ${orphanOverrides.join(', ')}`);

// 7. Codegen override assertions (every historical P0 bug fixed)
const viaCode = actionToCode('create_via', { net: 'GND1', x: 100, y: 200, drill: 12, diameter: 24 });
assert.ok(viaCode.includes('params?.holeDiameter ?? params?.drill'), 'create_via must accept drill');

const stateCode = actionToCode('get_state');
assert.ok(stateCode.includes('pcb_Layer?.getAllLayers'), 'get_state must count real enabled layers');
assert.ok(stateCode.includes('layerStatus) !== 0'), 'get_state must count HIDDEN copper layers (layerStatus !== 0)');
assert.ok(!stateCode.includes('layerCount: 2,'), 'get_state must not hardcode layerCount: 2');

const boardCode = actionToCode('get_board_info');
assert.ok(boardCode.includes('info?.schematic?.uuid'), 'get_board_info must read schematic.uuid');

const padsCode = actionToCode('get_pads', { designator: 'U1' });
assert.ok(padsCode.includes('targetDes'), 'get_pads must filter by designator');
assert.ok(padsCode.includes('getState_PadNumber'), 'get_pads must return real padNumber');
assert.ok(padsCode.includes('getState_Rotation'), 'get_pads must return pad rotation');

const tracksCode = actionToCode('get_tracks', { net: 'GND' });
assert.ok(tracksCode.includes('getState_LineWidth'), 'get_tracks must use getState_LineWidth');
assert.ok(!tracksCode.includes('getState_Width'), 'get_tracks must not call nonexistent getState_Width');

const netPrimCode = actionToCode('get_net_primitives', { net: 'GND' });
assert.ok(netPrimCode.includes('getState_LineWidth'), 'get_net_primitives must use getState_LineWidth');
assert.ok(netPrimCode.includes('getAllPinsByPrimitiveId'), 'get_net_primitives must include component pins');

const relocCode = actionToCode('relocate_component', { designator: 'R1', x: 100, y: 200 });
assert.ok(!relocCode.includes('padNets.map'), 'relocate_component must not map string[] padNets via p.net');
assert.ok(relocCode.includes('getAllPinsByPrimitiveId'), 'relocate_component must read real pin nets');

const pourCode = actionToCode('create_pour_rect', { net: 'GND1', layer: 15, x1: 0, y1: 0, x2: 100, y2: 100 });
assert.ok(!pourCode.includes('layerCandidates'), 'create_pour_rect must NOT silently fallback across layers');
assert.ok(pourCode.includes('preserveSilos === true ? true : false'), 'create_pour_rect must default preserveSilos=false');
assert.ok(pourCode.includes('rebuildCopperRegions'), 'create_pour_rect must rebuild copper regions');
assert.ok(!pourCode.includes("'R'"), 'create_pour_rect must use explicit 4-vertex polygon instead of R origin bug');

const keepoutCode = actionToCode('create_keepout_rect', { layer: 15, x1: 0, y1: 0, x2: 100, y2: 100 });
assert.ok(!keepoutCode.includes('layerCandidates'), 'create_keepout_rect must NOT silently fallback across layers');
assert.ok(keepoutCode.includes('[2, 5, 6, 7, 8]'), 'create_keepout_rect must default to legal EPCB_PrimitiveRegionRuleType [2,5,6,7,8]');
assert.ok(keepoutCode.includes('VALID_RULE_TYPES'), 'create_keepout_rect must validate ruleTypes');

const drcCode = actionToCode('run_drc', { strict: true });
assert.ok(drcCode.includes('item?.list'), 'run_drc must parse official {name,count,list} array');

const schCode = actionToCode('get_schematic_state');
assert.ok(schCode.includes('getState_UniqueId'), 'get_schematic_state must read real uniqueId');
assert.ok(!schCode.includes('getState_LibraryUuid'), 'get_schematic_state must not call nonexistent getState_LibraryUuid');

const silkCode = actionToCode('get_silkscreens');
assert.ok(silkCode.includes('pcb_PrimitiveAttribute'), 'get_silkscreens must include Designator attributes');
assert.ok(silkCode.includes('getState_ValueVisible'), 'get_silkscreens must use getState_ValueVisible');

const selCode = actionToCode('select_component', { designator: 'U1' });
assert.ok(selCode.includes('doSelectPrimitives'), 'select_component must use doSelectPrimitives');

const delCode = actionToCode('delete_selected');
assert.ok(delCode.includes('getAllSelectedPrimitives'), 'delete_selected must fetch selected primitive objects');
assert.ok(delCode.includes('getState_PrimitiveType'), 'delete_selected must dispatch by primitive type');
assert.ok(!delCode.includes('pcb_Primitive?.delete'), 'delete_selected must NOT call nonexistent pcb_Primitive.delete');

// 8. Verify mechanical read-only mode registers ZERO write/delete/execute_code tools
const roTools = [];
const mockRoServer = { tool: (name) => roTools.push(name) };
registerAllTools(mockRoServer, new BridgeClient({ autoSpawn: false }), { readOnly: true });
const forbiddenInReadOnly = [
  'pcb_execute_code',
  'pcb_move_component',
  'pcb_relocate_component',
  'pcb_batch_move',
  'pcb_delete_selected',
  'pcb_create_component',
  'pcb_route_track',
  'pcb_create_via',
  'pcb_delete_tracks',
  'pcb_delete_via',
  'pcb_create_copper_pour',
  'pcb_delete_pour',
  'pcb_create_keepout',
  'pcb_delete_keepout',
  'pcb_move_silkscreen',
  'pcb_auto_silkscreen',
  'pcb_create_diff_pair',
  'pcb_delete_diff_pair',
  'pcb_create_equal_length',
  'pcb_delete_equal_length',
  'pcb_fanout_component',
  'pcb_auto_route_nets',
  'pcb_drc_autofix',
  'pcb_route_differential_pairs',
  'pcb_auto_fanout_and_route',
  'pcb_auto_place_components',
  'sch_generate_from_netlist',
  'sch_generate_from_pcb',
  'pcb_manage_designators',
  'pcb_delete_copper_fills_safe',
  'pcb_agent',
];
const leaked = forbiddenInReadOnly.filter((t) => roTools.includes(t));
assert.deepEqual(leaked, [], `Write tools leaked in readOnly mode: ${leaked.join(', ')}`);
assert.ok(roTools.includes('pcb_get_full_snapshot'), 'readOnly mode must keep pcb_get_full_snapshot');
assert.ok(roTools.includes('sch_pcb_g4_audit'), 'readOnly mode must keep sch_pcb_g4_audit');
assert.ok(roTools.includes('pcb_run_drc_clean'), 'readOnly mode must keep pcb_run_drc_clean');

console.log('ALL jlcmcp FIX + CONTRACT + READONLY TESTS PASSED!');
console.log({
  supportedActions: SUPPORTED_ACTIONS.length,
  readOnlyToolCount: roTools.length,
  ms7628: { z0: ms7628.impedance, lNhPerMm: ms7628.inductanceNhPerMm },
  msWideZ0: msWide.impedance,
  msNarrowZ0: msNarrow.impedance,
  slWideZ0: slWide.impedance,
  slDiffZ0: slDiff.impedance,
  i10milA: Number(i10mil.toFixed(3)),
  vShort7628: vShort.inductanceNh,
  vShort3313: vShort3313.inductanceNh,
  vCore: vCore.inductanceNh,
  rlc,
});
