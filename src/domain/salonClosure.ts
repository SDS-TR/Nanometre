import { zonedDateTime } from './zonedTime';

/** Fermeture ponctuelle du salon entier (vacances, congé). Distincte d’un créneau bloqué. */
export type SalonClosure = {
  id: string;
  /** Inclus. */
  startsOn: string;
  /** Inclus. */
  endsOn: string;
  reason: string;
};

/** 366 jours inclus : une année, bissextile comprise. */
export const CLOSURE_MAX_DAYS = 366;

export const CLOSURE_MESSAGES = {
  invalidDate: 'Date invalide.',
  order: 'La date de fin doit suivre la date de début.',
  tooLong: 'Cette période est trop longue (366 jours au plus).',
  past: 'Cette période est déjà passée.',
  overlap: 'Cette période chevauche une fermeture déjà notée.',
  reason: 'La raison est trop longue (120 caractères au plus).',
  missing: 'Fermeture introuvable.',
  closed: 'Le salon est fermé ce jour-là.',
} as const;

const FUTURE = new Set(['confirme', 'en_attente_paiement']);
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** AAAA-MM-JJ réel, pas seulement le motif. */
export function assertIsoDate(value: string): void {
  const match = ISO.exec(value);
  if (!match) {
    throw new Error(CLOSURE_MESSAGES.invalidDate);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new Error(CLOSURE_MESSAGES.invalidDate);
  }
}

/** Jours inclus. */
export function inclusiveDayCount(startsOn: string, endsOn: string): number {
  const [startYear, startMonth, startDay] = startsOn.split('-').map(Number);
  const [endYear, endMonth, endDay] = endsOn.split('-').map(Number);
  const span = Date.UTC(endYear, endMonth - 1, endDay) - Date.UTC(startYear, startMonth - 1, startDay);
  return Math.round(span / 86_400_000) + 1;
}

export function rangesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart <= bEnd && bStart <= aEnd;
}

/** Valide une période. `today` est le jour du salon (America/Toronto), AAAA-MM-JJ. */
export function validateClosureRange(
  startsOn: string,
  endsOn: string,
  reason: string,
  today: string,
): { startsOn: string; endsOn: string; reason: string } {
  assertIsoDate(startsOn);
  assertIsoDate(endsOn);
  assertIsoDate(today);
  if (endsOn < startsOn) {
    throw new Error(CLOSURE_MESSAGES.order);
  }
  if (inclusiveDayCount(startsOn, endsOn) > CLOSURE_MAX_DAYS) {
    throw new Error(CLOSURE_MESSAGES.tooLong);
  }
  if (endsOn < today) {
    throw new Error(CLOSURE_MESSAGES.past);
  }
  const clean = reason.trim();
  if (clean.length > 120) {
    throw new Error(CLOSURE_MESSAGES.reason);
  }
  return { startsOn, endsOn, reason: clean };
}

/** Fermeture qui couvre ce jour, ou null. */
export function closureCovering(isoDate: string, closures: readonly SalonClosure[] | null | undefined): SalonClosure | null {
  if (!closures || closures.length === 0) {
    return null;
  }
  return closures.find((item) => item.startsOn <= isoDate && isoDate <= item.endsOn) ?? null;
}

/**
 * Rendez-vous à venir pendant la période. Les visites passées et honorées ne comptent pas.
 * Même règle que `admin_add_salon_closure`.
 */
export function closureConflictIds(
  bookings: { id: string; date: string; startMinute: number; status: string }[],
  startsOn: string,
  endsOn: string,
  now: Date,
): string[] {
  return bookings
    .filter((booking) => {
      if (!FUTURE.has(booking.status)) {
        return false;
      }
      if (booking.date < startsOn || booking.date > endsOn) {
        return false;
      }
      return zonedDateTime(booking.date, booking.startMinute).getTime() > now.getTime();
    })
    .sort((a, b) => a.date.localeCompare(b.date) || a.startMinute - b.startMinute || a.id.localeCompare(b.id))
    .map((booking) => booking.id);
}

/** Identifiants seulement : le message ne porte pas de nom. Le total est réel ; 8 identifiants au plus. */
export function closureConflictMessage(ids: string[]): string {
  return `Ces rendez-vous à venir tombent pendant la fermeture (${ids.length}). Identifiants : ${ids.slice(0, 8).join(', ')}.`;
}
