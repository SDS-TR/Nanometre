import { describe, expect, it } from 'vitest';
import {
  addDaysIso,
  bookableDates,
  closedDayMessage,
  closureConflictMessage,
  CLOSURE_MESSAGES,
  defaultSalonWeek,
  inclusiveDayCount,
  nextOpenDate,
  validateClosureRange,
  zonedParts,
} from '../domain';
import { createLocalRepository } from './localRepository';
import { memoryStore } from './storage';
import type { Repository } from './types';

const CLASSIQUE = '30000000-0000-4000-8000-000000000001';

/** Assez loin pour ne pas croiser les rendez-vous du seed de démo. */
function futureDate(days: number): string {
  return addDaysIso(zonedParts(new Date()).isoDate, days);
}

async function owner() {
  const data = createLocalRepository(memoryStore());
  await data.ready;
  await data.signIn('karim@lenanometre.ca', 'nanometre');
  return data;
}

async function book(data: Repository, barberId: string, date: string, startMinute?: number) {
  await data.signOut();
  await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
  const slots = await data.getSlots({ barberId, serviceId: CLASSIQUE, date });
  const slot = startMinute === undefined ? slots.find((item) => item.available) : slots.find((item) => item.startMinute === startMinute);
  expect(slot?.available).toBe(true);
  const booking = await data.createBooking({
    serviceId: CLASSIQUE,
    barberId,
    date,
    startMinute: slot!.startMinute,
    paymentMethod: 'sur_place',
    redeemReward: false,
  });
  await data.signOut();
  await data.signIn('karim@lenanometre.ca', 'nanometre');
  return booking;
}

describe('fermetures ponctuelles (domaine)', () => {
  const today = '2026-12-08';

  it('valide une date, une période, et refuse le passé, l’ordre et la longueur', () => {
    expect(validateClosureRange('2026-12-24', '2026-12-24', '  Noël ', today)).toEqual({
      startsOn: '2026-12-24',
      endsOn: '2026-12-24',
      reason: 'Noël',
    });
    expect(inclusiveDayCount('2026-01-01', '2026-12-31')).toBe(365);
    expect(validateClosureRange('2026-12-08', addDaysIso('2026-12-08', 365), '', today).endsOn).toBe('2027-12-08');
    expect(() => validateClosureRange('2026-12-10', '2026-12-09', '', today)).toThrow(CLOSURE_MESSAGES.order);
    expect(() => validateClosureRange('2026-12-08', addDaysIso('2026-12-08', 366), '', today)).toThrow(CLOSURE_MESSAGES.tooLong);
    expect(() => validateClosureRange('2020-01-01', '2020-01-02', '', today)).toThrow(CLOSURE_MESSAGES.past);
    expect(() => validateClosureRange('2026-02-31', '2026-02-31', '', today)).toThrow(CLOSURE_MESSAGES.invalidDate);
    expect(() => validateClosureRange('2026-12-24', '2026-12-26', 'x'.repeat(121), today)).toThrow(CLOSURE_MESSAGES.reason);
  });

  it('annonce la vacance avant le jour de semaine, et saute la période', () => {
    const week = defaultSalonWeek().map((day) => (day.weekday === 1 ? { ...day, open: false } : day));
    const closures = [{ id: 'c1', startsOn: '2026-12-24', endsOn: '2026-12-26', reason: 'Noël' }];
    expect(closedDayMessage('2026-12-24', week, closures)).toBe('Salon fermé : Noël.');
    expect(closedDayMessage('2026-12-25', null, [{ ...closures[0], reason: '  ' }])).toBe('Salon fermé ce jour-là.');
    expect(closedDayMessage('2026-12-28', week)).toBe('Salon fermé le lundi.');
    expect(nextOpenDate('2026-12-23', week, closures)).toBe('2026-12-27');
    const dates = bookableDates(new Date('2026-12-23T15:00:00Z'), 3, week, closures);
    expect(dates[0]).toBe('2026-12-23');
    expect(dates).not.toContain('2026-12-24');
    expect(dates).not.toContain('2026-12-28');
  });

  it('liste huit identifiants et le total réel', () => {
    const ids = Array.from({ length: 12 }, (_, index) => `id-${index}`);
    const message = closureConflictMessage(ids);
    expect(message).toMatch(/\(12\)/);
    expect(message.split('Identifiants : ')[1].replace(/\.$/, '').split(', ')).toHaveLength(8);
  });
});

