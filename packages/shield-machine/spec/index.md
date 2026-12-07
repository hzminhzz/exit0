# Exit0 Shield

Exit0 monitors a Solana wallet token position via CoinGecko telemetry and
Token-2022 RPC checks, escalates threat states with anti-spam alert cooldowns,
and enforces single-flight safe-harbor emergency ejections. All time values are
whole Unix seconds with no artificial upper horizon, and every transition is
authorized by an authenticated actor (`Monitor`, `WalletOwner`, or `System`).

## Domain

### Shield position

A watched token position tracks its current **status**, the timestamp of the
last high-priority alarm (**lastAlertAt**), the number of alarms fired
(**alertCount**), the active safe-harbor escape target (**ejectTarget**) and
quote expiry timestamp (**quoteExpiresAt**) while an eject transaction is in
flight, the active mobile alarm escalation state (**alarm**), the timestamp the
owner silenced the alarm (**alarmAckAt**), the number of high-priority push
dispatches (**pushCount**), and a monotonic **clock** in Unix seconds.

```quint
type Status = Green | Amber | Red | Ejecting | Ejected
type SafeHarbor = NoTarget | Usdc | Usdy | Gldx | Xaut0
type Trigger = NoTrigger | LpDrain | AuthorityMutation | InsiderDump | Drawdown
type Actor = Monitor | WalletOwner | System
type AlarmState = Silent | Banner | Siren
type PortfolioMode = Live | Synthetic | Shadow
type Shield = {
  status: Status,
  lastAlertAt: int,
  lastTrigger: Trigger,
  alertCount: int,
  ejectTarget: SafeHarbor,
  quoteExpiresAt: int,
  alarm: AlarmState,
  alarmAckAt: int,
  pushCount: int,
  clock: int,
}
```

### Cooldown window and simulator hints

High-priority alerts enforce a 300-second anti-spam cooldown for non-escalating
repeat triggers of the same class, while strict escalation or a new distinct
threat class overrides cooldown immediately. Simulation value sets bound Quint
exploration without placing artificial clock caps inside runtime guards.

```quint
pure val cooldownSecs = 300
pure val nowValues = Set(-1, 0, 10, 310, 620)
pure val quoteExpiresAtValues = Set(0, 10, 130, 430, 740)
```

### Valid threat and eject invariants

Alert count and clock timestamps are never negative, `lastAlertAt` never
exceeds `clock`, and an eject target and active quote expiry exist if and only
if the position is currently in `Ejecting`.

```quint
pure def alwaysCountsNonNegative(s: Shield): bool =
  s.alertCount >= 0 and s.clock >= 0 and s.lastAlertAt >= 0 and s.lastAlertAt <= s.clock

pure def alwaysTargetOnlyWhileEjecting(s: Shield): bool =
  (s.status == Ejecting) == (s.ejectTarget != NoTarget and s.quoteExpiresAt > s.clock)

pure def alwaysEjectedHasNoInFlightTarget(s: Shield): bool =
  s.status == Ejected implies (s.ejectTarget == NoTarget and s.quoteExpiresAt == 0)
```

## Story: Monitor and escalate threats

> As a Solana mobile trader, I want Exit0 to escalate my token position from
> GREEN to AMBER or RED when CoinGecko LP drains, insider dumps, or Token-2022
> authority mutations occur, while suppressing duplicate alarm spam during the
> cooldown window.

### A newly watched position starts GREEN with no alerts

```quint
pure val initial: Shield = {
  status: Green,
  lastAlertAt: 0,
  lastTrigger: NoTrigger,
  alertCount: 0,
  ejectTarget: NoTarget,
  quoteExpiresAt: 0,
  alarm: Silent,
  alarmAckAt: 0,
  pushCount: 0,
  clock: 0,
}
```

### Warning triggers escalate GREEN or refresh AMBER subject to cooldown

Only `Monitor` may issue warning triggers. A warning trigger moves `Green` to
`Amber` immediately. While already `Amber`, a repeat warning fires an alarm
only after `cooldownSecs` has elapsed or when a different threat trigger class
arrives.

```quint
pure def canWarn(s: Shield, trigger: Trigger, now: int, by: Actor): bool =
  by == Monitor and
  trigger != NoTrigger and
  now >= s.clock and
  (
    s.status == Green or
    (s.status == Amber and (now - s.lastAlertAt >= cooldownSecs or trigger != s.lastTrigger))
  )

pure def warn(s: Shield, trigger: Trigger, now: int, by: Actor): Shield = {
  ...s,
  status: Amber,
  lastAlertAt: now,
  lastTrigger: trigger,
  alertCount: s.alertCount + 1,
  alarm: Banner,
  pushCount: s.pushCount + 1,
  clock: now,
}
```

