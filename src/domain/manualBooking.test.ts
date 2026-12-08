import { describe, expect, it } from 'vitest';
import { assertManualSlot, manualClientName } from './manualBooking';

const slot = {
  date: '2026-12-16',
  startMinute: 600,
  durationMinutes: 30,
  openMinute: 540,
  closeMinute: 1140,
  openWeekdays: [0, 1, 2, 3, 4, 5, 6],
  salonOpen: true,
  eligible: true,
  busy: [] as { start: number; end: number }[],
  blocked: [] as { start: number; end: number }[],
  now: new Date('2026-12-01T15:00:00Z'),
};

describe('rendez-vous ajouté à la main', () => {
  it('nettoie le nom d’un client sans compte', () => {
    expect(manualClientName('  Marc   Tremblay ')).toBe('Marc Tremblay');
    expect(() => manualClientName(' A ')).toThrow('Indique le nom du client (2 à 80 caractères).');
    expect(() => manualClientName('')).toThrow('Indique le nom du client (2 à 80 caractères).');
  });

  it('refuse un créneau pris, bloqué, fermé ou hors horaires', () => {
    expect(() => assertManualSlot({ ...slot, busy: [{ start: 590, end: 620 }] })).toThrow('Ce créneau a déjà un rendez-vous.');
    expect(() => assertManualSlot({ ...slot, blocked: [{ start: 600, end: 630 }] })).toThrow('Ce créneau est bloqué.');
    expect(() => assertManualSlot({ ...slot, salonOpen: false })).toThrow('Le salon est fermé ce jour-là.');
    expect(() => assertManualSlot({ ...slot, startMinute: 1125 })).toThrow('Ce créneau est hors des heures d’ouverture.');
    expect(() => assertManualSlot(slot)).not.toThrow();
  });
});
