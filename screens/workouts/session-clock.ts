// Align each wake-up with the displayed second even after a delayed JS tick.
export function nextClockTickMs(now: number, origin: number): number {
  return 1000 - (((now - origin) % 1000 + 1000) % 1000);
}

export function getRestReadout(now: number, endsAt: number) {
  const delta = now - endsAt;
  if (delta < 0) {
    return { phase: 'counting' as const, durationMs: Math.ceil(-delta / 1000) * 1000 };
  }
  // Give "Ready" the full first second. Never show a premature 00:00 or +00:00.
  return { phase: delta < 1000 ? 'ready' as const : 'overtime' as const, durationMs: delta };
}
