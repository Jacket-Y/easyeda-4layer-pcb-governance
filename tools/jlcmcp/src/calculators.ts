// 阻抗、寄生参数 & IPC-2221 线宽计算器 — 纯数学函数，不依赖 bridge

export type ImpedanceType = 'microstrip' | 'stripline' | 'diff_microstrip' | 'diff_stripline';

export interface ImpedanceParams {
  type: ImpedanceType;
  width: number;      // mil
  thickness?: number;  // mil, default 1.4 (1oz)
  height: number;      // mil, 介质厚度
  er?: number;         // 介电常数, default 4.3 (FR4)
  spacing?: number;    // mil, 差分间距（差分模式必填）
}

export interface ImpedanceResult {
  impedance: number;           // Ω
  erEff?: number;              // 有效介电常数
  inductanceNhPerMm?: number;  // nH/mm
  capacitancePfPerMm?: number; // pF/mm
  model: string;
  type: ImpedanceType;
  params: ImpedanceParams;
}

export interface WidthForImpedanceParams {
  type: ImpedanceType;
  targetImpedance: number; // Ω
  thickness?: number;
  height: number;
  er?: number;
  spacing?: number;        // 差分模式：固定间距求线宽
}

export interface WidthForImpedanceResult {
  width: number;
  impedance: number;
  error: number;           // 实际阻抗与目标的偏差 Ω
  converged: boolean;
  warning?: string;
}

export interface TraceWidthParams {
  current: number;     // A
  thickness?: number;  // mil, default 1.4
  tempRise?: number;   // °C, default 10
  layer: 'external' | 'internal';
}

export interface TraceWidthResult {
  minWidth: number;    // mil
  crossSection: number; // mil²
  current: number;
  tempRise: number;
  layer: string;
}

export interface ViaInductanceResult {
  heightMm: number;
  drillMm: number;
  inductanceNh: number;
  formula: string;
}

export interface GateRlcResult {
  rTotalOhm: number;
  lTotalNh: number;
  cissNf: number;
  f0Mhz: number;
  zeta: number;
  qFactor: number;
  overshootPercent: number;
}

const C0_MM_PER_NS = 299.792458; // 光速 (mm/ns)
const MIL_TO_MM = 0.0254;
const MM_TO_INCH = 1 / 25.4;

/**
 * Hammerstad-Jensen 精确微带线模型（全范围 W/H 均稳定，避免窄线公式在宽功率线上产生负阻抗）
 */
function calcMicrostripHammerstadJensen(W: number, H: number, T: number, Er: number): {
  z0: number;
  erEff: number;
  lNhPerMm: number;
  cPfPerMm: number;
} {
  if (W <= 0 || H <= 0) {
    throw new Error('微带线 width 和 height 必须 > 0');
  }
  const u0 = W / H;
  const tNorm = Math.max(0, T) / H;

  // 厚度修正 (Hammerstad-Jensen 1980 Eq.6: Δu1 = (t/π)*ln(1 + 4e*tanh²(√(6.517u))/t))
  let du1 = 0;
  let dur = 0;
  if (tNorm > 0) {
    const tanhSq = Math.pow(Math.tanh(Math.sqrt(6.517 * Math.max(u0, 1e-6))), 2);
    du1 = (tNorm / Math.PI) * Math.log(1 + (4 * Math.E * tanhSq) / tNorm);
    dur = 0.5 * (1 + 1 / Math.cosh(Math.sqrt(Math.max(0, Er - 1)))) * du1;
  }
  const u = Math.max(1e-4, u0 + dur);

  // 有效介电常数 (Hammerstad-Jensen)
  const u4 = Math.pow(u, 4);
  const a =
    1 +
    (1 / 49) * Math.log((u4 + Math.pow(u / 52, 2)) / (u4 + 0.432)) +
    (1 / 18.7) * Math.log(1 + Math.pow(u / 18.1, 3));
  const b = 0.564 * Math.pow((Er - 0.9) / (Er + 3), 0.053);
  const erEff =
    (Er + 1) / 2 +
    ((Er - 1) / 2) * Math.pow(1 + 10 / u, -a * b);

  // 真空特征阻抗 Z01(u)
  const f = 6 + (2 * Math.PI - 6) * Math.exp(-Math.pow(30.666 / u, 0.7528));
  const z01 = 60 * Math.log(f / u + Math.sqrt(1 + 4 / (u * u)));
  const z0 = z01 / Math.sqrt(erEff);

  // 单位长度分布参数: L' = Z0 * sqrt(erEff) / c0, C' = sqrt(erEff) / (Z0 * c0)
  const lNhPerMm = (z0 * Math.sqrt(erEff)) / C0_MM_PER_NS;
  const cPfPerMm = (Math.sqrt(erEff) / (z0 * C0_MM_PER_NS)) * 1000;

  return { z0, erEff, lNhPerMm, cPfPerMm };
}

