import { z } from 'zod';
import {
  calcImpedance,
  calcWidthForImpedance,
  calcTraceWidth,
  calcViaInductance,
  calcGateRlcDamping,
  type ImpedanceType,
} from '../calculators.js';

export function registerCalculatorTools(server: any) {
  server.tool(
    'calc_impedance',
    '计算 PCB 走线阻抗与寄生 L\'/C\'（微带线采用 Hammerstad-Jensen 全范围精确模型），或反算线宽',
    {
      type: z.enum(['microstrip', 'stripline', 'diff_microstrip', 'diff_stripline']).describe('走线类型'),
      width: z.number().optional().describe('线宽 (mil)，与 targetImpedance 二选一'),
      targetImpedance: z.number().optional().describe('目标阻抗 (Ω)，填此项则反算线宽'),
      thickness: z.number().optional().describe('铜厚 (mil)，默认 1.4 (1oz)'),
      height: z.number().describe('介质厚度 (mil)'),
      er: z.number().optional().describe('介电常数，默认 4.3 (FR4)'),
      spacing: z.number().optional().describe('差分间距 (mil)，差分模式必填'),
    },
    async (args: {
      type: ImpedanceType;
      width?: number;
      targetImpedance?: number;
      thickness?: number;
      height: number;
      er?: number;
      spacing?: number;
    }) => {
      try {
        if (args.targetImpedance !== undefined) {
          const result = calcWidthForImpedance({
            type: args.type,
            targetImpedance: args.targetImpedance,
            thickness: args.thickness,
            height: args.height,
            er: args.er,
            spacing: args.spacing,
          });
          return {
            content: [{
              type: 'text' as const,
              text: JSON.stringify({
                mode: 'reverse',
                targetImpedance: args.targetImpedance,
                recommendedWidth: result.width,
                actualImpedance: result.impedance,
                error: result.error,
                converged: result.converged,
                ...(result.warning ? { warning: result.warning } : {}),
                unit: 'mil / Ω',
              }, null, 2),
            }],
          };
        }

        if (args.width === undefined) {
          return {
            content: [{ type: 'text' as const, text: '错误：需要提供 width 或 targetImpedance' }],
            isError: true,
          };
        }

        const result = calcImpedance({
          type: args.type,
          width: args.width,
          thickness: args.thickness,
          height: args.height,
          er: args.er,
          spacing: args.spacing,
        });
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              mode: 'forward',
              impedance: result.impedance,
              erEff: result.erEff,
              inductanceNhPerMm: result.inductanceNhPerMm,
              capacitancePfPerMm: result.capacitancePfPerMm,
              model: result.model,
              type: result.type,
              unit: 'Ω / nH/mm / pF/mm',
              params: result.params,
            }, null, 2),
          }],
        };
      } catch (e: any) {
        return {
          content: [{ type: 'text' as const, text: `计算错误：${e.message}` }],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'calc_trace_width',
    '根据载流要求计算最小走线宽度 (IPC-2221)',
    {
      current: z.number().describe('电流 (A)'),
      thickness: z.number().optional().describe('铜厚 (mil)，默认 1.4 (1oz)'),
      tempRise: z.number().optional().describe('允许温升 (°C)，默认 10'),
      layer: z.enum(['external', 'internal']).optional().describe('走线层类型，默认 external'),
    },
    async (args: {
      current: number;
      thickness?: number;
      tempRise?: number;
      layer?: 'external' | 'internal';
    }) => {
      try {
        const result = calcTraceWidth({
          current: args.current,
          thickness: args.thickness,
          tempRise: args.tempRise,
          layer: args.layer ?? 'external',
        });
        return {
          content: [{
            type: 'text' as const,
            text: JSON.stringify({
              minWidth: result.minWidth,
              crossSection: result.crossSection,
              current: result.current,
              tempRise: result.tempRise,
              layer: result.layer,
              unit: 'mil',
            }, null, 2),
          }],
        };
      } catch (e: any) {
        return {
          content: [{ type: 'text' as const, text: `计算错误：${e.message}` }],
          isError: true,
        };
      }
    },
  );

  server.tool(
    'calc_via_inductance',
    '计算单颗过孔寄生电感（TI SLLA284G Eq.2）',
    {
      heightMm: z.number().describe('过孔连接层间长度 (mm)，如 L1->L2 0.21、L1->L3 1.35'),
      drillMm: z.number().describe('过孔钻孔直径 (mm)，免费 4 层常用 0.30'),
    },
    async (args: { heightMm: number; drillMm: number }) => {
      try {
        const result = calcViaInductance(args.heightMm, args.drillMm);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
      } catch (e: any) {
        return { content: [{ type: 'text' as const, text: `计算错误：${e.message}` }], isError: true };
      }
    },
  );

  server.tool(
    'calc_gate_rlc',
    '计算 SiC/MOSFET 栅极驱动二阶串联 RLC 阻尼系数、Q 值、谐振频率与阶跃超调量',
    {
      rTotalOhm: z.number().describe('驱动环路总等效电阻 (Ω)'),
      lTotalNh: z.number().describe('驱动环路总寄生电感 (nH)'),
      cissNf: z.number().describe('MOSFET 输入电容 Ciss (nF)'),
    },
    async (args: { rTotalOhm: number; lTotalNh: number; cissNf: number }) => {
      try {
        const result = calcGateRlcDamping(args.rTotalOhm, args.lTotalNh, args.cissNf);
        return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
      } catch (e: any) {
        return { content: [{ type: 'text' as const, text: `计算错误：${e.message}` }], isError: true };
      }
    },
  );
}
