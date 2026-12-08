import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { assertMovableSlot } from './moveSlot';
import { assertClientReschedule, clientMayReschedule } from './reschedule';

const HOUR = 60 * 60 * 1000;
const now = new Date('2027-03-01T15:00:00.000Z');
const in48h = new Date(now.getTime() + 48 * HOUR);
const in24h = new Date(now.getTime() + 24 * HOUR);
const in23h = new Date(now.getTime() + 23 * HOUR);

const openSlot = {
  date: '2027-03-16',
  startMinute: 10 * 60,
  durationMinutes: 30,
  openMinute: 9 * 60,
  closeMinute: 19 * 60,
  openWeekdays: [2, 3, 4, 5, 6],
  salonOpen: true,
  eligible: true,
  busy: [] as { start: number; end: number }[],
  blocked: [] as { start: number; end: number }[],
  now,
};

describe('modification d’un rendez-vous par le client', () => {
  it('autorise un rendez-vous confirmé à 24 h pile, et refuse le reste', () => {
    expect(clientMayReschedule({ status: 'confirme', startsAt: in48h, now })).toBe(true);
    expect(clientMayReschedule({ status: 'confirme', startsAt: in24h, now })).toBe(true);
    expect(clientMayReschedule({ status: 'confirme', startsAt: in23h, now })).toBe(false);
    expect(clientMayReschedule({ status: 'annule', startsAt: in48h, now })).toBe(false);
    expect(clientMayReschedule({ status: 'annule_tardif', startsAt: in48h, now })).toBe(false);
    expect(clientMayReschedule({ status: 'honore', startsAt: in48h, now })).toBe(false);
    expect(clientMayReschedule({ status: 'en_attente_paiement', startsAt: in48h, now })).toBe(false);
  });

  it('refuse un rendez-vous trop proche, ou une nouvelle heure à moins de 24 h', () => {
    expect(() => assertClientReschedule({ status: 'confirme', startsAt: in23h, now })).toThrow('Ce rendez-vous ne peut plus être modifié.');
    expect(() => assertClientReschedule({ status: 'honore', startsAt: in48h, now })).toThrow('Ce rendez-vous ne peut pas être déplacé.');
    expect(() => assertClientReschedule({ status: 'confirme', startsAt: in48h, now, nextStartsAt: in23h })).toThrow(
      'Choisis un créneau à 24 h ou plus.',
    );
    expect(() => assertClientReschedule({ status: 'confirme', startsAt: in48h, now, nextStartsAt: in24h })).not.toThrow();
  });

  it('refuse un créneau pris, bloqué ou hors des heures', () => {
    expect(() => assertMovableSlot({ ...openSlot, busy: [{ start: 10 * 60, end: 10 * 60 + 30 }] })).toThrow('Ce créneau n’est pas libre.');
    expect(() => assertMovableSlot({ ...openSlot, blocked: [{ start: 9 * 60 + 30, end: 11 * 60 }] })).toThrow('Ce créneau n’est pas libre.');
    expect(() => assertMovableSlot({ ...openSlot, startMinute: 18 * 60 + 45 })).toThrow('Ce créneau est hors des heures d’ouverture.');
    expect(() => assertMovableSlot({ ...openSlot, salonOpen: false })).toThrow('Le salon est fermé ce jour-là.');
  });

  it('réserve la fonction au client authentifié, sans l’ouvrir à anon', () => {
    const sql = readFileSync(new URL('../../supabase/migrations/20261208120500_client_reschedule.sql', import.meta.url), 'utf8');
    expect(sql).toContain('client_id = auth.uid()');
    expect(sql).toContain('revoke all on function public.client_reschedule(uuid, date, integer) from public, anon');
    expect(sql).toContain('grant execute on function public.client_reschedule(uuid, date, integer) to authenticated');
    expect(sql).not.toContain('grant execute on function public.client_reschedule(uuid, date, integer) to anon');
    expect(sql).toContain("interval '24 hours'");
    expect(sql).toContain('Ce créneau n’est pas libre.');
    expect(sql).toContain('Ce créneau est hors des heures d’ouverture.');
  });
});
