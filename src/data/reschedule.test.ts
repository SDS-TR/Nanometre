import { describe, expect, it } from 'vitest';
import { defaultSalonWeek, zonedDateTime } from '../domain';
import { createLocalRepository } from './localRepository';
import { memoryStore } from './storage';
import type { Repository } from './types';

const JULIEN = '20000000-0000-4000-8000-000000000002';
const DAY = '2027-03-16';
const FAR = new Date('2027-03-01T15:00:00.000Z');

async function asAlex() {
  const data = createLocalRepository(memoryStore());
  await data.ready;
  await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
  return data;
}

async function book(data: Repository, startMinute: number, date = DAY) {
  const service = (await data.getServices()).find((item) => item.slug === 'coupe-classique');
  if (!service) {
    throw new Error('prestation');
  }
  return {
    serviceId: service.id,
    booking: await data.createBooking({
      serviceId: service.id,
      barberId: JULIEN,
      date,
      startMinute,
      paymentMethod: 'sur_place',
      redeemReward: false,
    }),
  };
}

describe('le client modifie son rendez-vous', () => {
  it('déplace le rendez-vous, libère l’ancien créneau et garde le paiement au salon', async () => {
    const data = await asAlex();
    const { serviceId, booking } = await book(data, 10 * 60);
    await data.setNotificationOptIn(true);
    const moved = await data.rescheduleMyBooking({
      bookingId: booking.id,
      date: DAY,
      startMinute: 15 * 60,
      now: FAR,
    });
    expect(moved.startMinute).toBe(15 * 60);
    expect(moved.date).toBe(DAY);
    expect(moved.status).toBe('confirme');
    expect(moved.paymentMethod).toBe('sur_place');
    expect(moved.totalCents).toBe(booking.totalCents);
    const slots = await data.getSlots({ barberId: JULIEN, serviceId, date: DAY });
    expect(slots.find((slot) => slot.startMinute === 10 * 60)?.available).toBe(true);
    expect(slots.find((slot) => slot.startMinute === 15 * 60)?.available).toBe(false);
    const taken = await book(data, 10 * 60);
    expect(taken.booking.id).not.toBe(booking.id);
    expect((await data.listMyNotifications()).some((item) => item.kind === 'changement')).toBe(true);
  });

  it('ignore le rendez-vous du client dans ses créneaux, pas dans ceux d’un autre', async () => {
    const data = await asAlex();
    const { serviceId, booking } = await book(data, 10 * 60);
    const mine = await data.getSlots({ barberId: JULIEN, serviceId, date: DAY, exceptBookingId: booking.id });
    expect(mine.find((slot) => slot.startMinute === 10 * 60)?.available).toBe(true);
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const foreign = await data.getSlots({ barberId: JULIEN, serviceId, date: DAY, exceptBookingId: booking.id });
    expect(foreign.find((slot) => slot.startMinute === 10 * 60)?.available).toBe(false);
  });

  it('refuse le rendez-vous d’un autre, et le déplacement réservé au propriétaire', async () => {
    const data = await asAlex();
    const { booking } = await book(data, 10 * 60);
    await expect(
      data.moveBooking({ bookingId: booking.id, date: '2027-03-17', startMinute: 10 * 60, now: FAR }),
    ).rejects.toThrow('Accès refusé');
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: '2027-03-17', startMinute: 10 * 60, now: FAR }),
    ).rejects.toThrow('Rendez-vous introuvable.');
    await data.signOut();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: '2027-03-17', startMinute: 10 * 60, now: FAR }),
    ).rejects.toThrow('Rendez-vous introuvable.');
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const still = (await data.getMyBookings()).find((item) => item.id === booking.id);
    expect(still?.date).toBe(DAY);
    expect(still?.startMinute).toBe(10 * 60);
  });

  it('refuse un créneau pris, bloqué, fermé ou hors des heures, sans rien écrire', async () => {
    const data = await asAlex();
    const { booking } = await book(data, 10 * 60);
    await book(data, 11 * 60);
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: DAY, startMinute: 11 * 60, now: FAR }),
    ).rejects.toThrow('Ce créneau n’est pas libre.');

    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await data.blockSlot({ barberId: JULIEN, date: DAY, startMinute: 13 * 60, endMinute: 14 * 60, reason: 'Pause' });
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: DAY, startMinute: 13 * 60, now: FAR }),
    ).rejects.toThrow('Ce créneau n’est pas libre.');

    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await data.setSalonHours({
      week: defaultSalonWeek().map((day) =>
        day.weekday === 0 ? { ...day, open: false } : day.weekday === 2 ? { ...day, openMinute: 9 * 60, closeMinute: 12 * 60 } : day,
      ),
      force: true,
    });
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: '2027-03-21', startMinute: 10 * 60, now: FAR }),
    ).rejects.toThrow('Le salon est fermé ce jour-là.');
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: DAY, startMinute: 14 * 60, now: FAR }),
    ).rejects.toThrow('Ce créneau est hors des heures d’ouverture.');
    const still = (await data.getMyBookings()).find((item) => item.id === booking.id);
    expect(still?.date).toBe(DAY);
    expect(still?.startMinute).toBe(10 * 60);
  });

  it('respecte le délai de 24 h, et 24 h pile reste permis', async () => {
    const data = await asAlex();
    const { booking } = await book(data, 10 * 60);
    const starts = zonedDateTime(DAY, 10 * 60);
    await expect(
      data.rescheduleMyBooking({
        bookingId: booking.id,
        date: '2027-03-17',
        startMinute: 10 * 60,
        now: new Date(starts.getTime() - 3 * 60 * 60 * 1000),
      }),
    ).rejects.toThrow('Ce rendez-vous ne peut plus être modifié.');
    const clock = zonedDateTime('2027-03-01', 10 * 60);
    await expect(
      data.rescheduleMyBooking({ bookingId: booking.id, date: '2027-03-02', startMinute: 9 * 60, now: clock }),
    ).rejects.toThrow('Choisis un créneau à 24 h ou plus.');
    const exact = await data.rescheduleMyBooking({ bookingId: booking.id, date: '2027-03-02', startMinute: 10 * 60, now: clock });
    expect(exact.date).toBe('2027-03-02');
    expect(exact.startMinute).toBe(10 * 60);
    expect((await data.getMyBookings()).find((item) => item.id === booking.id)?.date).toBe('2027-03-02');
  });
});
