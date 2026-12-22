import { actions } from "astro:actions";
import * as d3 from "d3";
import { zhCN } from "date-fns/locale/zh-CN";
import { Footprints } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { ExerciseIcon } from "@/components/health/ExerciseIcon";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Calendar } from "@/components/ui/calendar";
import {
  HEALTH_EXERCISE_TYPES,
  type HealthExerciseType,
} from "@/consts/health";
import {
  calculateDailyTargetKcal,
  calculateExerciseEnergyKcal,
  calculateStepsEnergyKcal,
  formatKcal,
} from "@/lib/health/calories";
import type { HealthDayData, HealthOverview } from "@/lib/health/sync";

const CHART_HEIGHT = 320;
const CHART_MARGIN = { top: 20, right: 16, bottom: 32, left: 46 };
const FULL_DAY_MINUTES = 24 * 60;
const MIN_VIEW_MINUTES = 15;
const TOOLTIP_STEP_MINUTES = 5;
const TOOLTIP_WIDTH = 232;
const X_AXIS_TICK_STEPS = [5, 10, 15, 30, 60, 120, 180, 240, 360, 720];

const TARGET_COLOR = "#f59e0b";
const STEP_COLOR = "#0ea5e9";
const TOTAL_COLOR = "#10b981";


interface ExerciseGroupRecord {
  id: string;
  type: HealthExerciseType;
  label: string;
  amount: number;
  unit: string;
  kcal: number;
}

interface ExerciseGroup {
  minute: number;
  totalKcal: number;
  cumulativeAfter: number;
  pointKcal: number;
  records: ExerciseGroupRecord[];
}

interface ChartPoint {
  minute: number;
  kcal: number;
}

interface ChartData {
  date: string;
  endMinute: number;
  targetKcal: number | null;
  stepKcal: number;
  totalKcal: number;
  stepPoints: ChartPoint[];
  totalPoints: ChartPoint[];
  targetPoints: ChartPoint[];
  groups: ExerciseGroup[];
  hasData: boolean;
  steps: number;
  exerciseTotalKcal: number;
}

interface ChartTooltip {
  x: number;
  y: number;
  minute: number;
  targetKcal: number | null;
  stepKcal: number;
  totalKcal: number;
  group: ExerciseGroup | null;
}

function dateKeyFromDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function dateFromKey(key: string): Date {
  const [year, month, day] = key.split("-").map(Number);
  return new Date(year, (month ?? 1) - 1, day ?? 1);
}

function dayStartForGmt8Date(date: string): number {
  return new Date(`${date}T00:00:00+08:00`).getTime();
}

