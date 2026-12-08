import type { BookingLifecycle } from './cancellation';

/**
 * Même fenêtre que l’annulation gratuite : 24 h pile est encore permis.
 * Le salon n’a pas encore un réglage distinct. À confirmer avec lui.
 */
export const RESCHEDULE_NOTICE_HOURS = 24;

const NOTICE_MS = RESCHEDULE_NOTICE_HOURS * 60 * 60 * 1000;

/** Vrai quand l’instant est à 24 h ou plus. */
export function isAfterRescheduleNotice(startsAt: Date, now: Date): boolean {
  return startsAt.getTime() - now.getTime() >= NOTICE_MS;
}

/** Premier instant qu’un client peut choisir. */
export function rescheduleEarliest(now: Date): Date {
  return new Date(now.getTime() + NOTICE_MS);
}

/** Le bouton « Modifier » : rendez-vous confirmé, encore à 24 h ou plus. */
export function clientMayReschedule(input: { status: BookingLifecycle; startsAt: Date; now: Date }): boolean {
  return input.status === 'confirme' && isAfterRescheduleNotice(input.startsAt, input.now);
}

/**
 * Refuse avant toute écriture. Le créneau lui-même (heures, chevauchement,
 * blocage) est vérifié par `assertMovableSlot`.
 */
export function assertClientReschedule(input: {
  status: BookingLifecycle;
  startsAt: Date;
  now: Date;
  nextStartsAt?: Date;
}): void {
  if (input.status !== 'confirme') {
    throw new Error('Ce rendez-vous ne peut pas être déplacé.');
  }
  if (!isAfterRescheduleNotice(input.startsAt, input.now)) {
    throw new Error('Ce rendez-vous ne peut plus être modifié.');
  }
  if (input.nextStartsAt && !isAfterRescheduleNotice(input.nextStartsAt, input.now)) {
    throw new Error('Choisis un créneau à 24 h ou plus.');
  }
}
