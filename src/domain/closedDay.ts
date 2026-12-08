import { closureCovering, type SalonClosure } from './salonClosure';
import { isOpenWeekday } from './slots';
import type { SalonDay } from './salonWeek';
import { addDaysIso, weekdayOfIso, zonedParts } from './zonedTime';

const NAMES = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'] as const;

/** Jour ouvré : le propriétaire ne l’a pas fermé dans la semaine, et aucune vacance ne le couvre. */
export function isOpenForBooking(
  isoDate: string,
  week: readonly SalonDay[] | null | undefined,
  closures?: readonly SalonClosure[] | null,
): boolean {
  if (closureCovering(isoDate, closures)) {
    return false;
  }
  return isOpenWeekday(weekdayOfIso(isoDate), week);
}

/**
 * « Salon fermé le lundi. » si le jour de semaine est fermé.
 * Une vacance prime, même si la semaine n’est pas encore connue.
 */
export function closedDayMessage(
  isoDate: string,
  week: readonly SalonDay[] | null | undefined,
  closures?: readonly SalonClosure[] | null,
): string | null {
  const closure = closureCovering(isoDate, closures);
  if (closure) {
    const reason = closure.reason.trim();
    return reason ? `Salon fermé : ${reason}.` : 'Salon fermé ce jour-là.';
  }
  if (!week) {
    return null;
  }
  const weekday = weekdayOfIso(isoDate);
  return isOpenWeekday(weekday, week) ? null : `Salon fermé le ${NAMES[weekday]}.`;
}

/** Premier jour réservable après `isoDate` (exclu). */
export function nextOpenDate(
  isoDate: string,
  week: readonly SalonDay[] | null | undefined,
  closures?: readonly SalonClosure[] | null,
): string {
  let cursor = addDaysIso(isoDate, 1);
  for (let guard = 0; guard < 400 && !isOpenForBooking(cursor, week, closures); guard += 1) {
    cursor = addDaysIso(cursor, 1);
  }
  return cursor;
}

/** Prochains jours où un client peut réserver. Les vacances et les jours fermés sont sautés. */
export function bookableDates(
  now: Date,
  count: number,
  week: readonly SalonDay[] | null | undefined,
  closures?: readonly SalonClosure[] | null,
): string[] {
  const dates: string[] = [];
  let cursor = zonedParts(now).isoDate;
  for (let guard = 0; dates.length < count && guard < 400; guard += 1) {
    if (isOpenForBooking(cursor, week, closures)) {
      dates.push(cursor);
    }
    cursor = addDaysIso(cursor, 1);
  }
  return dates;
}