### Critical triggers escalate GREEN or AMBER immediately into RED, and respect cooldown inside RED

Only `Monitor` may issue critical escalations. Strict escalation (`Green -> Red`
or `Amber -> Red`) always overrides the cooldown window so a sudden LP pull or
Token-2022 authority mutation wakes the phone immediately. Inside `Red`, a
repeat alert fires only after `cooldownSecs` or on a new distinct trigger class.

```quint
pure def canEscalateRed(s: Shield, trigger: Trigger, now: int, by: Actor): bool =
  by == Monitor and
  trigger != NoTrigger and
  now >= s.clock and
  (
    s.status == Green or
    s.status == Amber or
    (s.status == Red and (now - s.lastAlertAt >= cooldownSecs or trigger != s.lastTrigger))
  )

pure def escalateRed(s: Shield, trigger: Trigger, now: int, by: Actor): Shield = {
  ...s,
  status: Red,
  lastAlertAt: now,
  lastTrigger: trigger,
  alertCount: s.alertCount + 1,
  alarm: Siren,
  pushCount: s.pushCount + 1,
  clock: now,
}
```

### Resolved positions can recover back to GREEN when risk clears

Only `Monitor` may recover `Amber` or `Red` positions to `Green`; an `Ejecting`
or `Ejected` position cannot silently flip back to `Green`.

```quint
pure def canRecover(s: Shield, now: int, by: Actor): bool =
  by == Monitor and
  (s.status == Amber or s.status == Red) and
  now >= s.clock

pure def recover(s: Shield, now: int, by: Actor): Shield = {
  ...s,
  status: Green,
  lastTrigger: NoTrigger,
  alarm: Silent,
  clock: now,
}
```

### Repeat alerts on the same trigger within cooldown never re-fire without severity escalation

```quint
pure def stepCooldownEnforced(before: Shield, after: Shield): bool =
  (before.status == after.status and
   after.alertCount > before.alertCount and
   after.lastTrigger == before.lastTrigger) implies
  (after.clock - before.lastAlertAt >= cooldownSecs)
```

### A position can reach RED alert state

```quint
pure def sometimesRed(s: Shield): bool = s.status == Red and s.alertCount > 0
```

## Story: Emergency Slide-to-Eject to Safe Harbor

> As a Seeker wallet owner woken by an AMBER or RED alert, I want to
> slide-to-eject my position into USDC, USDY, GLDx, or XAUT0 with a live
> Jupiter quote, knowing Exit0 blocks double-ejects and never strands my
> position stuck in Ejecting if I cancel or the swap fails.

### Emergency eject starts only from AMBER or RED with a valid safe-harbor target and unexpired quote

Only `WalletOwner` may initiate an emergency 100% ejection. Direct ejection
from `Green`, duplicate ejection while already `Ejecting`, or ejection after
`Ejected` are all rejected by the state machine.

```quint
pure def canBeginEject(s: Shield, target: SafeHarbor, quoteExpiresAt: int, now: int, by: Actor): bool =
  by == WalletOwner and
  (s.status == Amber or s.status == Red) and
  target != NoTarget and
  now >= s.clock and
  quoteExpiresAt > now

pure def beginEject(s: Shield, target: SafeHarbor, quoteExpiresAt: int, now: int, by: Actor): Shield = {
  ...s,
  status: Ejecting,
  ejectTarget: target,
  quoteExpiresAt: quoteExpiresAt,
  alarm: Silent,
  clock: now,
}
```

### Ejecting is never reachable directly from GREEN or EJECTED

```quint
pure def stepNoDirectEjectFromGreenOrEjected(before: Shield, after: Shield): bool =
  (before.status == Green or before.status == Ejected) implies after.status != Ejecting
```

### Confirmed wallet signature settles the position as EJECTED and mutes further alerts

Only `System` may settle `Ejecting` as `Ejected` after verifying on-chain
transaction finality.

```quint
pure def canConfirmEject(s: Shield, now: int, by: Actor): bool =
  by == System and
  s.status == Ejecting and
  now >= s.clock

pure def confirmEject(s: Shield, now: int, by: Actor): Shield = {
  ...s,
  status: Ejected,
  ejectTarget: NoTarget,
  quoteExpiresAt: 0,
  alarm: Silent,
  clock: now,
}
```

### Cancelled or failed ejection deterministically reverts EJECTING to RED

`WalletOwner` may abort pre-broadcast (`cancelled` or `request-declined`) and
`System` may abort after quote-TTL expiry or on-chain reconciliation failure,
unlocking the position back to `Red` so the user can retry with a fresh quote.

