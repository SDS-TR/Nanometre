import { readFileSync } from 'node:fs';
import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it, vi } from 'vitest';
import { createLocalRepository } from '../data/localRepository';
import { createSupabaseRepository } from '../data/supabaseRepository';
import { memoryStore } from '../data/storage';
import {
  SALON_ADDRESS,
  SALON_CITY,
  SALON_NAME,
  SALON_PRIVACY_EMAIL,
  salonCityConfirmed,
  salonContactEmail,
  salonDomainConfirmed,
  salonPendingNote,
} from './salonIdentity';
import {
  EXPLICATION_SUPPRESSION,
  INDICATION_CONFIRMATION,
  MESSAGE_DEMANDE_IMPOSSIBLE,
  MESSAGE_DEMANDE_NOTEE,
  MESSAGE_DEMANDE_SANS_COURRIEL,
  SUITE_DANS_L_APP,
  envoyerDemandeSuppression,
  erreurAffichee,
  preparerDemandeSuppression,
} from './suppressionCompte';

vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async () => null,
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}));

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

function clientSupabase(rpc: (name: string, args: { p_email: string }) => Promise<{ error: { message: string } | null }>) {
  return {
    rpc,
    auth: {
      getSession: async () => ({ data: { session: null } }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
  } as unknown as SupabaseClient;
}

describe('coordonnées du salon', () => {
  it('prend le responsable dans salonIdentity, sans second fichier de coordonnées', () => {
    const source = read('./salonIdentity.ts');
    expect(SALON_PRIVACY_EMAIL).toBe('carpananometre@gmail.com');
    expect(SALON_PRIVACY_EMAIL).not.toBe(salonContactEmail());
    expect(SALON_NAME).toBe('Le Nanomètre');
    expect(SALON_ADDRESS).toBe('8812, rue Hochelaga');
    expect(SALON_CITY).toBe('Montréal (Québec) H1L 2M9');
    expect(salonCityConfirmed).toBe(true);
    expect(salonDomainConfirmed).toBe(false);
    expect(salonPendingNote()).toBe('Le domaine du site est à confirmer.');
    expect(source).not.toContain('TODO à confirmer : ville');
    expect(source).toContain('TODO à confirmer : domaine du site');
    expect(() => read('./coordonneesSalon.ts')).toThrow();
  });
});

describe('écran de suppression', () => {
  const textes = [EXPLICATION_SUPPRESSION, INDICATION_CONFIRMATION, MESSAGE_DEMANDE_NOTEE, SUITE_DANS_L_APP].join('\n');

  it('explique l’action irréversible sans inventer la ville ni le domaine', () => {
    expect(EXPLICATION_SUPPRESSION).not.toMatch(/Apple/);
    expect(EXPLICATION_SUPPRESSION).not.toMatch(/exigent cette voie/);
    expect(EXPLICATION_SUPPRESSION).toMatch(/Google Play demande cette page/);
    expect(EXPLICATION_SUPPRESSION).toMatch(/Loi 25 te permet de joindre le responsable/);
    expect(textes).toMatch(/irréversible/);
    expect(textes).toMatch(/SUPPRIMER/);
    expect(textes).toMatch(/30 jours/);
    expect(textes).toMatch(/six ans/);
    expect(textes).toMatch(/24 mois/);
    expect(textes).not.toMatch(/Montréal|Québec|Hochelaga|Saint-Vallier|lenanometre/);
  });

  it('prépare un mailto vers le responsable, après confirmation', () => {
    const refus = preparerDemandeSuppression({ email: 'alex.gagnon@exemple.ca', confirmation: 'supprimer' });
    expect(refus).toEqual({ ok: false, champ: 'confirmation', message: 'Écris SUPPRIMER pour confirmer.' });

    const prepared = preparerDemandeSuppression({
      email: '  alex.gagnon@exemple.ca  ',
      confirmation: ' SUPPRIMER ',
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) {
      return;
    }
    expect(prepared.email).toBe('alex.gagnon@exemple.ca');
    expect(prepared.mailto.startsWith(`mailto:${SALON_PRIVACY_EMAIL}?`)).toBe(true);
    expect(prepared.mailto).toContain(encodeURIComponent('Suppression de compte'));
    expect(decodeURIComponent(prepared.mailto)).toContain('Courriel du compte : alex.gagnon@exemple.ca');
    expect(prepared.mailto).not.toContain('karim@');
    expect(prepared.mailto).not.toContain('lenanometre.ca');
    expect(prepared.mailto).not.toContain('lenanometre.com');
  });

  it('refuse un courriel illisible avant d’ouvrir le courriel', async () => {
    const ouvrir = vi.fn(async () => undefined);
    const demander = vi.fn(async () => undefined);
    const result = await envoyerDemandeSuppression(
      { email: 'pas-un-courriel', confirmation: 'SUPPRIMER' },
      { demander, ouvrirCourriel: ouvrir },
    );
    expect(result).toEqual({ ok: false, champ: 'courriel', message: 'Courriel invalide.' });
    expect(demander).not.toHaveBeenCalled();
    expect(ouvrir).not.toHaveBeenCalled();
  });

  it('masque une erreur d’envoi inconnue et garde les messages prévus', () => {
    expect(erreurAffichee({ ok: false, champ: 'envoi', message: 'duplicate key value violates unique constraint' })).toBe(
      MESSAGE_DEMANDE_IMPOSSIBLE,
    );
    expect(erreurAffichee({ ok: false, champ: 'envoi', message: 'Courriel invalide.' })).toBe('Courriel invalide.');
    expect(erreurAffichee({ ok: false, champ: 'confirmation', message: 'Écris SUPPRIMER pour confirmer.' })).toBe(
      'Écris SUPPRIMER pour confirmer.',
    );
  });

  it('branche l’écran sur ces textes, le lien et la demande existante', () => {
    const screen = read('../../app/suppression.tsx');
    expect(screen).toContain('SALON_PRIVACY_EMAIL');
    expect(screen).toContain('SALON_ADDRESS');
    expect(screen).toContain('SALON_CITY');
    expect(screen).toContain('salonPendingNote');
    expect(screen).not.toContain('coordonneesSalon');
    expect(screen).toContain('envoyerDemandeSuppression');
    expect(screen).toContain('requestAccountDeletion');
    expect(screen).toContain('accessibilityRole="link"');
    expect(screen).toContain('accessibilityRole="header"');
    expect(screen).toContain('accessibilityRole="alert"');
    expect(screen).not.toContain('karim@lenanometre.ca');
    expect(screen).not.toMatch(/Montréal|Québec|lenanometre\.(com|ca)/);
  });
});

describe('demande de suppression', () => {
  it('accepte un courriel lisible en mode local et refuse un courriel illisible', async () => {
    const repo = createLocalRepository(memoryStore());
    await repo.ready;
    await expect(repo.requestAccountDeletion('pas-un-courriel')).rejects.toThrow('Courriel invalide.');
    await expect(repo.requestAccountDeletion('a@b')).rejects.toThrow('Courriel invalide.');
    const ouvert: string[] = [];
    const result = await envoyerDemandeSuppression(
      { email: ' Alex.Gagnon@exemple.ca ', confirmation: 'SUPPRIMER' },
      {
        demander: (email) => repo.requestAccountDeletion(email),
        ouvrirCourriel: async (href) => {
          ouvert.push(href);
        },
      },
    );
    expect(result).toEqual({ ok: true, message: MESSAGE_DEMANDE_NOTEE });
    expect(ouvert).toHaveLength(1);
    expect(ouvert[0]).toContain(`mailto:${SALON_PRIVACY_EMAIL}`);
    expect(decodeURIComponent(ouvert[0] ?? '')).toContain('Alex.Gagnon@exemple.ca');
  });

  it('appelle request_account_deletion en mode Supabase et n’ouvre pas le courriel si le serveur refuse', async () => {
    const rpc = vi.fn(async (name: string, args: { p_email: string }) => {
      expect(name).toBe('request_account_deletion');
      if (args.p_email === 'alex.gagnon@exemple.ca') {
        return { error: null };
      }
      return { error: { message: 'Courriel invalide.' } };
    });
    const repo = createSupabaseRepository(clientSupabase(rpc));
    await repo.ready;

    const ouvert: string[] = [];
    const echec = await envoyerDemandeSuppression(
      { email: 'a@b', confirmation: 'SUPPRIMER' },
      {
        demander: (email) => repo.requestAccountDeletion(email),
        ouvrirCourriel: async (href) => {
          ouvert.push(href);
        },
      },
    );
    expect(echec.ok).toBe(false);
    if (!echec.ok) {
      expect(erreurAffichee(echec)).toBe('Courriel invalide.');
    }
    expect(ouvert).toHaveLength(0);
    expect(rpc).not.toHaveBeenCalled();

    const refusServeur = await envoyerDemandeSuppression(
      { email: 'inconnu@exemple.ca', confirmation: 'SUPPRIMER' },
      {
        demander: () => repo.requestAccountDeletion('brouillon'),
        ouvrirCourriel: async (href) => {
          ouvert.push(href);
        },
      },
    );
    expect(refusServeur).toEqual({ ok: false, champ: 'envoi', message: 'Courriel invalide.' });
    expect(rpc).toHaveBeenCalledWith('request_account_deletion', { p_email: 'brouillon' });
    expect(ouvert).toHaveLength(0);

    const ok = await envoyerDemandeSuppression(
      { email: 'alex.gagnon@exemple.ca', confirmation: 'SUPPRIMER' },
      {
        demander: (email) => repo.requestAccountDeletion(email),
        ouvrirCourriel: async (href) => {
          ouvert.push(href);
        },
      },
    );
    expect(ok).toEqual({ ok: true, message: MESSAGE_DEMANDE_NOTEE });
    expect(rpc).toHaveBeenLastCalledWith('request_account_deletion', { p_email: 'alex.gagnon@exemple.ca' });
    expect(ouvert).toHaveLength(1);
  });

  it('note la demande même si l’application de courriel ne s’ouvre pas', async () => {
    const demander = vi.fn(async () => undefined);
    const result = await envoyerDemandeSuppression(
      { email: 'alex.gagnon@exemple.ca', confirmation: 'SUPPRIMER' },
      {
        demander,
        ouvrirCourriel: async () => {
          throw new Error('no mail app');
        },
      },
    );
    expect(demander).toHaveBeenCalledWith('alex.gagnon@exemple.ca');
    expect(result).toEqual({ ok: true, message: MESSAGE_DEMANDE_SANS_COURRIEL });
  });
});