describe('fermetures ponctuelles (démo locale)', () => {
  it('ferme une date, refuse la réservation, puis rouvre au retrait', async () => {
    const data = await owner();
    const barberId = (await data.createBarber({ fullName: 'Lina Ferme', shortName: 'Lina', weekdays: [0, 1, 2, 3, 4, 5, 6], serviceIds: [CLASSIQUE] })).id;
    const date = futureDate(40);
    const closed = await data.addSalonClosure({ startsOn: date, endsOn: date, reason: 'Congé' });
    expect(closed.closures?.map((item) => item.startsOn)).toEqual([date]);
    expect(await data.getSlots({ barberId, serviceId: CLASSIQUE, date })).toEqual([]);
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(
      data.createBooking({ serviceId: CLASSIQUE, barberId, date, startMinute: 600, paymentMethod: 'sur_place', redeemReward: false }),
    ).rejects.toThrow(CLOSURE_MESSAGES.closed);
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const opened = await data.removeSalonClosure(closed.closures![0].id);
    expect(opened.closures ?? []).toEqual([]);
    const slots = await data.getSlots({ barberId, serviceId: CLASSIQUE, date });
    expect(slots.some((slot) => slot.available)).toBe(true);
    const audit = await data.listAudit();
    expect(audit.some((entry) => entry.action === 'salon_fermeture')).toBe(true);
    expect(audit.some((entry) => entry.action === 'salon_fermeture_retrait')).toBe(true);
  });

  it('avertit si un rendez-vous tombe dans la période, puis force sans l’annuler', async () => {
    const data = await owner();
    const barberId = (await data.createBarber({ fullName: 'Lina Vacances', shortName: 'Lina', weekdays: [0, 1, 2, 3, 4, 5, 6], serviceIds: [CLASSIQUE] })).id;
    const start = futureDate(50);
    const end = addDaysIso(start, 2);
    const booking = await book(data, barberId, start, 600);
    await expect(data.addSalonClosure({ startsOn: start, endsOn: end, reason: 'Vacances' })).rejects.toThrow(
      new RegExp(`tombent pendant la fermeture \\(1\\).*${booking.id}`),
    );
    const salon = await data.addSalonClosure({ startsOn: start, endsOn: end, reason: 'Vacances', force: true });
    expect(salon.closures).toHaveLength(1);
    expect((await data.getBooking(booking.id)).status).toBe('confirme');
    expect(await data.getSlots({ barberId, serviceId: CLASSIQUE, date: end })).toEqual([]);
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    expect(await data.getSlots({ barberId, serviceId: CLASSIQUE, date: end, exceptBookingId: booking.id })).toEqual([]);
    await expect(data.rescheduleMyBooking({ bookingId: booking.id, date: end, startMinute: 720 })).rejects.toThrow(CLOSURE_MESSAGES.closed);
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await expect(data.addSalonClosure({ startsOn: end, endsOn: end, reason: 'Double' })).rejects.toThrow(CLOSURE_MESSAGES.overlap);
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    await expect(data.addSalonClosure({ startsOn: addDaysIso(end, 3), endsOn: addDaysIso(end, 3), reason: '' })).rejects.toThrow(/Accès refusé/);
  });

  it('ne confond pas un créneau bloqué avec une fermeture du salon', async () => {
    const data = await owner();
    const barberId = (await data.createBarber({ fullName: 'Lina Pause', shortName: 'Lina', weekdays: [0, 1, 2, 3, 4, 5, 6], serviceIds: [CLASSIQUE] })).id;
    const date = futureDate(60);
    await data.blockSlot({ barberId, date, startMinute: 600, endMinute: 660, reason: 'Pause' });
    expect((await data.getSalon()).closures ?? []).toEqual([]);
    const slots = await data.getSlots({ barberId, serviceId: CLASSIQUE, date });
    expect(slots.some((slot) => slot.available)).toBe(true);
    expect(slots.find((slot) => slot.startMinute === 600)?.available).toBe(false);
    await expect(data.removeSalonClosure('00000000-0000-4000-8000-000000000099')).rejects.toThrow(CLOSURE_MESSAGES.missing);
    await expect(data.addSalonClosure({ startsOn: '2020-01-02', endsOn: '2020-01-01', reason: '' })).rejects.toThrow(CLOSURE_MESSAGES.order);
  });
});
