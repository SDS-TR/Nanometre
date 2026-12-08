import type { BookingLifecycle, PaymentMethod, PaymentStatus } from './cancellation';
import { paymentMethodLabel } from './format';

/** Mode noté au comptoir. L’historique en ligne reste la valeur `en_ligne`, sans mode. */
export const ONSITE_TENDERS = ['especes', 'carte'] as const;

export type OnsiteTender = (typeof ONSITE_TENDERS)[number];

export type LedgerState = 'paye' | 'impaye' | 'rembourse' | 'annule' | 'en_cours';

export type LedgerFilter = 'tous' | 'impaye' | 'paye' | 'rembourse';

const LEDGER: Record<LedgerState, { label: string; tone: 'success' | 'warning' | 'info' | 'neutral' }> = {
  paye: { label: 'Payé', tone: 'success' },
  impaye: { label: 'Impayé', tone: 'warning' },
  rembourse: { label: 'Remboursé', tone: 'info' },
  annule: { label: 'Annulé', tone: 'neutral' },
  en_cours: { label: 'Remboursement en cours', tone: 'warning' },
};

/** KAN-48 : payé, impayé ou remboursé. Une annulation sans encaissement reste « Annulé ». */
export function ledgerState(status: PaymentStatus): { state: LedgerState; label: string; tone: 'success' | 'warning' | 'info' | 'neutral' } {
  if (status === 'paye') {
    return { state: 'paye', ...LEDGER.paye };
  }
  if (status === 'remboursement_en_cours') {
    return { state: 'en_cours', ...LEDGER.en_cours };
  }
  if (status === 'rembourse' || status === 'rembourse_partiel') {
    return { state: 'rembourse', ...LEDGER.rembourse };
  }
  if (status === 'echoue') {
    return { state: 'annule', ...LEDGER.annule };
  }
  return { state: 'impaye', ...LEDGER.impaye };
}

export function matchesLedgerFilter(status: PaymentStatus, filter: LedgerFilter): boolean {
  if (filter === 'tous') {
    return true;
  }
  return ledgerState(status).state === filter;
}

export function onsiteTenderLabel(tender: OnsiteTender): string {
  return tender === 'especes' ? 'Espèces' : 'Carte';
}

/** Espèces ou carte une fois noté. Sinon le libellé du rendez-vous (Sur place, ou un ancien paiement en ligne). */
export function paymentDisplayMethod(method: PaymentMethod, tender: OnsiteTender | null): string {
  if (tender) {
    return onsiteTenderLabel(tender);
  }
  return paymentMethodLabel(method);
}

export function canRecordOnsitePayment(input: {
  method: PaymentMethod;
  status: PaymentStatus;
  bookingStatus: BookingLifecycle;
}): boolean {
  return (
    input.method === 'sur_place' &&
    (input.status === 'a_encaisser' || input.status === 'en_attente') &&
    (input.bookingStatus === 'confirme' || input.bookingStatus === 'honore')
  );
}

/** « 63,24 » pour le champ. Le symbole reste hors du champ, affiché à côté. */
export function formatCadInput(cents: number): string {
  const negative = cents < 0;
  const absolute = Math.abs(cents);
  const dollars = Math.floor(absolute / 100);
  const fraction = String(absolute % 100).padStart(2, '0');
  return `${negative ? '-' : ''}${dollars},${fraction}`;
}

/** Accepte 63,24, 63.24 ou 63. Refuse un signe, un symbole ou plus de deux décimales. */
export function parseCadInput(raw: string): number | null {
  const trimmed = raw.trim().replace(/[\s\u00a0]/g, '').replace(/\$/g, '');
  if (!/^\d+(?:[.,]\d{1,2})?$/.test(trimmed)) {
    return null;
  }
  const [whole, fraction = ''] = trimmed.split(/[.,]/);
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents > 100_000_00) {
    return null;
  }
  return cents;
}

export type OnsitePaymentPlan =
  | { ok: true; tender: OnsiteTender; amountCents: number }
  | { ok: false; error: string };

/**
 * Le salon note qu’un rendez-vous a été payé sur place.
 * Le montant doit être celui déjà calculé (taxes comprises). Le mode est espèces ou carte.
 */
export function planOnsitePayment(input: {
  method: PaymentMethod;
  status: PaymentStatus;
  bookingStatus: BookingLifecycle;
  dueCents: number;
  amountCents: number;
  tender: string | null;
}): OnsitePaymentPlan {
  if (input.method === 'en_ligne') {
    return { ok: false, error: 'Un ancien paiement en ligne ne se note pas ici.' };
  }
  if (input.status === 'paye' || input.status === 'rembourse' || input.status === 'rembourse_partiel' || input.status === 'remboursement_en_cours') {
    return { ok: false, error: 'Ce paiement est déjà noté.' };
  }
  if (!canRecordOnsitePayment(input)) {
    return { ok: false, error: 'Ce rendez-vous ne peut pas être encaissé.' };
  }
  if (input.tender !== 'especes' && input.tender !== 'carte') {
    return { ok: false, error: 'Choisis espèces ou carte.' };
  }
  if (!Number.isInteger(input.amountCents) || input.amountCents !== input.dueCents) {
    return { ok: false, error: 'Le montant doit être celui du rendez-vous.' };
  }
  return { ok: true, tender: input.tender, amountCents: input.amountCents };
}

export function paymentTotals(lines: { status: PaymentStatus; amountCents: number; feeCents: number; refundedCents: number }[]): {
  collectedCents: number;
  unpaidCents: number;
  refundedCents: number;
  feesCents: number;
} {
  return lines.reduce(
    (totals, line) => {
      const state = ledgerState(line.status).state;
      return {
        collectedCents: totals.collectedCents + (state === 'paye' ? line.amountCents : 0),
        unpaidCents: totals.unpaidCents + (state === 'impaye' ? line.amountCents : 0),
        refundedCents: totals.refundedCents + line.refundedCents,
        feesCents: totals.feesCents + line.feeCents,
      };
    },
    { collectedCents: 0, unpaidCents: 0, refundedCents: 0, feesCents: 0 },
  );
}
