import { order } from "../rights/check.js";
import type { Decision } from "./allocate.js";

export function deskSummary(screenings: readonly Decision[]) {
  const refusals = new Map<string, Set<string>>();
  const counts = { allocated: 0, refused: 0, received_later: 0 };
  const modes = { single: 0, split: 0, embedded: 0 };
  const combos = new Map<string, number>();
  const rooms = new Map<string, { screenings: number; minutes: number }>();
  for (const screening of screenings) {
    counts[screening.outcome]++;
    if (screening.outcome === "refused") {
      for (const attempt of screening.attempts) {
        const entries = refusals.get(attempt.code) ?? new Set<string>();
        entries.add(screening.id);
        refusals.set(attempt.code, entries);
        for (const combo of attempt.combos ?? []) {
          const key = `${combo.mode}:${combo.code}`;
          combos.set(key, (combos.get(key) ?? 0) + 1);
        }
      }
    } else if (screening.outcome === "allocated") {
      const chosen = screening.attempts.find(row => row.choice === screening.selected);
      if (!chosen || chosen.end === undefined) throw new Error("allocated result is missing its interval");
      const occupied = rooms.get(chosen.room) ?? { screenings: 0, minutes: 0 };
      occupied.screenings++;
      occupied.minutes += chosen.end - chosen.begin;
      rooms.set(chosen.room, occupied);
      const mode = screening.selectedMode ?? "single";
      modes[mode]++;
      const key = `${mode}:${screening.selectedCombo ?? "legacy"}`;
      combos.set(key, (combos.get(key) ?? 0) + 1);
    }
  }
  return {
    counts,
    modes,
    combos: [...combos].sort(([a], [b]) => order(a, b)).map(([key, count]) => ({ key, count })),
    affectedRequests: [...refusals].sort(([a], [b]) => order(a, b))
      .map(([code, requests]) => ({ code, requests: [...requests].sort(order) })),
    rooms: [...rooms].sort(([a], [b]) => order(a, b)).map(([room, occupancy]) => ({ room, ...occupancy })),
  };
}