```quint
pure def canAbortEject(s: Shield, now: int, by: Actor): bool =
  (by == WalletOwner or by == System) and
  s.status == Ejecting and
  now >= s.clock

pure def abortEject(s: Shield, now: int, by: Actor): Shield = {
  ...s,
  status: Red,
  ejectTarget: NoTarget,
  quoteExpiresAt: 0,
  alarm: Banner,
  clock: now,
}
```

### Once EJECTED, the position stays terminal and never fires another alert

```quint
pure def stepEjectedIsTerminal(before: Shield, after: Shield): bool =
  before.status == Ejected implies (
    after.status == Ejected and
    after.alertCount == before.alertCount and
    after.alarm == Silent and
    after.pushCount == before.pushCount
  )
```

### A position can reach EJECTING and settle as EJECTED

```quint
pure def sometimesEjecting(s: Shield): bool = s.status == Ejecting and s.ejectTarget != NoTarget

pure def sometimesEjected(s: Shield): bool = s.status == Ejected and s.alertCount > 0
```

## Story: Aggressive emergency alarm and safe simulation

> As a Solana mobile trader relying on Exit0 for sub-second rug exits, I want
> every RED escalation to arm an aggressive Siren alarm and push dispatch
> immediately, let me silence the siren while keeping the threat active, and
> guarantee that Synthetic, Shadow, and Fire Drill simulations can never
> request a real spendable Mainnet transaction or spoof Live wallet alerts.

### Alarm state stays consistent with threat status and push count matches emitted alerts

A `Green`, `Ejecting`, or `Ejected` position never holds an active alarm, only a
`Red` position may arm `Siren`, `alarmAckAt` never exceeds `clock`, and
`pushCount` stays equal to `alertCount` so no alert is silently dropped or
double-dispatched.

```quint
pure def alwaysAlarmMatchesStatus(s: Shield): bool =
  (s.status == Green implies s.alarm == Silent) and
  (s.status == Ejecting implies s.alarm == Silent) and
  (s.status == Ejected implies s.alarm == Silent) and
  (s.alarm == Siren implies s.status == Red) and
  s.alarmAckAt >= 0 and
  s.alarmAckAt <= s.clock

pure def alwaysPushCountTracksAlerts(s: Shield): bool =
  s.pushCount >= 0 and s.pushCount == s.alertCount
```

### Wallet owner can silence an active Banner or Siren without clearing the underlying threat

Only `WalletOwner` may acknowledge and silence an active alarm. Silencing sets
`alarm` to `Silent` and records `alarmAckAt`, while leaving `Amber` or `Red`
threat status intact so the trader can review the Jupiter quote and Slide-to-Eject.

```quint
pure def canAcknowledgeAlarm(s: Shield, now: int, by: Actor): bool =
  by == WalletOwner and
  s.alarm != Silent and
  now >= s.clock

pure def acknowledgeAlarm(s: Shield, now: int, by: Actor): Shield = {
  ...s,
  alarm: Silent,
  alarmAckAt: now,
  clock: now,
}
```

### Every new RED alert arms Siren and increments high-priority push dispatch

```quint
pure def stepRedEscalationArmsSiren(before: Shield, after: Shield): bool =
  (after.status == Red and after.alertCount > before.alertCount) implies (
    after.alarm == Siren and after.pushCount == before.pushCount + 1
  )
```

### Siren and acknowledged RED states are reachable

```quint
pure def sometimesSiren(s: Shield): bool = s.status == Red and s.alarm == Siren and s.pushCount > 0

pure def sometimesAckedRed(s: Shield): bool = s.status == Red and s.alarm == Silent and s.alarmAckAt > 0
```

### Live wallets never accept simulated threats, and simulated or drill flows never broadcast Mainnet swaps

Only `Synthetic` or `Shadow` portfolio modes allow threat injection, and only a
non-drill `Live` position may broadcast a real Mainnet swap transaction.

```quint
pure def allowsThreatSimulation(mode: PortfolioMode): bool = mode != Live

pure def allowsMainnetBroadcast(mode: PortfolioMode, isDrill: bool): bool =
  mode == Live and not(isDrill)

pure def lawLiveNeverSimulatesThreat(mode: PortfolioMode): bool =
  mode == Live implies not(allowsThreatSimulation(mode))

pure def lawSimulatedNeverBroadcastsMainnet(mode: PortfolioMode, isDrill: bool): bool =
  (mode != Live or isDrill) implies not(allowsMainnetBroadcast(mode, isDrill))
```
