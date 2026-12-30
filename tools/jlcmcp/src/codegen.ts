/**
 * codegen.ts
 *
 * 动作 → 官方 Bridge 执行代码。
 * 优先级：OVERRIDDEN_ACTIONS（修复版） > 内联官方实现 > GENERATED_ACTIONS（遗留自动生成）。
 */
import { GENERATED_ACTIONS, SUPPORTED_ACTIONS as GENERATED_SUPPORTED } from './codegen/generated.js';
import { OVERRIDDEN_ACTIONS } from './codegen/overrides.js';

export const SUPPORTED_ACTIONS: string[] = Array.from(
  new Set([
    ...GENERATED_SUPPORTED,
    ...Object.keys(OVERRIDDEN_ACTIONS),
    'ping',
    'select_component',
    'delete_selected',
  ]),
);

export function actionToCode(action: string, params: Record<string, unknown> = {}): string {
  const paramsJson = JSON.stringify(params ?? {});

  switch (action) {
    case 'ping':
      return `return (async () => { return { message: 'pong', timestamp: Date.now() }; })();`;

    case 'select_component': {
      const designator = String(params?.designator ?? '').trim();
      if (!designator) throw new Error('designator is required');
      return `return (async () => {
  const api = eda;
  const comps = (await api?.pcb_PrimitiveComponent?.getAll?.()) || [];
  const target = comps.find((c) => c?.getState_Designator?.() === ${JSON.stringify(designator)});
  if (!target) throw new Error('component not found: ' + ${JSON.stringify(designator)});
  const pid = target.getState_PrimitiveId();
  if (api?.pcb_SelectControl?.doSelectPrimitives) {
    await api.pcb_SelectControl.doSelectPrimitives([pid]);
    return { selected: ${JSON.stringify(designator)}, primitiveId: pid };
  }
  throw new Error('pcb_SelectControl.doSelectPrimitives not supported');
})()`;
    }

    case 'delete_selected':
      return `return (async () => {
  const api = eda;
  const prims = (await api?.pcb_SelectControl?.getAllSelectedPrimitives?.()) || [];
  if (!Array.isArray(prims) || prims.length === 0) return { deleted: false, count: 0, byType: {} };
  const TYPE_TO_CLASS = {
    Line: 'pcb_PrimitiveLine',
    Arc: 'pcb_PrimitiveArc',
    Via: 'pcb_PrimitiveVia',
    Component: 'pcb_PrimitiveComponent',
    Pour: 'pcb_PrimitivePour',
    Fill: 'pcb_PrimitiveFill',
    Region: 'pcb_PrimitiveRegion',
    String: 'pcb_PrimitiveString',
    Pad: 'pcb_PrimitivePad',
    Polyline: 'pcb_PrimitivePolyline',
    Attribute: 'pcb_PrimitiveAttribute',
    Dimension: 'pcb_PrimitiveDimension',
    Image: 'pcb_PrimitiveImage',
    Object: 'pcb_PrimitiveObject',
  };
  const groups = new Map();
  const unsupportedTypes = [];
  for (const p of prims) {
    const pid = p?.getState_PrimitiveId?.();
    const ptype = String(p?.getState_PrimitiveType?.() || '');
    const cls = TYPE_TO_CLASS[ptype];
    if (!pid) continue;
    if (!cls || typeof api?.[cls]?.delete !== 'function') {
      unsupportedTypes.push(ptype || 'unknown');
      continue;
    }
    if (!groups.has(cls)) groups.set(cls, { ptype, ids: [] });
    groups.get(cls).ids.push(pid);
  }
  const byType = {};
  const ids = [];
  for (const [cls, info] of groups.entries()) {
    await api[cls].delete(info.ids);
    byType[info.ptype] = info.ids.length;
    ids.push(...info.ids);
  }
  if (ids.length === 0) {
    throw new Error('Selected primitives could not be deleted (unsupported types: ' + Array.from(new Set(unsupportedTypes)).join(', ') + ')');
  }
  return { deleted: true, count: ids.length, ids, byType, unsupportedTypes: Array.from(new Set(unsupportedTypes)) };
})()`;

    default:
      break;
  }

  const tpl = OVERRIDDEN_ACTIONS[action] ?? GENERATED_ACTIONS[action];
  if (!tpl) {
    throw new Error(`unknown action: ${action} (supported: ${SUPPORTED_ACTIONS.join(', ')})`);
  }
  return `return (async () => {
${tpl.pre}

const params = ${paramsJson};
return await (${tpl.rootJs})(params);
})()`;
}
