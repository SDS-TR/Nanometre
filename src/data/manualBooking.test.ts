import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { defaultSalonWeek, weekdayOfIso, zonedParts } from '../domain';
import { createLocalRepository } from './localRepository';
import { memoryStore } from './storage';

function nextWeekday(weekday: number): string {
  const [year, month, day] = zonedParts(new Date()).isoDate.split('-').map(Number);
  for (let offset = 3; offset < 21; offset += 1) {
    const iso = new Date(Date.UTC(year, month - 1, day + offset)).toISOString().slice(0, 10);
    if (weekdayOfIso(iso) === weekday) {
      return iso;
    }
  }
  throw new Error('date introuvable');
}

async function repo() {
  const data = createLocalRepository(memoryStore());
  await data.ready;
  return data;
}

async function ownerRepo() {
  const data = await repo();
  await data.signIn('karim@lenanometre.ca', 'nanometre');
  const service = (await data.getServices()).find((item) => item.slug === 'coupe-classique');
  const barber = (await data.getBarbers()).find((item) => item.slug === 'julien-morel');
  if (!service || !barber) {
    throw new Error('catalogue incomplet');
  }
  return { data, serviceId: service.id, barberId: barber.id };
}

async function openSlot(data: Awaited<ReturnType<typeof repo>>, barberId: string, serviceId: string, durationMinutes: number) {
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const date = nextWeekday(weekday);
    const free = (await data.getSlots({ barberId, serviceId, date })).filter((slot) => slot.available);
    const first = free[0]?.startMinute;
    const second = free.find((slot) => first != null && slot.startMinute >= first + durationMinutes)?.startMinute;
    if (first != null && second != null) {
      return { date, first, second };
    }
  }
  throw new Error('aucun créneau libre');
}

