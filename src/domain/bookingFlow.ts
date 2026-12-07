import type { PaymentMethod } from './cancellation';

/** Prestation, coiffeur, créneau, récapitulatif. La confirmation se fait au récapitulatif. */
export const BOOKING_STEP_TOTAL = 4;

export const ON_SITE_PAYMENT_LABEL = 'Paiement au salon';

export const CONFIRM_BOOKING_LABEL = 'Confirmer la réservation';

export const OFFERED_CUT_LABEL = 'Confirmer · coupe offerte';

/** Le client ne choisit plus : le seul mode est le paiement au salon. */
export function clientPaymentMethods(): readonly PaymentMethod[] {
  return ['sur_place'];
}

export function confirmBookingLabel(totalCents: number): string {
  return totalCents === 0 ? OFFERED_CUT_LABEL : CONFIRM_BOOKING_LABEL;
}
