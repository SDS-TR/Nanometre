import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  canRecordOnsitePayment,
  formatCadInput,
  ledgerState,
  matchesLedgerFilter,
  parseCadInput,
  paymentDisplayMethod,
  paymentTotals,
  planOnsitePayment,
} from './onsitePayment';
import { canRecordOnsitePayment as fromLib, cronAuthorized } from '../lib/payments';

const migration = readFileSync(new URL('../../supabase/migrations/20261208120700_noter_paiement_salon.sql', import.meta.url), 'utf8');

const due = {
  method: 'sur_place' as const,
  status: 'a_encaisser' as const,
  bookingStatus: 'confirme' as const,
  dueCents: 6324,
};

describe('paiement noté au salon', () => {
  it('affiche payé, impayé ou remboursé', () => {
    expect(ledgerState('paye').label).toBe('Payé');
    expect(ledgerState('a_encaisser').label).toBe('Impayé');
    expect(ledgerState('en_attente').label).toBe('Impayé');
    expect(ledgerState('rembourse').label).toBe('Remboursé');
    expect(ledgerState('rembourse_partiel').label).toBe('Remboursé');
    expect(ledgerState('remboursement_en_cours').label).toBe('Remboursement en cours');
    expect(matchesLedgerFilter('remboursement_en_cours', 'rembourse')).toBe(false);
    expect(ledgerState('echoue').label).toBe('Annulé');
    expect(matchesLedgerFilter('echoue', 'impaye')).toBe(false);
    expect(matchesLedgerFilter('a_encaisser', 'impaye')).toBe(true);
    expect(matchesLedgerFilter('paye', 'tous')).toBe(true);
  });

  it('nomme espèces ou carte, et garde l’ancien libellé tant que rien n’est noté', () => {
    expect(paymentDisplayMethod('sur_place', null)).toBe('Sur place');
    expect(paymentDisplayMethod('sur_place', 'especes')).toBe('Espèces');
    expect(paymentDisplayMethod('sur_place', 'carte')).toBe('Carte');
    expect(paymentDisplayMethod('en_ligne', null)).toBe('Ancien paiement en ligne');
  });

  it('lit un montant en français et refuse le reste', () => {
    expect(formatCadInput(6324)).toBe('63,24');
    expect(parseCadInput('63,24')).toBe(6324);
    expect(parseCadInput('63.24')).toBe(6324);
    expect(parseCadInput('63')).toBe(6300);
    expect(parseCadInput('0,00')).toBe(0);
    expect(parseCadInput('63,245')).toBeNull();
    expect(parseCadInput('-1')).toBeNull();
    expect(parseCadInput('63,24 $')).toBe(6324);
    expect(parseCadInput('')).toBeNull();
    expect(parseCadInput('abc')).toBeNull();
  });

  it('note le mode et le montant du rendez-vous, et refuse le reste', () => {
    expect(canRecordOnsitePayment(due)).toBe(true);
    expect(canRecordOnsitePayment({ ...due, bookingStatus: 'honore' })).toBe(true);
    expect(canRecordOnsitePayment({ ...due, status: 'paye' })).toBe(false);
    expect(canRecordOnsitePayment({ ...due, bookingStatus: 'annule' })).toBe(false);
    expect(planOnsitePayment({ ...due, amountCents: 6324, tender: 'carte' })).toEqual({
      ok: true,
      tender: 'carte',
      amountCents: 6324,
    });
    expect(planOnsitePayment({ ...due, amountCents: 0, tender: 'especes', dueCents: 0 })).toEqual({
      ok: true,
      tender: 'especes',
      amountCents: 0,
    });
    expect(planOnsitePayment({ ...due, method: 'en_ligne', amountCents: 6324, tender: 'carte' }).ok).toBe(false);
    expect(planOnsitePayment({ ...due, amountCents: 100, tender: 'carte' })).toMatchObject({
      ok: false,
      error: 'Le montant doit être celui du rendez-vous.',
    });
    expect(planOnsitePayment({ ...due, amountCents: 6324, tender: null })).toMatchObject({
      ok: false,
      error: 'Choisis espèces ou carte.',
    });
    expect(planOnsitePayment({ ...due, status: 'paye', amountCents: 6324, tender: 'especes' })).toMatchObject({
      ok: false,
      error: 'Ce paiement est déjà noté.',
    });
    expect(planOnsitePayment({ ...due, status: 'echoue', bookingStatus: 'annule', amountCents: 6324, tender: 'especes' })).toMatchObject({
      ok: false,
      error: 'Ce rendez-vous ne peut pas être encaissé.',
    });
  });

  it('compte l’encaissé à part de l’impayé', () => {
    expect(
      paymentTotals([
        { status: 'paye', amountCents: 6324, feeCents: 0, refundedCents: 0 },
        { status: 'a_encaisser', amountCents: 4024, feeCents: 0, refundedCents: 0 },
        { status: 'rembourse', amountCents: 2874, feeCents: 0, refundedCents: 2874 },
        { status: 'echoue', amountCents: 1000, feeCents: 0, refundedCents: 0 },
        { status: 'remboursement_en_cours', amountCents: 500, feeCents: 0, refundedCents: 0 },
      ]),
    ).toEqual({ collectedCents: 6324, unpaidCents: 4024, refundedCents: 2874, feesCents: 0 });
  });

  it('expose les mêmes règles au module paiements, sans encaissement en ligne', () => {
    expect(fromLib).toBe(canRecordOnsitePayment);
    expect(cronAuthorized('Bearer secret-secret-secret', 'secret-secret-secret')).toBe(true);
    expect(migration).toContain("perform public.assert_staff('payments')");
    expect(migration).toContain('revoke all on function public.admin_record_onsite_payment(uuid, text, int) from public, anon, authenticated');
    expect(migration).toContain('grant execute on function public.admin_record_onsite_payment(uuid, text, int) to authenticated');
    expect(migration).toContain('enable row level security');
    expect(migration).toContain('revoke all on table public.payments from public, anon, authenticated');
    expect(migration.toLowerCase()).not.toContain('stripe');
    expect(migration).toContain('Un ancien paiement en ligne ne se note pas ici.');
    expect(migration).not.toContain('create type public.payment_method');
    const keep = readFileSync(new URL('../../supabase/migrations/20261208120710_conserver_paiement_note.sql', import.meta.url), 'utf8');
    expect(keep.match(/v_paid := p\.status = 'paye'/g)).toHaveLength(2);
    expect(keep).not.toContain("payment_method = 'en_ligne' and p.status = 'paye'");
  });
});