/**
 * Wadell 全范围对称带状线精确模型 (B = 两参考平面总间距 height, T = 铜厚)
 */
function calcStriplineWadell(W: number, B: number, T: number, Er: number): {
  z0: number;
  lNhPerMm: number;
  cPfPerMm: number;
} {
  if (W <= 0 || B <= 0 || Er <= 0) {
    throw new Error('带状线 width, height(B), er 必须 > 0');
  }
  const tEff = Math.max(0, T);
  if (B <= tEff) {
    throw new Error('带状线参考平面总间距 height(B) 必须大于铜厚 thickness(T)');
  }
  const m = (6 * (B - tEff)) / (3 * B - tEff);
  const dw =
    tEff > 0
      ? (tEff / Math.PI) *
        (1 - 0.5 * Math.log(Math.pow(tEff / (2 * B - tEff), 2) + Math.pow((0.0796 * tEff) / (W + 1.1 * tEff), m)))
      : 0;
  const Wp = Math.max(1e-6, W + dw);
  const k = (4 / Math.PI) * ((B - tEff) / Wp);
  const z0 = (30 / Math.sqrt(Er)) * Math.log(1 + k * (2 * k + Math.sqrt(4 * k * k + 6.27)));
  if (!Number.isFinite(z0) || z0 <= 0) {
    throw new Error(`带状线阻抗计算异常: z0=${z0}`);
  }
  const lNhPerMm = (z0 * Math.sqrt(Er)) / C0_MM_PER_NS;
  const cPfPerMm = (Math.sqrt(Er) / (z0 * C0_MM_PER_NS)) * 1000;
  return { z0, lNhPerMm, cPfPerMm };
}

