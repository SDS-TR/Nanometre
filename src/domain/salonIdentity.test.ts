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
  it('garde la ville et le domaine à confirmer, sans autre valeur', () => {
    const source = read('./salonIdentity.ts');
    expect(source).toContain('TODO à confirmer : ville du salon');
    expect(source).toContain('TODO à confirmer : domaine du site');
    expect(salonCityConfirmed).toBe(false);
    expect(salonDomainConfirmed).toBe(false);
    expect(salonPendingNote()).toBe('La ville et le domaine du site sont à confirmer.');
    expect(salonProfileCaption()).toBe(`${SALON_NAME} · prix en dollars canadiens`);
    expect(SALON_CITY.length).toBeGreaterThan(0);
    expect(SALON_DOMAIN.length).toBeGreaterThan(0);
    expect(salonAuthCallbackUrl()).toBe(`https://${SALON_DOMAIN}/auth/callback`);
    expect(salonContactEmail()).toBe(salonStaffEmail('karim'));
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
