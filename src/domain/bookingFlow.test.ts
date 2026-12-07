import { describe, expect, it } from 'vitest';
import { createLocalRepository } from '../data/localRepository';
import { memoryStore } from '../data/storage';
import {
  BOOKING_STEP_TOTAL,
  CONFIRM_BOOKING_LABEL,
  ON_SITE_PAYMENT_LABEL,
  clientPaymentMethods,
  confirmBookingLabel,
  payButtonLabel,
  paymentMethodLabel,
  weekdayOfIso,
  zonedParts,
} from './index';

const JULIEN = '20000000-0000-4000-8000-000000000002';

function upcomingDate(): string {
  const [year, month, day] = zonedParts(new Date()).isoDate.split('-').map(Number);
  for (let offset = 2; offset < 21; offset += 1) {
    const iso = new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
    const weekday = weekdayOfIso(iso);
    if (weekday >= 2 && weekday <= 6) {
      return iso;
    }
  }
  throw new Error('date introuvable');
}

describe('parcours de réservation sans paiement en ligne', () => {
  it('ne propose que le paiement au salon', () => {
    expect(BOOKING_STEP_TOTAL).toBe(4);
    expect(clientPaymentMethods()).toEqual(['sur_place']);
    expect(clientPaymentMethods()).not.toContain('en_ligne');
    expect(ON_SITE_PAYMENT_LABEL).toBe('Paiement au salon');
    expect(CONFIRM_BOOKING_LABEL).toBe('Confirmer la réservation');
    expect(confirmBookingLabel(6324)).toBe('Confirmer la réservation');
    expect(confirmBookingLabel(0)).toBe('Confirmer · coupe offerte');
    expect(paymentMethodLabel('en_ligne')).toBe('Ancien paiement en ligne');
    expect(paymentMethodLabel('sur_place')).toBe('Sur place');
    expect(`${ON_SITE_PAYMENT_LABEL} ${CONFIRM_BOOKING_LABEL} ${payButtonLabel('en_ligne', 6324)}`).not.toMatch(
      /Payer en ligne|Apple Pay|Google Pay/i,
    );
  });

  it('confirme au salon même si un ancien appel demande le paiement en ligne', async () => {
    const data = createLocalRepository(memoryStore());
    await data.ready;
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const service = (await data.getServices()).find((item) => item.name === 'Coupe classique');
    const date = upcomingDate();
    const slots = await data.getSlots({ barberId: JULIEN, serviceId: service!.id, date });
    const slot = slots.find((item) => item.available);
    expect(slot).toBeTruthy();
    const booking = await data.createBooking({
      serviceId: service!.id,
      barberId: JULIEN,
      date,
      startMinute: slot!.startMinute,
      paymentMethod: 'en_ligne',
      redeemReward: false,
    });
    expect(booking.paymentMethod).toBe('sur_place');
    expect(booking.status).toBe('confirme');
    expect(booking.paymentStatus).toBe('a_encaisser');
    expect(booking.totalCents).toBeGreaterThan(0);
  });
});