/** 计算单端/差分阻抗（微带线采用 Hammerstad-Jensen，带状线采用 Wadell 全范围精确模型） */
export function calcImpedance(params: ImpedanceParams): ImpedanceResult {
  const W = params.width;
  const T = params.thickness ?? 1.4;
  const H = params.height;
  const Er = params.er ?? 4.3;
  const S = params.spacing ?? 0;

  let Z0: number;
  let erEff: number | undefined;
  let lNhPerMm: number | undefined;
  let cPfPerMm: number | undefined;
  let model = 'IPC-2141';

  switch (params.type) {
    case 'microstrip': {
      const res = calcMicrostripHammerstadJensen(W, H, T, Er);
      Z0 = res.z0;
      erEff = Math.round(res.erEff * 1000) / 1000;
      lNhPerMm = Math.round(res.lNhPerMm * 1000) / 1000;
      cPfPerMm = Math.round(res.cPfPerMm * 1000) / 1000;
      model = 'Hammerstad-Jensen';
      break;
    }
    case 'stripline': {
      const res = calcStriplineWadell(W, H, T, Er);
      Z0 = res.z0;
      erEff = Er;
      lNhPerMm = Math.round(res.lNhPerMm * 1000) / 1000;
      cPfPerMm = Math.round(res.cPfPerMm * 1000) / 1000;
      model = 'Wadell-Stripline';
      break;
    }
    case 'diff_microstrip': {
      if (!params.spacing) throw new Error('差分微带线需要 spacing 参数');
      const single = calcMicrostripHammerstadJensen(W, H, T, Er);
      Z0 = 2 * single.z0 * (1 - 0.48 * Math.exp(-0.96 * S / H));
      erEff = Math.round(single.erEff * 1000) / 1000;
      lNhPerMm = Math.round(((Z0 * Math.sqrt(single.erEff)) / C0_MM_PER_NS) * 1000) / 1000;
      cPfPerMm = Math.round(((Math.sqrt(single.erEff) / (Z0 * C0_MM_PER_NS)) * 1000) * 1000) / 1000;
      model = 'Hammerstad-Jensen-Diff';
      break;
    }
    case 'diff_stripline': {
      if (!params.spacing || params.spacing <= 0) throw new Error('差分带状线需要 spacing > 0');
      const single = calcStriplineWadell(W, H, T, Er);
      Z0 = 2 * single.z0 * (1 - 0.347 * Math.exp((-2.9 * S) / H));
      if (!Number.isFinite(Z0) || Z0 <= 0) {
        throw new Error(`差分带状线阻抗计算异常: Z0=${Z0}`);
      }
      erEff = Er;
      lNhPerMm = Math.round(((Z0 * Math.sqrt(Er)) / C0_MM_PER_NS) * 1000) / 1000;
      cPfPerMm = Math.round(((Math.sqrt(Er) / (Z0 * C0_MM_PER_NS)) * 1000) * 1000) / 1000;
      model = 'Wadell-Diff-Stripline';
      break;
    }
    default:
      throw new Error(`未知阻抗类型: ${params.type}`);
  }

  return {
    impedance: Math.round(Z0 * 100) / 100,
    erEff,
    inductanceNhPerMm: lNhPerMm,
    capacitancePfPerMm: cPfPerMm,
    model,
    type: params.type,
    params,
  };
}

/** 二分法反算线宽：给定目标阻抗，求满足条件的线宽 */
export function calcWidthForImpedance(params: WidthForImpedanceParams): WidthForImpedanceResult {
  const target = params.targetImpedance;
  let lo = 0.5;   // mil
  let hi = 400;   // mil (支持宽功率微带线)
  const maxIter = 100;
  const tolerance = 0.01; // Ω

  const zLo = calcImpedance({ ...params, width: lo } as ImpedanceParams).impedance;
  const zHi = calcImpedance({ ...params, width: hi } as ImpedanceParams).impedance;
  if (target > zLo) {
    return {
      width: lo,
      impedance: zLo,
      error: Math.round((zLo - target) * 100) / 100,
      converged: false,
      warning: `目标阻抗 ${target} Ω 高于最小线宽 ${lo} mil 可达上限 ${zLo} Ω`,
    };
  }
  if (target < zHi) {
    return {
      width: hi,
      impedance: zHi,
      error: Math.round((zHi - target) * 100) / 100,
      converged: false,
      warning: `目标阻抗 ${target} Ω 低于最大线宽 ${hi} mil 可达下限 ${zHi} Ω`,
    };
  }

  for (let i = 0; i < maxIter; i++) {
    const mid = (lo + hi) / 2;
    const z = calcImpedance({ ...params, width: mid } as ImpedanceParams).impedance;
    if (Math.abs(z - target) < tolerance) {
      return {
        width: Math.round(mid * 100) / 100,
        impedance: z,
        error: Math.round((z - target) * 100) / 100,
        converged: true,
      };
    }
    if (z > target) lo = mid;
    else hi = mid;
  }

  const finalW = (lo + hi) / 2;
  const finalZ = calcImpedance({ ...params, width: finalW } as ImpedanceParams).impedance;
  const err = Math.round((finalZ - target) * 100) / 100;
  const converged = Math.abs(finalZ - target) < 0.1;
  return {
    width: Math.round(finalW * 100) / 100,
    impedance: finalZ,
    error: err,
    converged,
    ...(converged ? {} : { warning: `二分搜索未在容差内收敛，残差 ${err} Ω` }),
  };
}