function formatMinute(minute: number): string {
  const total = Math.max(0, Math.floor(minute));
  if (total >= FULL_DAY_MINUTES) return "24:00";
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}`;
}

function clampViewDomain(start: number, end: number): [number, number] {
  const span = Math.max(
    MIN_VIEW_MINUTES,
    Math.min(FULL_DAY_MINUTES, end - start),
  );
  const clampedStart = Math.max(
    0,
    Math.min(FULL_DAY_MINUTES - span, start),
  );
  return [clampedStart, clampedStart + span];
}

function getXAxisTicks(
  start: number,
  end: number,
  width: number,
): number[] {
  const targetCount = width < 420 ? 4 : 6;
  const rawStep = (end - start) / targetCount;
  const step =
    X_AXIS_TICK_STEPS.find((candidate) => candidate >= rawStep) ?? 720;
  const ticks: number[] = [];
  const first = Math.ceil(start / step) * step;
  for (let value = first; value <= end + 0.001; value += step) {
    ticks.push(value);
  }
  return ticks;
}

function snapToFiveMinutes(
  minute: number,
  viewStart: number,
  viewEnd: number,
): number {
  const rounded = Math.round(minute / TOOLTIP_STEP_MINUTES) * TOOLTIP_STEP_MINUTES;
  const minGrid = Math.ceil(viewStart / TOOLTIP_STEP_MINUTES) * TOOLTIP_STEP_MINUTES;
  const maxGrid = Math.floor(viewEnd / TOOLTIP_STEP_MINUTES) * TOOLTIP_STEP_MINUTES;
  if (minGrid > maxGrid) return minute;
  return Math.min(maxGrid, Math.max(minGrid, rounded));
}


function buildChartData(
  day: HealthDayData,
  today: string,
  weightKg: number | null,
): ChartData {
  const date = day.date;
  const startMs = dayStartForGmt8Date(date);
  let endMinute = 1440;
  if (date === today) {
    const elapsedMinutes = (Date.now() - startMs) / 60000;
    endMinute = Math.min(1440, Math.max(1, elapsedMinutes));
  }

  const steps = day.effectiveSteps ?? 0;
  const stepKcal = weightKg
    ? calculateStepsEnergyKcal(steps, weightKg)
    : 0;
  const targetKcal = weightKg ? calculateDailyTargetKcal(weightKg) : null;

  const stepAt = (minute: number) =>
    endMinute > 0 ? stepKcal * (minute / endMinute) : 0;

  const groupedRecords = new Map<
    number,
    { minute: number; records: ExerciseGroupRecord[] }
  >();
  for (const record of day.exercises) {
    const minute =
      (new Date(record.recordedAt).getTime() - startMs) / 60000;
    if (minute < 0 || minute > endMinute + 0.01) continue;
    const clampedMinute = Math.min(endMinute, minute);
    const key = Math.round(clampedMinute * 100) / 100;
    const config = HEALTH_EXERCISE_TYPES[record.type];
    const entry = groupedRecords.get(key) ?? {
      minute: key,
      records: [],
    };
    entry.records.push({
      id: record.id,
      type: record.type,
      label: config?.label ?? record.type,
      amount: record.amount,
      unit: config?.unit ?? "",
      kcal: weightKg
        ? calculateExerciseEnergyKcal(record.type, record.amount, weightKg)
        : 0,
    });
    groupedRecords.set(key, entry);
  }

  const groups: ExerciseGroup[] = [];
  let cumulativeExerciseKcal = 0;
  for (const group of Array.from(groupedRecords.values()).sort(
    (a, b) => a.minute - b.minute,
  )) {
    const totalKcal = group.records.reduce((sum, item) => sum + item.kcal, 0);
    cumulativeExerciseKcal += totalKcal;
    groups.push({
      minute: group.minute,
      totalKcal,
      cumulativeAfter: cumulativeExerciseKcal,
      pointKcal: stepAt(group.minute) + cumulativeExerciseKcal,
      records: group.records,
    });
  }

  const totalPoints: ChartPoint[] = [{ minute: 0, kcal: 0 }];
  let cumulative = 0;
  for (const group of groups) {
    totalPoints.push({
      minute: group.minute,
      kcal: stepAt(group.minute) + cumulative,
    });
    cumulative += group.totalKcal;
    totalPoints.push({
      minute: group.minute,
      kcal: stepAt(group.minute) + cumulative,
    });
  }

  const totalKcal = stepKcal + cumulativeExerciseKcal;
  const lastPoint = totalPoints[totalPoints.length - 1];
  if (!lastPoint || lastPoint.minute < endMinute - 0.001) {
    totalPoints.push({ minute: endMinute, kcal: totalKcal });
  } else {
    totalPoints[totalPoints.length - 1] = {
      minute: endMinute,
      kcal: totalKcal,
    };
  }

  return {
    date,
    endMinute,
    targetKcal,
    stepKcal,
    totalKcal,
    stepPoints: [
      { minute: 0, kcal: 0 },
      { minute: endMinute, kcal: stepKcal },
    ],
    totalPoints,
    targetPoints:
      targetKcal != null
        ? [
            { minute: 0, kcal: targetKcal },
            { minute: FULL_DAY_MINUTES, kcal: targetKcal },
          ]
        : [],
    groups,
    hasData: steps > 0 || day.exercises.length > 0,
    steps,
    exerciseTotalKcal: cumulativeExerciseKcal,
  };
}

function formatExerciseAmount(record: ExerciseGroupRecord): string {
  if (record.unit === "秒") {
    const total = Math.max(0, Math.round(record.amount));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    const parts: string[] = [];
    if (hours > 0) parts.push(`${hours}时`);
    if (hours > 0 || minutes > 0) parts.push(`${minutes}分`);
    parts.push(`${seconds}秒`);
    return parts.join(" ");
  }
  return `${record.amount} ${record.unit}`;
}

export function CalorieChartPanel({
  overview,
  loading,
}: {
  overview: HealthOverview | null;
  loading: boolean;
}) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [containerElement, setContainerElement] =
    useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [calendarMonth, setCalendarMonth] = useState<Date | null>(null);
  const [tooltip, setTooltip] = useState<ChartTooltip | null>(null);
  const [dayDataByDate, setDayDataByDate] = useState<
    Record<string, HealthDayData>
  >({});
  const [dayError, setDayError] = useState<string | null>(null);
  const [viewDomain, setViewDomain] = useState<[number, number]>([
    0,
    FULL_DAY_MINUTES,
  ]);

  const recentDays = overview?.recentDays ?? [];
  const availableDates = useMemo(
    () =>
      new Set(
        recentDays.filter((day) => day.hasData).map((day) => day.date),
      ),
    [recentDays],
  );

  const defaultDate = useMemo(() => {
    if (!overview) return null;
    if (availableDates.has(overview.today)) return overview.today;
    const latestWithData = [...recentDays]
      .reverse()
      .find((day) => availableDates.has(day.date));
    return latestWithData?.date ?? overview.today;
  }, [availableDates, overview, recentDays]);

  const effectiveDate =
    selectedDate && recentDays.some((day) => day.date === selectedDate)
      ? selectedDate
      : defaultDate;

  const todayDayData = useMemo<HealthDayData | null>(() => {
    if (!overview) return null;
    return {
      date: overview.today,
      effectiveSteps: overview.metrics?.effectiveSteps ?? null,
      stepsSource: overview.metrics?.stepsSource ?? null,
      exercises: overview.exercises,
      hasData:
        (overview.metrics?.effectiveSteps ?? 0) > 0 ||
        overview.exercises.length > 0,
    };
  }, [overview]);

  const selectedDayData = useMemo<HealthDayData | null>(() => {
    if (!overview || !effectiveDate) return null;
    if (effectiveDate === overview.today) return todayDayData;
    return dayDataByDate[effectiveDate] ?? null;
  }, [dayDataByDate, effectiveDate, overview, todayDayData]);

  useEffect(() => {
    if (!overview || !effectiveDate || effectiveDate === overview.today) {
      setDayError(null);
      return;
    }
    if (dayDataByDate[effectiveDate]) {
      setDayError(null);
      return;
    }

    let cancelled = false;
    setDayError(null);
    actions.health
      .getDay({ date: effectiveDate })
      .then((result) => {
        if (cancelled) return;
        if (result.error) {
          setDayError(result.error.message);
          return;
        }
        setDayDataByDate((previous) => ({
          ...previous,
          [effectiveDate]: result.data,
        }));
      })
      .catch((error) => {
        if (!cancelled) {
          setDayError(
            error instanceof Error ? error.message : "加载日期数据失败",
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dayDataByDate, effectiveDate, overview]);

  const chartData = useMemo(() => {
    if (!overview || !effectiveDate || !selectedDayData) return null;
    return buildChartData(
      selectedDayData,
      overview.today,
      overview.profile?.weightKg ?? null,
    );
  }, [effectiveDate, overview, selectedDayData]);

  const displayMonth =
    calendarMonth ??
    (effectiveDate ? dateFromKey(effectiveDate) : new Date());

  useEffect(() => {
    if (!containerElement) return;
    const updateWidth = () => setWidth(containerElement.clientWidth);
    updateWidth();
    const observer = new ResizeObserver(updateWidth);
    observer.observe(containerElement);
    return () => observer.disconnect();
  }, [containerElement]);

  useEffect(() => {
    setViewDomain([0, FULL_DAY_MINUTES]);
  }, [effectiveDate]);

  useEffect(() => {
    setTooltip(null);
  }, [effectiveDate, overview, viewDomain]);

  useEffect(() => {
    const svgElement = svgRef.current;
    if (!svgElement || width <= 0 || !chartData || !chartData.hasData) return;

    const svg = d3.select(svgElement);
    svg.selectAll("*").remove();
    svg
      .on("pointermove", null)
      .on("pointerdown", null)
      .on("pointerup", null)
      .on("pointerleave", null);

    const data = chartData;
    const [viewStart, viewEnd] = viewDomain;
    const innerWidth = Math.max(1, width - CHART_MARGIN.left - CHART_MARGIN.right);
    const innerHeight =
      CHART_HEIGHT - CHART_MARGIN.top - CHART_MARGIN.bottom;

    const xScale = d3
      .scaleLinear()
      .domain([viewStart, viewEnd])
      .range([0, innerWidth]);
    const maxValue = Math.max(
      data.targetKcal ?? 0,
      data.stepKcal,
      data.totalKcal,
      ...data.totalPoints.map((point) => point.kcal),
      1,
    );
    const yScale = d3
      .scaleLinear()
      .domain([0, maxValue * 1.15])
      .nice()
      .range([innerHeight, 0]);

    const root = svg
      .append("g")
      .attr("transform", `translate(${CHART_MARGIN.left},${CHART_MARGIN.top})`);

    const clipId = "calorie-chart-plot-clip";
    svg
      .append("defs")
      .append("clipPath")
      .attr("id", clipId)
      .append("rect")
      .attr("width", innerWidth)
      .attr("height", innerHeight);

    const yTicks = yScale.ticks(4);
    root
      .append("g")
      .selectAll("line")
      .data(yTicks)
      .join("line")
      .attr("x1", 0)
      .attr("x2", innerWidth)
      .attr("y1", (value) => yScale(value))
      .attr("y2", (value) => yScale(value))
      .attr("stroke", "var(--border)")
      .attr("stroke-width", 1);

    const xTicks = getXAxisTicks(viewStart, viewEnd, innerWidth);

    const xAxis = root
      .append("g")
      .attr("transform", `translate(0,${innerHeight})`)
      .call(
        d3
          .axisBottom(xScale)
          .tickValues(xTicks)
          .tickFormat((value) => formatMinute(Number(value)))
          .tickSize(4)
          .tickPadding(6),
      );
    xAxis.selectAll(".domain").attr("stroke", "var(--border)");
    xAxis.selectAll("line").attr("stroke", "var(--border)");
    xAxis
      .selectAll("text")
      .attr("fill", "var(--muted-foreground)")
      .attr("font-size", 11);

    const yAxis = root
      .append("g")
      .call(
        d3
          .axisLeft(yScale)
          .tickValues(yTicks)
          .tickFormat((value) => `${Number(value)}`)
          .tickSize(0)
          .tickPadding(8),
      );
    yAxis.selectAll(".domain").remove();
    yAxis.selectAll("line").remove();
    yAxis
      .selectAll("text")
      .attr("fill", "var(--muted-foreground)")
      .attr("font-size", 11);

    root
      .append("text")
      .attr("x", 0)
      .attr("y", -7)
      .attr("fill", "var(--muted-foreground)")
      .attr("font-size", 10)
      .text("kcal");

    const plot = root
      .append("g")
      .attr("clip-path", `url(#${clipId})`);

    const lineGenerator = d3
      .line<ChartPoint>()
      .x((point) => xScale(point.minute))
      .y((point) => yScale(point.kcal))
      .curve(d3.curveLinear);

    if (data.targetPoints.length > 0) {
      plot
        .append("path")
        .datum(data.targetPoints)
        .attr("fill", "none")
        .attr("stroke", TARGET_COLOR)
        .attr("stroke-width", 2)
        .attr("stroke-dasharray", "6 5")
        .attr("d", lineGenerator);
    }

    plot
      .append("path")
      .datum(data.stepPoints)
      .attr("fill", "none")
      .attr("stroke", STEP_COLOR)
      .attr("stroke-width", 2)
      .attr("stroke-dasharray", "6 5")
      .attr("d", lineGenerator);

    plot
      .append("path")
      .datum(data.totalPoints)
      .attr("fill", "none")
      .attr("stroke", TOTAL_COLOR)
      .attr("stroke-width", 2.5)
      .attr("stroke-linejoin", "round")
      .attr("stroke-linecap", "round")
      .attr("d", lineGenerator);

    for (const group of data.groups) {
      plot
        .append("circle")
        .attr("cx", xScale(group.minute))
        .attr("cy", yScale(group.pointKcal))
        .attr("r", 4)
        .attr("fill", TOTAL_COLOR)
        .attr("stroke", "var(--background)")
        .attr("stroke-width", 2);
    }

    const crosshair = plot
      .append("g")
      .style("display", "none")
      .style("pointer-events", "none");
    const crosshairLine = crosshair
      .append("line")
      .attr("y1", 0)
      .attr("y2", innerHeight)
      .attr("stroke", "var(--muted-foreground)")
      .attr("stroke-width", 1)
      .attr("stroke-dasharray", "3 3")
      .attr("opacity", 0.65);
    const targetDot = crosshair
      .append("circle")
      .attr("r", 4)
      .attr("fill", TARGET_COLOR)
      .attr("stroke", "var(--background)")
      .attr("stroke-width", 2);
    const stepDot = crosshair
      .append("circle")
      .attr("r", 4)
      .attr("fill", STEP_COLOR)
      .attr("stroke", "var(--background)")
      .attr("stroke-width", 2);
    const totalDot = crosshair
      .append("circle")
      .attr("r", 5)
      .attr("fill", TOTAL_COLOR)
      .attr("stroke", "var(--background)")
      .attr("stroke-width", 2);

    const hideTooltip = () => {
      crosshair.style("display", "none");
      setTooltip(null);
    };

    const showAt = (rawMinute: number) => {
      const minute = Math.max(viewStart, Math.min(viewEnd, rawMinute));
      const pointerPixel = xScale(minute);
      let activeGroup: ExerciseGroup | null = null;
      let bestDistance = 14;
      for (const group of data.groups) {
        if (group.minute < viewStart || group.minute > viewEnd) continue;
        const distance = Math.abs(xScale(group.minute) - pointerPixel);
        if (distance <= bestDistance) {
          bestDistance = distance;
          activeGroup = group;
        }
      }

      const snapMinute = activeGroup
        ? activeGroup.minute
        : snapToFiveMinutes(minute, viewStart, viewEnd);
      const valueMinute = Math.min(snapMinute, data.endMinute);
      const stepValue =
        data.endMinute > 0
          ? data.stepKcal * (valueMinute / data.endMinute)
          : 0;
      const cumulativeExercise = activeGroup
        ? activeGroup.cumulativeAfter
        : data.groups.reduce(
            (sum, group) =>
              group.minute <= valueMinute + 0.0001
                ? sum + group.totalKcal
                : sum,
            0,
          );
      const totalValue = stepValue + cumulativeExercise;

      crosshair
        .style("display", null)
        .attr("transform", `translate(${xScale(snapMinute)},0)`);
      crosshairLine.attr("y1", 0).attr("y2", innerHeight);
      targetDot
        .style("display", data.targetKcal == null ? "none" : "inline")
        .attr("cy", data.targetKcal == null ? 0 : yScale(data.targetKcal));
      const beyondData = snapMinute > data.endMinute + 0.001;
      stepDot
        .style("display", beyondData ? "none" : "inline")
        .attr("cy", yScale(stepValue));
      totalDot
        .style("display", beyondData ? "none" : "inline")
        .attr("cy", yScale(totalValue));

      setTooltip({
        x: CHART_MARGIN.left + xScale(snapMinute),
        y: CHART_MARGIN.top + yScale(totalValue),
        minute: snapMinute,
        targetKcal: data.targetKcal,
        stepKcal: stepValue,
        totalKcal: totalValue,
        group: activeGroup,
      });
    };

    const pointerToMinute = (event: PointerEvent) => {
      const [pointerX] = d3.pointer(event, svgElement);
      return xScale.invert(
        Math.max(0, Math.min(innerWidth, pointerX - CHART_MARGIN.left)),
      );
    };

    svg
      .on("pointermove", (event: PointerEvent) => {
        showAt(pointerToMinute(event));
      })
      .on("pointerdown", (event: PointerEvent) => {
        if (svgElement.setPointerCapture) {
          try {
            svgElement.setPointerCapture(event.pointerId);
          } catch {
            // pointer capture is best-effort
          }
        }
        showAt(pointerToMinute(event));
      })
      .on("pointerup", (event: PointerEvent) => {
        if (svgElement.releasePointerCapture) {
          try {
            svgElement.releasePointerCapture(event.pointerId);
          } catch {
            // pointer capture is best-effort
          }
        }
      })
      .on("pointerleave", (event: PointerEvent) => {
        if (event.pointerType !== "touch") hideTooltip();
      });

    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const [pointerX] = d3.pointer(event, svgElement);
      const plotX = Math.max(
        0,
        Math.min(innerWidth, pointerX - CHART_MARGIN.left),
      );
      const anchorMinute = xScale.invert(plotX);
      const isPan =
        !event.ctrlKey &&
        (event.shiftKey ||
          Math.abs(event.deltaX) > Math.abs(event.deltaY));

      setViewDomain(([start, end]) => {
        const span = end - start;
        if (isPan) {
          const delta = event.shiftKey ? event.deltaY : event.deltaX;
          const shift = (delta / Math.max(1, innerWidth)) * span;
          return clampViewDomain(start + shift, end + shift);
        }
        const intensity = event.ctrlKey ? 0.01 : 0.0015;
        const factor = Math.exp(event.deltaY * intensity);
        const newSpan = Math.max(
          MIN_VIEW_MINUTES,
          Math.min(FULL_DAY_MINUTES, span * factor),
        );
        const ratio = span > 0 ? (anchorMinute - start) / span : 0.5;
        const newStart = anchorMinute - ratio * newSpan;
        return clampViewDomain(newStart, newStart + newSpan);
      });
    };
    svgElement.addEventListener("wheel", handleWheel, { passive: false });

    const handleOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !svgElement.contains(target)) hideTooltip();
    };
    window.addEventListener("pointerdown", handleOutside);

    return () => {
      window.removeEventListener("pointerdown", handleOutside);
      svgElement.removeEventListener("wheel", handleWheel);
      svg
        .on("pointermove", null)
        .on("pointerdown", null)
        .on("pointerup", null)
        .on("pointerleave", null);
    };
  }, [chartData, width, viewDomain]);

  const weightKg = overview?.profile?.weightKg ?? null;
  const recentDateKeys = recentDays.map((day) => day.date);

  const calendarDisabled = useMemo(() => {
    if (!overview || recentDateKeys.length === 0) return true;
    return [
      { before: dateFromKey(recentDateKeys[0]) },
      { after: dateFromKey(overview.today) },
      (date: Date) => !availableDates.has(dateKeyFromDate(date)),
    ];
  }, [availableDates, overview, recentDateKeys]);

  const exerciseRows = useMemo(
    () =>
      chartData
        ? chartData.groups.flatMap((group) => group.records)
        : [],
    [chartData],
  );

  const tooltipWidth = Math.min(TOOLTIP_WIDTH, Math.max(0, width - 16));
  const tooltipLeft = tooltip
    ? Math.max(
        8,
        Math.min(
          width - tooltipWidth - 8,
          tooltip.x - tooltipWidth / 2,
        ),
      )
    : 0;
  const isZoomed =
    viewDomain[0] > 0.5 || viewDomain[1] < FULL_DAY_MINUTES - 0.5;

  return (
    <div className="rounded-xl border bg-background p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">热量折线图</h2>
          <p className="mt-1 text-xs text-muted-foreground">
            期望耗能线、步行耗能线与当日总耗能线；支持查看最近 7 天。
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground/80">
            滚轮 / 双指缩放；横向滚动或 Shift+滚轮平移；拖动查看 5 分钟步进参考线，自动吸附运动记录点。
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block w-5 border-t-2 border-dashed"
              style={{ borderColor: TARGET_COLOR }}
            />
            期望耗能
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block w-5 border-t-2 border-dashed"
              style={{ borderColor: STEP_COLOR }}
            />
            步行耗能
          </span>
          <span className="flex items-center gap-1.5">
            <span
              className="inline-block h-0.5 w-5 rounded-full"
              style={{ backgroundColor: TOTAL_COLOR }}
            />
            总耗能
          </span>
          {isZoomed ? (
            <button
              type="button"
              onClick={() => setViewDomain([0, FULL_DAY_MINUTES])}
              className="flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] text-foreground transition-colors hover:bg-muted"
            >
              {formatMinute(viewDomain[0])}–{formatMinute(viewDomain[1])}
              <span className="text-muted-foreground">重置</span>
            </button>
          ) : null}
        </div>
      </div>

      {loading ? (
        <p className="mt-5 text-sm text-muted-foreground">加载中...</p>
      ) : !overview ? (
        <p className="mt-5 text-sm text-muted-foreground">暂无健康数据</p>
      ) : !weightKg ? (
        <p className="mt-5 rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          请先在上方基础信息中填写体重，用于计算期望耗能、步行耗能与运动耗能。
        </p>
      ) : (
        <>
          <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,1fr)_auto]">
          <div ref={setContainerElement} className="relative min-w-0">
            {dayError ? (
              <div className="flex h-80 items-center justify-center rounded-lg border border-destructive/30 bg-destructive/5 text-sm text-destructive">
                {dayError}
              </div>
            ) : !selectedDayData ? (
              <div className="flex h-80 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                加载日期数据中...
              </div>
            ) : chartData?.hasData ? (
              <>
                <svg
                  ref={svgRef}
                  className="block h-80 w-full touch-pan-y select-none"
                  height={CHART_HEIGHT}
                  role="img"
                  aria-label="当日累计热量折线图"
                />
                {tooltip ? (
                  <div
                    className="pointer-events-none absolute z-20 rounded-lg border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-md backdrop-blur"
                    style={{
                      left: tooltipLeft,
                      top: 8,
                      width: tooltipWidth,
                    }}
                  >
                    <div className="mb-1 font-semibold">
                      {formatMinute(tooltip.minute)}
                    </div>
                    <div className="space-y-0.5">
                      <div className="flex items-center justify-between gap-4">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <span
                            className="inline-block size-2 rounded-full"
                            style={{ backgroundColor: TARGET_COLOR }}
                          />
                          期望热量
                        </span>
                        <span className="tabular-nums">
                          {tooltip.targetKcal != null
                            ? formatKcal(tooltip.targetKcal)
                            : "—"}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <span
                            className="inline-block size-2 rounded-full"
                            style={{ backgroundColor: STEP_COLOR }}
                          />
                          步行热量
                        </span>
                        <span className="tabular-nums">
                          {formatKcal(tooltip.stepKcal)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-4">
                        <span className="flex items-center gap-1.5 text-muted-foreground">
                          <span
                            className="inline-block size-2 rounded-full"
                            style={{ backgroundColor: TOTAL_COLOR }}
                          />
                          当前热量
                        </span>
                        <span className="tabular-nums font-semibold">
                          {formatKcal(tooltip.totalKcal)}
                        </span>
                      </div>
                    </div>
                    {tooltip.group ? (
                      <div className="mt-2 space-y-1 border-t pt-2">
                        {tooltip.group.records.map((record) => (
                          <div
                            key={record.id}
                            className="flex items-center justify-between gap-4"
                          >
                            <span className="text-muted-foreground">
                              {record.label} {formatExerciseAmount(record)}
                            </span>
                            <span className="tabular-nums">
                              {formatKcal(record.kcal)}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : (
              <div className="flex h-80 items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground">
                {effectiveDate} 既无步数也无运动记录
              </div>
            )}
          </div>

          <div className="rounded-lg border bg-muted/20 p-1">
            <Calendar
              mode="single"
              locale={zhCN}
              month={displayMonth}
              onMonthChange={setCalendarMonth}
              selected={
                effectiveDate ? dateFromKey(effectiveDate) : undefined
              }
              onSelect={(date) => {
                if (!date) return;
                setSelectedDate(dateKeyFromDate(date));
                setCalendarMonth(date);
              }}
              disabled={calendarDisabled}
              startMonth={
                recentDateKeys[0]
                  ? dateFromKey(recentDateKeys[0])
                  : undefined
              }
              endMonth={overview.today ? dateFromKey(overview.today) : undefined}
              className="text-sm"
            />
          </div>
          </div>

          {chartData?.hasData ? (
            <Accordion className="mt-4 rounded-lg border px-4">
              <AccordionItem value="calorie-breakdown" className="border-b-0">
                <AccordionTrigger className="py-3 hover:no-underline">
                  <div className="flex w-full flex-wrap items-center gap-x-6 gap-y-1 pr-4">
                    <span className="flex items-baseline gap-2">
                      <span className="text-xs font-normal text-muted-foreground">
                        期望热量
                      </span>
                      <span className="font-semibold tabular-nums">
                        {chartData.targetKcal != null
                          ? formatKcal(chartData.targetKcal)
                          : "—"}
                      </span>
                    </span>
                    <span className="flex items-baseline gap-2">
                      <span className="text-xs font-normal text-muted-foreground">
                        已完成热量
                      </span>
                      <span
                        className="font-semibold tabular-nums"
                        style={{ color: TOTAL_COLOR }}
                      >
                        {formatKcal(chartData.totalKcal)}
                      </span>
                    </span>
                  </div>
                </AccordionTrigger>
                <AccordionContent>
                  <ul className="divide-y rounded-md border">
                    <li className="flex items-center justify-between gap-3 px-3 py-2.5">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <Footprints
                          className="size-5 shrink-0"
                          style={{ color: STEP_COLOR }}
                        />
                        <div className="min-w-0">
                          <div className="text-sm font-medium">步行</div>
                          <div className="text-xs text-muted-foreground">
                            {chartData.steps.toLocaleString("zh-CN")} 步
                          </div>
                        </div>
                      </div>
                      <span className="shrink-0 text-sm tabular-nums">
                        {formatKcal(chartData.stepKcal)}
                      </span>
                    </li>
                    {exerciseRows.map((record) => (
                      <li
                        key={record.id}
                        className="flex items-center justify-between gap-3 px-3 py-2.5"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ExerciseIcon
                            type={record.type}
                            className="size-6 shrink-0"
                          />
                          <div className="min-w-0">
                            <div className="text-sm font-medium">
                              {record.label}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {formatExerciseAmount(record)}
                            </div>
                          </div>
                        </div>
                        <span className="shrink-0 text-sm tabular-nums">
                          {formatKcal(record.kcal)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </AccordionContent>
              </AccordionItem>
            </Accordion>
          ) : null}
        </>
      )}
    </div>
  );
}
