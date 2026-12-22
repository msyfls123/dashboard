import {
  HEALTH_ENERGY_CONSTANTS,
  HEALTH_EXERCISE_TYPES,
  type HealthExerciseType,
} from "@/consts/health";

export function calculateBmi(
  heightCm: number,
  weightKg: number,
): number | null {
  if (heightCm <= 0 || weightKg <= 0) return null;
  const heightM = heightCm / 100;
  return weightKg / (heightM * heightM);
}

export function calculateDailyTargetKcal(weightKg: number): number {
  const { targetMet, targetWeeklyMinutes } = HEALTH_ENERGY_CONSTANTS;
  return (
    (targetMet * weightKg * (targetWeeklyMinutes / 60)) / 7
  );
}

export function calculateStepsEnergyKcal(
  steps: number,
  weightKg: number,
): number {
  if (steps <= 0 || weightKg <= 0) return 0;
  const { stepMet, stepCadencePerMinute } = HEALTH_ENERGY_CONSTANTS;
  const durationHours = steps / stepCadencePerMinute / 60;
  return stepMet * weightKg * durationHours;
}

export function calculateExerciseEnergyKcal(
  type: HealthExerciseType,
  amount: number,
  weightKg: number,
): number {
  if (amount <= 0 || weightKg <= 0) return 0;
  const config = HEALTH_EXERCISE_TYPES[type];
  if (!config) return 0;

  if (config.metricType === "duration") {
    return config.met * weightKg * (amount / 3600);
  }

  const repsPerMinute = config.repsPerMinute ?? 20;
  const durationHours = amount / repsPerMinute / 60;
  const baseKcal = config.met * weightKg * durationHours;
  const extraKcal = (config.extraKcalPerRep ?? 0) * amount;
  return baseKcal + extraKcal;
}

function formatNumber(value: number): string {
  return String(Math.round(value * 100) / 100);
}

export interface EnergyCalculation {
  formula: string;
  calculation: string;
  resultKcal: number;
  met: number;
}

export function getDailyTargetCalculation(
  weightKg: number,
): EnergyCalculation {
  const { targetMet, targetWeeklyMinutes } = HEALTH_ENERGY_CONSTANTS;
  const resultKcal = calculateDailyTargetKcal(weightKg);
  return {
    met: targetMet,
    formula: `${targetMet} MET × 体重(kg) × (${targetWeeklyMinutes} 分钟 / 60) / 7 ≈ 2.86 × 体重(kg)`,
    calculation: `${targetMet} × ${formatNumber(weightKg)} kg × (${targetWeeklyMinutes} / 60) / 7 = ${formatKcal(resultKcal)}`,
    resultKcal,
  };
}

export function getExerciseEnergyCalculation(
  type: HealthExerciseType,
  amount: number,
  weightKg: number,
): EnergyCalculation {
  const config = HEALTH_EXERCISE_TYPES[type];
  const resultKcal = calculateExerciseEnergyKcal(type, amount, weightKg);
  const met = config?.met ?? 0;
  const weightText = formatNumber(weightKg);

  if (config?.metricType === "duration") {
    return {
      met,
      formula: "MET × 体重(kg) × 时长(小时)",
      calculation: `${met} × ${weightText} kg × (${formatNumber(amount)} 秒 / 3600) = ${formatKcal(resultKcal)}`,
      resultKcal,
    };
  }

  const repsPerMinute = config?.repsPerMinute ?? 20;
  const extraKcalPerRep = config?.extraKcalPerRep ?? 0;
  const baseKcal =
    met * weightKg * (amount / repsPerMinute / 60);
  if (extraKcalPerRep > 0) {
    const extraKcal = extraKcalPerRep * amount;
    return {
      met,
      formula: "MET × 体重(kg) × (次数 / 每分钟次数) / 60 + 次数 × 每次附加耗能",
      calculation: `${met} × ${weightText} kg × (${formatNumber(amount)} / ${repsPerMinute}) / 60 + ${formatNumber(amount)} × ${extraKcalPerRep} = ${formatNumber(baseKcal)} + ${formatNumber(extraKcal)} = ${formatKcal(resultKcal)}`,
      resultKcal,
    };
  }

  return {
    met,
    formula: "MET × 体重(kg) × (次数 / 每分钟次数) / 60",
    calculation: `${met} × ${weightText} kg × (${formatNumber(amount)} / ${repsPerMinute}) / 60 = ${formatKcal(resultKcal)}`,
    resultKcal,
  };
}

export function formatKcal(value: number): string {
  return `${Math.round(value)} kcal`;
}
