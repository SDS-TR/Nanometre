import { describe, expect, it } from 'vitest';
import { demoRebaseDays, periodBounds, rebaseIso, SALON_ADDRESS, SALON_CITY, SALON_NAME, SALON_PHONE, weekdayOfIso, zonedParts } from '../domain';
import { createLocalRepository } from './localRepository';
import { memoryStore } from './storage';

function nextWeekday(weekday: number): string {
  const [year, month, day] = zonedParts(new Date()).isoDate.split('-').map(Number);
  for (let offset = 3; offset < 20; offset += 1) {
    const iso = new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
    if (weekdayOfIso(iso) === weekday) {
      return iso;
    }
  }
  throw new Error('date introuvable');
}

const BOOKING_DATE = nextWeekday(2);

const JULIEN = '20000000-0000-4000-8000-000000000002';
const KARIM = '20000000-0000-4000-8000-000000000001';

async function repo() {
  const created = createLocalRepository(memoryStore());
  await created.ready;
  return created;
}

describe('droits équipe', () => {
  it('refuse le tableau et les paiements à un coiffeur', async () => {
    const data = await repo();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    await expect(data.getDashboard({ anchor: '2026-10-03', period: 'jour' })).rejects.toThrow('Accès refusé');
    await expect(data.listPayments({ from: '2026-10-01', to: '2026-10-31' })).rejects.toThrow('Accès refusé');
    await expect(data.getAgenda({ date: '2026-10-06', barberId: KARIM })).rejects.toThrow('Accès refusé');
    const day = await data.getDay('2026-10-03');
    expect(day.revenueHtCents).toBeNull();
    const own = await data.getAgenda({ date: '2026-10-06' });
    expect(own.every((entry) => entry.barberId === JULIEN)).toBe(true);
    expect(own.every((entry) => entry.priceLabel == null)).toBe(true);
    const clients = await data.listClients();
    expect(clients.length).toBeGreaterThan(0);
    expect(clients.every((client) => client.points == null && client.spentHtCents == null)).toBe(true);
    expect(clients.every((client) => client.history.every((row) => row.priceLabel == null))).toBe(true);
  });

  it('refuse au coiffeur de modifier les réglages du salon', async () => {
    const data = await repo();
    const before = await data.getSalon();
    expect(before).toMatchObject({
      name: SALON_NAME,
      address: SALON_ADDRESS,
      city: SALON_CITY,
      phone: SALON_PHONE,
      onsiteLatePolicy: 'aucun',
      openMinute: 540,
    });
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    await expect(
      data.updateSalonSettings({ openMinute: 600, closeMinute: 1080, onsiteLatePolicy: 'a_la_prochaine' }),
    ).rejects.toThrow('Accès refusé');
    const after = await data.getSalon();
    expect(after.onsiteLatePolicy).toBe('aucun');
    expect(after.openMinute).toBe(540);
    expect(after.closeMinute).toBe(before.closeMinute);
  });

  it('laisse le propriétaire voir les montants et protège le dernier propriétaire', async () => {
    const data = await repo();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const board = await data.getDashboard({ anchor: '2026-10-03', period: 'jour' });
    expect(board.revenueHtCents).not.toBeNull();
    const karim = (await data.listTeam()).find((member) => member.email === 'karim@lenanometre.ca');
    await expect(data.setMemberActive(karim!.id, false)).rejects.toThrow('Il doit rester au moins un propriétaire actif.');
    await expect(data.setMemberRole(karim!.id, 'coiffeur')).rejects.toThrow('Il doit rester au moins un propriétaire actif.');
  });

  it('valide un code promo avant les taxes et refuse un code épuisé', async () => {
    const data = await repo();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const quote = await data.validatePromo({ code: 'bienvenue10', date: '2026-10-06', subtotalCents: 5500 });
    expect(quote).toEqual({ ok: true, code: 'BIENVENUE10', discountCents: 550 });
    await expect(data.validatePromo({ code: 'ETE20', date: '2026-10-06', subtotalCents: 5500 })).rejects.toThrow(/limite|date/);
  });

  it('crédite la fidélité seulement quand la visite est honorée', async () => {
    const data = await repo();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const before = await data.getLoyalty();
    const booking = (await data.getMyBookings()).find((item) => item.status === 'confirme');
    expect(booking).toBeTruthy();
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    let moved = false;
    for (const start of [540, 600, 660, 720, 780]) {
      try {
        await data.moveBooking({ bookingId: booking!.id, date: '2026-09-15', startMinute: start, now: new Date('2026-09-01T15:00:00Z') });
        moved = true;
        break;
      } catch {
        moved = false;
      }
    }
    expect(moved).toBe(true);
    await data.honorBooking(booking!.id);
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const after = await data.getLoyalty();
    expect(after.points).toBeGreaterThan(before.points);
    expect(after.stamps).toBe((before.stamps + 1) % 10);
  });

  it('n’écrit une notification que si la personne a accepté', async () => {
    const data = await repo();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    expect(await data.listMyNotifications()).toEqual([]);
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const service = (await data.getServices()).find((item) => item.slug === 'coupe-classique');
    const slots = await data.getSlots({ barberId: JULIEN, serviceId: service!.id, date: BOOKING_DATE });
    const freeSlots = slots.filter((slot) => slot.available);
    const gap = service!.durationMinutes;
    const free = freeSlots[0];
    const later = freeSlots.find((slot) => slot.startMinute >= free.startMinute + gap);
    const third = freeSlots.find((slot) => later && slot.startMinute >= later.startMinute + gap);
    expect(third).toBeTruthy();
    await data.createBooking({
      serviceId: service!.id,
      barberId: JULIEN,
      date: BOOKING_DATE,
      startMinute: free.startMinute,
      paymentMethod: 'sur_place',
      redeemReward: false,
      promoCode: 'BIENVENUE10',
    });
    expect(await data.listMyNotifications()).toEqual([]);
    await data.setNotificationOptIn(true);
    await data.createBooking({
      serviceId: service!.id,
      barberId: JULIEN,
      date: BOOKING_DATE,
      startMinute: later!.startMinute,
      paymentMethod: 'sur_place',
      redeemReward: false,
    });
    const mine = await data.listMyNotifications();
    expect(mine.map((item) => item.kind)).toContain('confirmation');
    expect(mine.map((item) => item.kind)).toContain('rappel_24h');
    expect(mine.map((item) => item.kind)).toContain('rappel_2h');
    expect(mine[0]?.path).toContain('/rendez-vous?booking=');
    await data.signOut();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    expect(await data.listMyNotifications()).toEqual([]);
    await data.setNotificationOptIn(true);
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await data.createBooking({
      serviceId: service!.id,
      barberId: JULIEN,
      date: BOOKING_DATE,
      startMinute: third!.startMinute,
      paymentMethod: 'sur_place',
      redeemReward: false,
    });
    await data.signOut();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    const barberNotes = await data.listMyNotifications();
    expect(barberNotes.some((item) => item.title === 'Nouveau rendez-vous')).toBe(true);
  });

  it('réserve l’historique et la note de paiement au propriétaire', async () => {
    const data = await repo();
    const bookingId = '64a403d8-51a4-5132-9fcf-f3ac76ab2f47';
    const honoredId = '5eb0c07e-cb0b-533f-b257-531615bc549c';
    const anchor = rebaseIso('2026-10-06', demoRebaseDays(zonedParts(new Date()).isoDate));
    const range = periodBounds(anchor, 'mois');
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(data.listPayments(range)).rejects.toThrow('Accès refusé');
    await expect(data.recordOnsitePayment({ bookingId, tender: 'especes', amountCents: 6324 })).rejects.toThrow('Accès refusé');
    await data.signOut();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    await expect(data.listPayments(range)).rejects.toThrow('Accès refusé');
    await expect(data.recordOnsitePayment({ bookingId, tender: 'carte', amountCents: 6324 })).rejects.toThrow('Accès refusé');
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const before = await data.listPayments(range);
    const line = before.find((item) => item.bookingId === bookingId);
    expect(line).toMatchObject({ status: 'a_encaisser', bookingStatus: 'confirme', method: 'sur_place', tender: null, amountCents: 6324 });
    await expect(data.recordOnsitePayment({ bookingId, tender: 'carte', amountCents: 100 })).rejects.toThrow('Le montant doit être celui du rendez-vous.');
    await data.recordOnsitePayment({ bookingId, tender: 'especes', amountCents: 6324 });
    const after = await data.listPayments(range);
    expect(after.find((item) => item.bookingId === bookingId)).toMatchObject({
      status: 'paye',
      tender: 'especes',
      amountCents: 6324,
    });
    await expect(data.recordOnsitePayment({ bookingId, tender: 'carte', amountCents: 6324 })).rejects.toThrow('Ce paiement est déjà noté.');
    try {
      await data.honorBooking(honoredId);
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/pas encore commencé/);
      let moved = false;
      for (const start of [540, 600, 660, 720, 780]) {
        try {
          await data.moveBooking({ bookingId: honoredId, date: '2026-09-15', startMinute: start, now: new Date('2026-09-01T15:00:00Z') });
          moved = true;
          break;
        } catch {
          moved = false;
        }
      }
      expect(moved).toBe(true);
      await data.honorBooking(honoredId);
    }
    const honored = (await data.listPayments({ from: '2026-09-01', to: '2026-12-31' })).find((item) => item.bookingId === honoredId);
    expect(honored).toMatchObject({ status: 'a_encaisser', bookingStatus: 'honore', tender: null });
    const journal = await data.listAudit();
    expect(journal.some((entry) => entry.action === 'paiement_salon' && entry.detail.includes('Espèces'))).toBe(true);
  });
});
