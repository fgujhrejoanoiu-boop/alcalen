interface Candidate {
  hostId: string;
  weight: number;
  slaResponseMs: number;
  cooldownUntilMs?: number;
  activeLoad?: number;
  maxCapacity?: number;
  rampFactor?: number;
  lastAssignedAt?: number;
}
function selectEligibleHost(hosts: readonly Candidate[], target: number, now: number) {
  const ready = hosts.filter((h) => (h.cooldownUntilMs ?? 0) <= now);
  const candidates = ready.filter(
    (h) => h.weight > 0 && (h.activeLoad ?? 0) < Math.floor((h.maxCapacity ?? 500) * (h.rampFactor ?? 1))
  );
  const adjusted = (h: Candidate) => h.weight * (h.rampFactor ?? 1) * (h.slaResponseMs <= target ? 2 : 1);
  const score = (h: Candidate) => adjusted(h) / ((h.activeLoad ?? 0) + 1);
  const [best] = candidates.sort(
    (a, b) =>
      score(b) - score(a) ||
      (a.lastAssignedAt ?? 0) - (b.lastAssignedAt ?? 0) ||
      a.slaResponseMs - b.slaResponseMs ||
      a.hostId.localeCompare(b.hostId, "en")
  );
  return {
    selectedHostId: best?.hostId ?? null,
    cooledDownCount: hosts.length - ready.length,
    atCapacityCount: ready.length - candidates.length,
    selectionScore: best ? score(best) : 0,
    effectiveWeight: best ? adjusted(best) : 0,
  };
}
export { selectEligibleHost };