/**
 * IPC-2221 载流能力精确公式: I = k * ΔT^0.44 * A_mil2^0.725
 */
export function calcIpcCurrent(
  areaMil2: number,
  tempRise = 10,
  layer: 'external' | 'internal' = 'external',
): number {
  if (areaMil2 <= 0 || tempRise <= 0) return 0;
  const k = layer === 'external' ? 0.048 : 0.024;
  return k * Math.pow(tempRise, 0.44) * Math.pow(areaMil2, 0.725);
}

/** IPC-2221 线宽计算：给定电流，求最小线宽 */
export function calcTraceWidth(params: TraceWidthParams): TraceWidthResult {
  const I = params.current;
  const T_copper = params.thickness ?? 1.4; // mil
  const dT = params.tempRise ?? 10;         // °C
  const layer = params.layer;

  const k = layer === 'external' ? 0.048 : 0.024;
  const b = 0.44;
  const c = 0.725;

  const A = Math.pow(I / (k * Math.pow(dT, b)), 1 / c);
  const W = A / T_copper;

  return {
    minWidth: Math.round(W * 100) / 100,
    crossSection: Math.round(A * 100) / 100,
    current: I,
    tempRise: dT,
    layer,
  };
}

/**
 * TI SLLA284G Eq.2 单过孔寄生电感公式:
 * L_via [nH] = 5.08 * h_in * [ln(4 * h_in / d_in) + 1]
 */
export function calcViaInductance(heightMm: number, drillMm: number): ViaInductanceResult {
  if (heightMm <= 0 || drillMm <= 0) {
    throw new Error('heightMm 和 drillMm 必须 > 0');
  }
  const hIn = heightMm * MM_TO_INCH;
  const dIn = drillMm * MM_TO_INCH;
  const lNh = 5.08 * hIn * (Math.log((4 * hIn) / dIn) + 1);
  return {
    heightMm,
    drillMm,
    inductanceNh: Math.round(lNh * 1000) / 1000,
    formula: 'TI SLLA284G Eq.2: 5.08*h_in*[ln(4*h_in/d_in)+1]',
  };
}

/**
 * SiC/MOSFET 栅极驱动二阶串联 RLC 阻尼核算
 */
export function calcGateRlcDamping(
  rTotalOhm: number,
  lTotalNh: number,
  cissNf: number,
): GateRlcResult {
  if (rTotalOhm < 0 || lTotalNh <= 0 || cissNf <= 0) {
    throw new Error('lTotalNh 和 cissNf 必须 > 0，rTotalOhm 必须 >= 0');
  }
  const L = lTotalNh * 1e-9;
  const C = cissNf * 1e-9;
  const f0Hz = 1 / (2 * Math.PI * Math.sqrt(L * C));
  const zeta = (rTotalOhm / 2) * Math.sqrt(C / L);
  const qFactor = zeta > 0 ? 1 / (2 * zeta) : Number.POSITIVE_INFINITY;
  const overshootPercent =
    zeta >= 1
      ? 0
      : Math.exp((-Math.PI * zeta) / Math.sqrt(1 - zeta * zeta)) * 100;

  return {
    rTotalOhm,
    lTotalNh,
    cissNf,
    f0Mhz: Math.round((f0Hz / 1e6) * 100) / 100,
    zeta: Math.round(zeta * 1000) / 1000,
    qFactor: Number.isFinite(qFactor) ? Math.round(qFactor * 1000) / 1000 : qFactor,
    overshootPercent: Math.round(overshootPercent * 100) / 100,
  };
}

export { MIL_TO_MM };
