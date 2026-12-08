import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import seed from '../data/seed.normalized.json';
import { passkeyRpId } from '../lib/passkey';
import {
  SALON_ADDRESS,
  SALON_CITY,
  SALON_DOMAIN,
  SALON_NAME,
  SALON_PHONE,
  SALON_PRIVACY_EMAIL,
  salonAuthCallbackUrl,
  salonCityConfirmed,
  salonContactEmail,
  salonContactFrom,
  salonDomainConfirmed,
  salonPendingNote,
  salonProfileCaption,
  salonStaffEmail,
} from './salonIdentity';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('identité du salon', () => {
  it('fixe la ville confirmée et garde le domaine à confirmer', () => {
    const source = read('./salonIdentity.ts');
    expect(source).not.toContain('TODO à confirmer : ville');
    expect(source).toContain('TODO à confirmer : domaine du site');
    expect(salonCityConfirmed).toBe(true);
    expect(salonDomainConfirmed).toBe(false);
    expect(SALON_ADDRESS).toBe('8812, rue Hochelaga');
    expect(SALON_CITY).toBe('Montréal (Québec) H1L 2M9');
    expect(salonPendingNote()).toBe('Le domaine du site est à confirmer.');
    expect(salonProfileCaption()).toBe(`${SALON_NAME} · Montréal · prix en dollars canadiens`);
    expect(SALON_DOMAIN).toBe('lenanometre.ca');
    expect(salonAuthCallbackUrl()).toBe(`https://${SALON_DOMAIN}/auth/callback`);
    expect(salonContactEmail()).toBe(salonStaffEmail('karim'));
    expect(source).not.toContain('Saint-Vallier');
    expect(source).not.toContain('G1K 1K8');
    expect(SALON_PRIVACY_EMAIL).toBe('carpananometre@gmail.com');
    expect(SALON_PRIVACY_EMAIL).not.toBe(salonContactEmail());
  });

  it('aligne le catalogue, les liens et l’écran sur les mêmes constantes', () => {
    expect(seed.salon).toMatchObject({
      name: SALON_NAME,
      address: SALON_ADDRESS,
      city: SALON_CITY,
      phone: SALON_PHONE,
    });
    expect(seed.users.find((user) => user.role === 'proprietaire')?.email).toBe(salonContactEmail());
    expect(seed.users.find((user) => user.fullName === 'Julien Morel')?.email).toBe(salonStaffEmail('julien.morel'));

    const catalogue = read('../../supabase/seed.catalogue.sql');
    expect(catalogue).toContain('TODO à confirmer');
    expect(catalogue).toContain(SALON_ADDRESS);
    expect(catalogue).toContain(SALON_CITY);
    expect(catalogue).toContain(SALON_PHONE);

    const generator = read('../../scripts/generate_seed.py');
    expect(generator).toContain('salonIdentity.ts');
    expect(generator).not.toContain(SALON_CITY);

    const app = JSON.parse(read('../../app.json')) as {
      expo: {
        ios: { associatedDomains: string[] };
        android: { intentFilters: { data?: { host?: string } | { host?: string }[] }[] };
      };
    };
    expect(app.expo.ios.associatedDomains).toEqual([`applinks:${SALON_DOMAIN}`, `webcredentials:${SALON_DOMAIN}`]);
    const hosts = app.expo.android.intentFilters.flatMap((filter) => {
      const data = filter.data;
      if (!data) {
        return [];
      }
      return Array.isArray(data) ? data.map((item) => item.host) : [data.host];
    });
    expect(hosts).toContain(SALON_DOMAIN);
    expect(read('../../supabase/config.toml')).toContain(salonAuthCallbackUrl());
    expect(passkeyRpId).toBe(SALON_DOMAIN);

    const migration = read('../../supabase/migrations/20261208120900_adresse_salon_montreal.sql');
    expect(migration.toLowerCase()).not.toMatch(/\bdrop\b/);
    expect(migration).toMatch(/update\s+public\.salon_settings/i);
    expect(migration).toContain(SALON_ADDRESS);
    expect(migration).toContain(SALON_CITY);
    expect(migration).toContain('425, rue Saint-Vallier Ouest');
    expect(migration).toContain('Québec (Québec) G1K 1K8');
  });

  it('prend l’adresse au dépôt et le site au domaine central', () => {
    const contact = salonContactFrom({
      name: SALON_NAME,
      address: '12, rue à confirmer',
      city: 'Ville à confirmer',
      phone: SALON_PHONE,
    });
    expect(contact.address).toBe('12, rue à confirmer');
    expect(contact.city).toBe('Ville à confirmer');
    expect(contact.phone).toBe(SALON_PHONE);
    expect(contact.email).toBe(salonContactEmail());
    expect(contact.site).toBe(`https://${SALON_DOMAIN}`);
    expect(contact.pendingNote).toBe(salonPendingNote());
  });
});