describe('ajout manuel depuis l’agenda', () => {
  it('ajoute un rendez-vous à payer au salon et l’inscrit au journal', async () => {
    const data = await repo();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const alex = data.getSession();
    await data.setNotificationOptIn(true);
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const service = (await data.getServices()).find((item) => item.slug === 'coupe-classique');
    const barber = (await data.getBarbers()).find((item) => item.slug === 'julien-morel');
    const { date, first } = await openSlot(data, barber!.id, service!.id, service!.durationMinutes);
    const created = await data.createManualBooking({
      clientId: alex!.id,
      clientName: 'Mauvais nom',
      serviceId: service!.id,
      barberId: barber!.id,
      date,
      startMinute: first,
    });
    const entry = (await data.getAgenda({ date, barberId: barber!.id })).find((item) => item.id === created.id);
    expect(entry).toMatchObject({ title: 'Alex Gagnon', payAtSalon: true, status: 'confirme' });
    const line = (await data.listPayments({ from: date, to: date })).find((item) => item.bookingId === created.id);
    expect(line).toMatchObject({ method: 'sur_place', status: 'a_encaisser', clientName: 'Alex Gagnon' });
    const audit = await data.listAudit();
    expect(audit.some((item) => item.action === 'rendez_vous_manuel' && item.detail.includes('Alex Gagnon') && item.detail.includes('À payer au salon'))).toBe(true);
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    const mine = (await data.getMyBookings()).find((item) => item.id === created.id);
    expect(mine).toMatchObject({
      paymentMethod: 'sur_place',
      paymentStatus: 'a_encaisser',
      status: 'confirme',
      loyaltyRedeemed: false,
      clientName: 'Alex Gagnon',
    });
    expect((await data.listMyNotifications()).some((item) => item.kind === 'confirmation')).toBe(true);
  });

  it('note un client sans compte et refuse un créneau pris, bloqué ou fermé', async () => {
    const { data, serviceId, barberId } = await ownerRepo();
    const service = (await data.getServices()).find((item) => item.id === serviceId);
    const { date, first, second } = await openSlot(data, barberId, serviceId, service?.durationMinutes ?? 30);
    const guest = await data.createManualBooking({
      clientId: null,
      clientName: '  Marc   Tremblay ',
      serviceId,
      barberId,
      date,
      startMinute: first,
    });
    expect((await data.getAgenda({ date, barberId })).find((item) => item.id === guest.id)?.title).toBe('Marc Tremblay');
    await expect(
      data.createManualBooking({
        clientId: null,
        clientName: 'Autre Personne',
        serviceId,
        barberId,
        date,
        startMinute: first,
      }),
    ).rejects.toThrow('Ce créneau a déjà un rendez-vous.');
    await data.blockSlot({ barberId, date, startMinute: second, endMinute: second + (service?.durationMinutes ?? 30), reason: 'Pause' });
    await expect(
      data.createManualBooking({
        clientId: null,
        clientName: 'Autre Personne',
        serviceId,
        barberId,
        date,
        startMinute: second,
      }),
    ).rejects.toThrow('Ce créneau est bloqué.');

    const closed = await repo();
    await closed.signIn('karim@lenanometre.ca', 'nanometre');
    const closedDate = nextWeekday(1);
    const week = defaultSalonWeek().map((day) => (day.weekday === weekdayOfIso(closedDate) ? { ...day, open: false } : day));
    await closed.setSalonHours({ week, force: true });
    await expect(
      closed.createManualBooking({
        clientId: null,
        clientName: 'Marc Tremblay',
        serviceId,
        barberId,
        date: closedDate,
        startMinute: 600,
      }),
    ).rejects.toThrow('Le salon est fermé ce jour-là.');
    const narrow = defaultSalonWeek().map((day) =>
      day.weekday === weekdayOfIso(closedDate) ? { ...day, open: true, openMinute: 600, closeMinute: 615 } : day,
    );
    await closed.setSalonHours({ week: narrow, force: true });
    await expect(
      closed.createManualBooking({
        clientId: null,
        clientName: 'Marc Tremblay',
        serviceId,
        barberId,
        date: closedDate,
        startMinute: 600,
      }),
    ).rejects.toThrow('Ce créneau est hors des heures d’ouverture.');
    expect((await data.listAudit()).filter((item) => item.action === 'rendez_vous_manuel')).toHaveLength(1);
  });

  it('rattache le rendez-vous à une fiche du salon', async () => {
    const { data, serviceId, barberId } = await ownerRepo();
    const file = await data.addSalonClient({ name: '  Camille   Roy ', phone: '418 555-0142' });
    const listed = await data.listSalonClients();
    expect(listed.map((client) => client.id)).toContain(file.id);
    const service = (await data.getServices()).find((item) => item.id === serviceId);
    const { date, first } = await openSlot(data, barberId, serviceId, service?.durationMinutes ?? 30);
    const created = await data.createManualBooking({
      clientId: null,
      salonClientId: file.id,
      clientName: 'Mauvais nom',
      serviceId,
      barberId,
      date,
      startMinute: first,
    });
    const entry = (await data.getAgenda({ date, barberId })).find((item) => item.id === created.id);
    expect(entry).toMatchObject({ title: 'Camille Roy', payAtSalon: true });
    const dossier = (await data.listClients()).find((client) => client.id === `salon:${file.id}`);
    expect(dossier?.name).toBe('Camille Roy');
    await expect(
      data.createManualBooking({
        clientId: '20000000-0000-4000-8000-000000000099',
        salonClientId: file.id,
        clientName: 'Camille Roy',
        serviceId,
        barberId,
        date,
        startMinute: first,
      }),
    ).rejects.toThrow('Choisis un client.');
    await expect(
      data.createManualBooking({
        clientId: null,
        salonClientId: '00000000-0000-4000-8000-000000000099',
        clientName: 'Inconnu',
        serviceId,
        barberId,
        date,
        startMinute: first,
      }),
    ).rejects.toThrow('Profil introuvable.');
  });

  it('réserve l’ajout au propriétaire', async () => {
    const data = await repo();
    await data.signIn('julien.morel@lenanometre.ca', 'nanometre');
    const julien = data.getSession();
    await expect(
      data.createManualBooking({
        clientId: null,
        clientName: 'Marc Tremblay',
        serviceId: 'x',
        barberId: julien!.barberId ?? 'x',
        date: '2026-12-16',
        startMinute: 600,
      }),
    ).rejects.toThrow('Accès refusé');
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(
      data.createManualBooking({
        clientId: null,
        clientName: 'Marc Tremblay',
        serviceId: 'x',
        barberId: 'x',
        date: '2026-12-16',
        startMinute: 600,
      }),
    ).rejects.toThrow('Accès refusé');
    await data.signOut();
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    const service = (await data.getServices()).find((item) => item.slug === 'coupe-classique');
    const barber = (await data.getBarbers()).find((item) => item.slug === 'julien-morel');
    const { date, first } = await openSlot(data, barber!.id, service!.id, service!.durationMinutes);
    await expect(
      data.createManualBooking({
        clientId: julien!.id,
        clientName: 'Julien Morel',
        serviceId: service!.id,
        barberId: barber!.id,
        date,
        startMinute: first,
      }),
    ).rejects.toThrow('Choisis un client.');
    await expect(
      data.createManualBooking({
        clientId: null,
        clientName: 'A',
        serviceId: service!.id,
        barberId: barber!.id,
        date,
        startMinute: first,
      }),
    ).rejects.toThrow('Indique le nom du client (2 à 80 caractères).');
  });
});

describe('migration rendez-vous manuel', () => {
  const sql = readFileSync(new URL('../../supabase/migrations/20261208120300_rendez_vous_manuel.sql', import.meta.url), 'utf8');

  it('contrôle le rôle, le paiement au salon et le journal côté serveur', () => {
    expect(sql).toContain("perform public.assert_owner('bookManual')");
    expect(sql).toContain("'bookManual'");
    expect(sql).toContain("'sur_place'::public.payment_method, 'confirme'::public.booking_status");
    expect(sql).toContain("'a_encaisser'::public.payment_status");
    expect(sql).toContain("'rendez_vous_manuel'");
    expect(sql).toContain('Ce créneau a déjà un rendez-vous.');
    expect(sql).toContain('Ce créneau est bloqué.');
    expect(sql).toContain('Le salon est fermé ce jour-là.');
    expect(sql).toContain('revoke all on function public.admin_create_booking(uuid, uuid, text, uuid, uuid, date, int) from public, anon, authenticated');
    expect(sql).toContain('grant execute on function public.admin_create_booking(uuid, uuid, text, uuid, uuid, date, int) to authenticated');
    expect(sql).toContain('salon_client_id');
    expect(sql).toContain("set search_path = ''");
    expect(sql).not.toContain('p_redeem');
  });
});
