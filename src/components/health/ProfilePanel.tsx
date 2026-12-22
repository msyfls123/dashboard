import { actions } from "astro:actions";
import { useCallback, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  calculateAge,
  HEALTH_GENDER_LABELS,
  HEALTH_GENDERS,
  HEALTH_PROFILE_LIMITS,
  type HealthGender,
} from "@/consts/health";
import {
  formatKcal,
  getDailyTargetCalculation,
} from "@/lib/health/calories";
import type { HealthProfile } from "@/lib/health/sync";

interface ProfilePanelProps {
  profile: HealthProfile | null;
  loading: boolean;
  onSaved: () => Promise<void>;
  onNotice: (message: string | null) => void;
  onError: (message: string | null) => void;
}

function formatValue(value: number | null | undefined): string {
  if (value == null) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function ProfileValue({
  label,
  value,
  unit,
  hint,
}: {
  label: string;
  value: string;
  unit?: string;
  hint?: string;
}) {
  return (
    <div>
      <div className="text-xs font-semibold text-muted-foreground">{label}</div>
      <div className="mt-1 text-2xl font-semibold leading-none tabular-nums">
        {value}
        {unit && value !== "—" ? (
          <span className="ml-1 text-sm font-normal text-muted-foreground">
            {unit}
          </span>
        ) : null}
      </div>
      {hint ? (
        <div className="mt-1 text-xs text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  );
}

export function ProfilePanel({
  profile,
  loading,
  onSaved,
  onNotice,
  onError,
}: ProfilePanelProps) {
  const [editing, setEditing] = useState(false);
  const [heightCm, setHeightCm] = useState("");
  const [weightKg, setWeightKg] = useState("");
  const [birthYear, setBirthYear] = useState("");
  const [gender, setGender] = useState<HealthGender | "">("");
  const [saving, setSaving] = useState(false);

  const startEditing = useCallback(() => {
    setHeightCm(profile ? String(profile.heightCm) : "");
    setWeightKg(profile ? String(profile.weightKg) : "");
    setBirthYear(
      profile?.birthYear != null ? String(profile.birthYear) : "",
    );
    setGender(profile?.gender ?? "");
    setEditing(true);
  }, [profile]);

  const handleSave = useCallback(async () => {
    const parsedHeight = Number(heightCm);
    const parsedWeight = Number(weightKg);
    const parsedBirthYear = Number(birthYear);

    if (
      !Number.isFinite(parsedHeight) ||
      !Number.isFinite(parsedWeight) ||
      !Number.isFinite(parsedBirthYear)
    ) {
      onError("请输入有效的身高、体重和出生年份");
      return;
    }
    if (
      parsedHeight < HEALTH_PROFILE_LIMITS.heightCm.min ||
      parsedHeight > HEALTH_PROFILE_LIMITS.heightCm.max
    ) {
      onError(
        `身高需在 ${HEALTH_PROFILE_LIMITS.heightCm.min}–${HEALTH_PROFILE_LIMITS.heightCm.max} cm 之间`,
      );
      return;
    }
    if (
      parsedWeight < HEALTH_PROFILE_LIMITS.weightKg.min ||
      parsedWeight > HEALTH_PROFILE_LIMITS.weightKg.max
    ) {
      onError(
        `体重需在 ${HEALTH_PROFILE_LIMITS.weightKg.min}–${HEALTH_PROFILE_LIMITS.weightKg.max} kg 之间`,
      );
      return;
    }
    if (
      !Number.isInteger(parsedBirthYear) ||
      parsedBirthYear < HEALTH_PROFILE_LIMITS.birthYear.min ||
      parsedBirthYear > HEALTH_PROFILE_LIMITS.birthYear.max
    ) {
      onError(
        `出生年份需为 ${HEALTH_PROFILE_LIMITS.birthYear.min}–${HEALTH_PROFILE_LIMITS.birthYear.max} 的整数`,
      );
      return;
    }
    if (gender !== "male" && gender !== "female") {
      onError("请选择性别");
      return;
    }

    setSaving(true);
    onError(null);
    onNotice(null);
    try {
      const result = await actions.health.saveProfile({
        heightCm: parsedHeight,
        weightKg: parsedWeight,
        birthYear: parsedBirthYear,
        gender,
      });
      if (result.error) {
        onError(result.error.message);
        return;
      }
      setEditing(false);
      onNotice("基础信息已保存");
      await onSaved();
    } catch (saveError) {
      onError(
        saveError instanceof Error ? saveError.message : "保存基础信息失败，请重试",
      );
    } finally {
      setSaving(false);
    }
  }, [birthYear, gender, heightCm, weightKg, onError, onNotice, onSaved]);

  const genderLabel = profile?.gender
    ? HEALTH_GENDER_LABELS[profile.gender]
    : null;
  const dailyTarget = profile
    ? getDailyTargetCalculation(profile.weightKg)
    : null;

  return (
    <div className="rounded-xl border bg-background p-5 shadow-sm">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 className="text-lg font-semibold">基础信息</h2>
          {!editing && !profile ? (
            <p className="mt-1 text-xs text-muted-foreground">
              填写后用于后续 BMI 与耗能估算
            </p>
          ) : null}
        </div>
        {!editing ? (
          <Button
            variant="outline"
            size="sm"
            onClick={startEditing}
            disabled={loading}
          >
            Edit
          </Button>
        ) : null}
      </div>

      {editing ? (
        <>
          <div className="mt-4 grid gap-4 sm:grid-cols-4">
            <label className="space-y-1.5">
              <span className="block text-xs font-semibold text-muted-foreground">
                身高 (cm)
              </span>
              <Input
                type="number"
                inputMode="decimal"
                min={HEALTH_PROFILE_LIMITS.heightCm.min}
                max={HEALTH_PROFILE_LIMITS.heightCm.max}
                step="0.1"
                value={heightCm}
                onChange={(event) => setHeightCm(event.target.value)}
                disabled={saving}
                placeholder="170"
              />
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-semibold text-muted-foreground">
                体重 (kg)
              </span>
              <Input
                type="number"
                inputMode="decimal"
                min={HEALTH_PROFILE_LIMITS.weightKg.min}
                max={HEALTH_PROFILE_LIMITS.weightKg.max}
                step="0.1"
                value={weightKg}
                onChange={(event) => setWeightKg(event.target.value)}
                disabled={saving}
                placeholder="65"
              />
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-semibold text-muted-foreground">
                出生年份
              </span>
              <Input
                type="number"
                inputMode="numeric"
                min={HEALTH_PROFILE_LIMITS.birthYear.min}
                max={HEALTH_PROFILE_LIMITS.birthYear.max}
                step="1"
                value={birthYear}
                onChange={(event) => setBirthYear(event.target.value)}
                disabled={saving}
                placeholder="1995"
              />
            </label>
            <label className="space-y-1.5">
              <span className="block text-xs font-semibold text-muted-foreground">
                性别
              </span>
              <select
                className="flex h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-2.5 py-1 text-sm shadow-xs outline-none transition-[color,box-shadow] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30"
                value={gender}
                onChange={(event) =>
                  setGender(event.target.value as HealthGender | "")
                }
                disabled={saving}
              >
                <option value="">请选择</option>
                {HEALTH_GENDERS.map((value) => (
                  <option key={value} value={value}>
                    {HEALTH_GENDER_LABELS[value]}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="mt-4 flex flex-wrap items-center gap-2">
            <Button onClick={handleSave} disabled={saving}>
              {saving ? "保存中..." : "保存"}
            </Button>
            <Button
              variant="outline"
              onClick={() => setEditing(false)}
              disabled={saving}
            >
              取消
            </Button>
          </div>
        </>
      ) : (
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-4">
          <ProfileValue
            label="身高"
            value={profile ? formatValue(profile.heightCm) : "—"}
            unit="cm"
          />
          <ProfileValue
            label="体重"
            value={profile ? formatValue(profile.weightKg) : "—"}
            unit="kg"
          />
          <ProfileValue
            label="年龄"
            value={
              profile?.birthYear != null
                ? String(calculateAge(profile.birthYear))
                : "—"
            }
            unit="岁"
            hint={
              profile?.birthYear != null
                ? `${profile.birthYear} 年出生`
                : undefined
            }
          />
          <ProfileValue label="性别" value={genderLabel ?? "—"} />
          {dailyTarget ? (
            <div className="col-span-2 rounded-lg border bg-muted/20 p-3 sm:col-span-4">
              <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-muted-foreground">
                    期望热量
                  </div>
                  <div className="mt-1 text-xs text-muted-foreground">
                    计算过程：{dailyTarget.formula}
                  </div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    代入：{dailyTarget.calculation}
                  </div>
                </div>
                <div className="shrink-0 text-2xl font-semibold leading-none tabular-nums">
                  {formatKcal(dailyTarget.resultKcal)}
                </div>
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
