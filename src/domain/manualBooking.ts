import { occupancyMinutes } from './slots';
import { assertMovableSlot, type MoveCheck } from './moveSlot';

function overlaps(start: number, end: number, intervals: { start: number; end: number }[]): boolean {
  return intervals.some((interval) => start < interval.end && interval.start < end);
}

/** Nom d’un client qui n’a pas de compte : appel, passage. */
export function manualClientName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (name.length < 2 || name.length > 80) {
    throw new Error('Indique le nom du client (2 à 80 caractères).');
  }
  return name;
}

/**
 * Mêmes garde-fous qu’un déplacement (jour fermé, heures, passé, prestation).
 * Un créneau déjà pris et un créneau bloqué ont chacun leur message.
 */
export function assertManualSlot(input: MoveCheck): void {
  assertMovableSlot({ ...input, busy: [], blocked: [] });
  const end = input.startMinute + occupancyMinutes(input.durationMinutes);
  if (overlaps(input.startMinute, end, input.blocked)) {
    throw new Error('Ce créneau est bloqué.');
  }
  if (overlaps(input.startMinute, end, input.busy)) {
    throw new Error('Ce créneau a déjà un rendez-vous.');
  }
}
