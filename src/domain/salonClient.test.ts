import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { clientFileKey, normalizeSalonClient } from './salonClient';

const sql = readFileSync(new URL('../../supabase/migrations/20261208120100_ajout_client_salon.sql', import.meta.url), 'utf8');

describe('client ajouté par le salon', () => {
  it('garde le nom et un seul moyen de contact, au format attendu', () => {
    expect(normalizeSalonClient({ name: '  Camille   Roy ', phone: '1 (418) 555-0177', email: '  ' })).toEqual({
      name: 'Camille Roy',
      phone: '418 555-0177',
      email: null,
    });
    expect(normalizeSalonClient({ name: 'Louis Bergeron', email: 'Louis@Exemple.CA' })).toEqual({
      name: 'Louis Bergeron',
      phone: null,
      email: 'louis@exemple.ca',
    });
    expect(normalizeSalonClient({ name: 'Jo', phone: '4185550100', email: 'jo@exemple.ca' })).toEqual({
      name: 'Jo',
      phone: '418 555-0100',
      email: 'jo@exemple.ca',
    });
    expect(normalizeSalonClient({ name: 'A'.repeat(80), phone: '418 555-0101' }).name).toHaveLength(80);
  });

  it('refuse un nom, un contact ou un courriel inutilisable', () => {
    expect(() => normalizeSalonClient({ name: 'A', phone: '418 555-0100' })).toThrow('Indique le nom du client (2 à 80 caractères).');
    expect(() => normalizeSalonClient({ name: 'A'.repeat(81), phone: '418 555-0100' })).toThrow('Indique le nom du client (2 à 80 caractères).');
    expect(() => normalizeSalonClient({ name: 'Camille Roy' })).toThrow('Indique un téléphone ou un courriel.');
    expect(() => normalizeSalonClient({ name: 'Camille Roy', phone: '   ', email: '' })).toThrow('Indique un téléphone ou un courriel.');
    expect(() => normalizeSalonClient({ name: 'Camille Roy', email: 'pas-un-courriel' })).toThrow('Courriel invalide.');
    expect(() => normalizeSalonClient({ name: 'Camille Roy', phone: '12345' })).toThrow('Téléphone invalide');
    expect(() => normalizeSalonClient({ name: 'Camille Roy', phone: '418 555-0100 99' })).toThrow('Téléphone invalide');
  });

  it('aligne la clé de dossier sur la fonction SQL', () => {
    expect(clientFileKey({ salonClientId: 'abc', clientId: 'user', bookingId: 'booking' })).toBe('salon:abc');
    expect(clientFileKey({ clientId: 'user', bookingId: 'booking' })).toBe('user:user');
    expect(clientFileKey({ bookingId: 'booking' })).toBe('guest:booking');
    expect(sql).toContain("when p_salon is not null then 'salon:' || p_salon::text");
    expect(sql).toContain("when p_client is not null then 'user:' || p_client::text");
    expect(sql).toContain("else 'guest:' || p_booking::text");
  });

  it('ferme la table et réserve l’ajout au personnel', () => {
    expect(sql).toContain('enable row level security');
    expect(sql).toContain('force row level security');
    expect(sql).toContain('revoke all on table public.salon_clients from public, anon, authenticated');
    expect(sql).toContain("perform public.assert_staff('clients')");
    expect(sql).toContain('Un client a déjà ce courriel.');
    expect(sql).toContain('grant execute on function public.admin_add_salon_client(text, text, text) to authenticated');
    expect(sql).toContain('grant execute on function public.admin_salon_clients() to authenticated');
    expect(sql).not.toMatch(/grant\s+[^;]*\sto\s+anon\b/);
    expect(sql).not.toMatch(/grant\s+[^;]*\sto\s+public\b/);
    expect(sql).toContain('salon_client_id uuid references public.salon_clients');
    expect(sql).toContain('grant execute on function public.salon_client_readable(uuid) to authenticated');
    expect(sql).toContain('using ((select public.salon_client_readable(id)))');
  });
});
