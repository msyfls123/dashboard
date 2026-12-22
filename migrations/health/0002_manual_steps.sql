-- Manual step count used as a fallback when Huawei Health data is unavailable.
ALTER TABLE health_daily_metrics ADD COLUMN manual_steps INTEGER;
