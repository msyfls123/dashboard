import { actions } from "astro:actions"
import { CHARGING_URL_PATTERN, DEFAULT_PREFIX, MAX_KEY_LENGTH, sortDates, type ChargingSpotRecord } from "consts/parking"
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import type { NavLinkGroup } from "@/components/AppSidebar"
import { DashboardShell } from "@/components/DashboardShell"
import { GridBackground } from "@/components/bucket/GridBackground"
import { InputOTP, InputOTPGroup, InputOTPSlot } from "./ui/input-otp"
import { Button } from "./ui/button"
import { REGEXP_ONLY_DIGITS } from "input-otp"

interface ChargingSpotProps {
  links: NavLinkGroup[]
  user?: { email: string } | null
  returnTo?: string
  versionId?: string
}

export const ChargingSpot = ({ links, user, returnTo, versionId }: ChargingSpotProps) => {
  const [lastChargingSpots, setLastChargingSpots] = useState<
    Array<{ date: string; key: string }>
  >([]);
  const [today] = useState(() => {
    const date = new Date()
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`
  })
  const inputRef = useRef<HTMLInputElement>(null);
  const [otpKey, setOtpKey] = useState(DEFAULT_PREFIX)
  const [allowInput, setAllowInput] = useState(false)
  const todayHasKey = useMemo(() => lastChargingSpots[0]?.date === today, [today, lastChargingSpots])

  const focusToLast = useEffectEvent(() => {
    const el = inputRef.current;
    if (!el) return;
    const pos = Math.min(otpKey.length, MAX_KEY_LENGTH);
    el.focus();
    el.setSelectionRange(pos, pos);
  })

  const setSpots = useCallback((record: ChargingSpotRecord) => {
    const dates = sortDates(Object.keys(record))
    dates.reverse()
    setLastChargingSpots(dates.map((date) => ({
      date,
      key: record[date]
    })))
    const todayRecord = record[today]
    setAllowInput(!Boolean(todayRecord))
    if (todayRecord) {
      setOtpKey(todayRecord)
    }
  }, [today])

  useEffect(() => {
    if (!today) return
    actions.parking.getLastChargingSpots().then((res) => {
      if (res.data) {
        setSpots(res.data)
      }
    })
  }, [today])

  useEffect(() => {
    focusToLast()
  }, [])

  const setCurrentChargingSpots = useCallback(() => {
    if (otpKey.length < MAX_KEY_LENGTH) {
      return
    }
    actions.parking.setLastChargingSpot({
      date: today,
      key: otpKey
    }).then((res) => {
      if (res.data) setSpots(res.data)
    })
  }, [otpKey, setSpots])

  const toggleInput = useCallback(() => {
    setAllowInput(prev => !prev)
  }, [])

  return (
    <DashboardShell
      links={links}
      user={user}
      returnTo={returnTo}
      versionId={versionId}
      background={<GridBackground />}
    >
      <section className="mt-8 max-w-160 md:mt-0">
        <h1 className="mb-5 text-2xl font-semibold">Charging Spot</h1>
        <InputOTP
          value={otpKey}
          onChange={(newVal) => setOtpKey(newVal)}
          minLength={12}
          maxLength={12}
          ref={inputRef}
          pattern={REGEXP_ONLY_DIGITS}
          disabled={!allowInput}
        >
          <InputOTPGroup className="my-5 w-full md:w-auto">
            {Array.from({ length: 12 }).map((v, i) => (
              <InputOTPSlot
                index={i}
                className="flex-1 bg-white dark:bg-background"
                key={i}
              />
            ))}
          </InputOTPGroup>
        </InputOTP>

        <div className="flex justify-end space-x-5">
          {allowInput && (
            <Button
              onClick={setCurrentChargingSpots}
              disabled={otpKey.length < MAX_KEY_LENGTH}
            >
              Confirm
            </Button>
          )}
          {!(allowInput && !todayHasKey) && (
            <Button
              onClick={toggleInput}
              variant="outline"
              className="bg-white dark:bg-background"
            >
              {allowInput ? "Cancel" : "Change"}
            </Button>
          )}
        </div>

        <h2 className="mt-10 mb-5">History</h2>
        {lastChargingSpots.length > 0 ? (
          <ul>
            {lastChargingSpots.map((spot) => (
              <li
                key={spot.date}
                className="flex items-center justify-between border-b border-emerald-600 bg-white p-3 first:border-t dark:bg-background"
              >
                <span>{spot.date}</span>
                <a
                  href={CHARGING_URL_PATTERN.replace("{key}", spot.key)}
                  target="_blank"
                >
                  <Button variant="outline">
                    <span>{spot.key}</span>
                  </Button>
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-md border bg-white p-6 text-center text-sm text-muted-foreground dark:bg-background">
            No charging spot history yet.
          </div>
        )}
      </section>
    </DashboardShell>
  );
}
