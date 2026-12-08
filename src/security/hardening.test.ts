import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { accessLevel, planTeamInvite } from '../../supabase/functions/invite-team-member/logic';
import { createLocalRepository } from '../data/localRepository';
import { decryptSession, encryptSession } from '../data/sessionCrypto';
import { memoryStore } from '../data/storage';
import { SALON_DOMAIN, scopeBarber } from '../domain';
import { demoLoginPrefill } from '../lib/demoAuth';
import { passkeyPhases, passkeyRpId, passkeysAvailable } from '../lib/passkey';
import { cronAuthorized } from '../lib/payments';
import { maskClientName } from '../lib/privacy';
import { assertRuntimeConfig } from '../lib/productionConfig';
import { safeNext } from '../lib/safeNext';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const hardening = read('../../supabase/migrations/20261001160100_security_hardening.sql');
const dispatch = read('../../supabase/functions/dispatch-notifications/index.ts');
const deletion = read('../../supabase/functions/delete-account/index.ts');
const repo = read('../data/supabaseRepository.ts');
const seed = read('../../supabase/seed.sql');
const hosted = read('../../scripts/seed-hosted.mjs');

describe('durcissement', () => {
  it('ferme la confirmation de paiement au client', () => {
    expect(hardening).toContain('drop function if exists public.confirm_online_payment(uuid)');
    expect(hardening).toContain("if auth.role() is distinct from 'service_role'");
    expect(hardening).toContain("lower(p_currency) <> 'cad'");
    expect(hardening).toContain('revoke all on function public.confirm_online_payment(uuid, text, int, text) from public, anon, authenticated');
    expect(hardening).toContain('grant execute on function public.confirm_online_payment(uuid, text, int, text) to service_role');
    expect(hardening).not.toContain('grant execute on function public.confirm_online_payment(uuid, text, int, text) to authenticated');
    expect(repo).not.toContain('confirm_online_payment');
    expect(repo).not.toContain('process-refund');
    expect(repo).not.toContain('abandon-checkout');
    expect(deletion).not.toContain('refunds.create');
    expect(deletion).toContain('prepare_account_deletion');
    expect(deletion).toContain('anonymize_client');
  });

  it('retire enqueue et validate_promo du rôle anon', () => {
    expect(hardening).toContain('revoke all on function public.enqueue_booking_notifications(uuid, text, text, text) from public, anon, authenticated');
    expect(hardening).toContain('revoke all on function public.trg_booking_notifications() from public, anon, authenticated');
    expect(read('../../supabase/migrations/20261001170000_security_followup.sql')).toContain(
      'alter default privileges for role postgres revoke execute on functions from public',
    );
    expect(hardening).toContain('revoke all on function public.validate_promo(text, date, int) from public, anon');
    expect(hardening).toContain('grant execute on function public.validate_promo(text, date, int) to authenticated');
    expect(hardening).toContain('revoke all on function public.anonymize_client(uuid) from public, anon, authenticated');
    expect(hardening).toContain('grant execute on function public.anonymize_client(uuid) to service_role');
  });

  it('masque les failles SQL et ne rembourse plus depuis le compte', () => {
    expect(deletion).not.toContain('pending_refund_jobs');
    expect(deletion).not.toContain('SECRET_KEY');
    expect(read('../../supabase/migrations/20261207120000_retrait_paiement_en_ligne.sql')).toContain('salonRefundCents');
    expect(hardening).toContain("'remboursement_en_cours'");
    expect(hardening).toContain('coiffeur_requires_barber');
    expect(hardening).toContain('if v_mine is null');
    expect(hardening).toContain("coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2'");
    expect(hardening).toContain('Vérification renforcée requise');
    expect(hardening).toContain("left(split_part(btrim(r.client_name), ' ', 2), 1)");
    expect(hardening).toContain('promo_redemptions');
    expect(hardening).toContain("b.status <> 'en_attente_paiement' or b.promo_code is not null");
    expect(hardening).toContain('Tu as déjà trois rendez-vous à venir.');
    expect(hardening).toContain("interval '15 minutes'");
    expect(hardening).toContain('Ce téléphone est déjà lié à un autre compte.');
    expect(hardening).toContain('clear_my_push_tokens');
    expect(hardening).toContain("status = 'en_attente_paiement'");
    expect(hardening).toContain('Annule d’abord le paiement en cours.');
    expect(hardening).toContain('guest:');
    expect(hardening).toContain("interval '24 months'");
  });

  it('vérifie le cron, l’idempotence et l’import npm', () => {
    expect(dispatch).toContain('CRON_SECRET');
    expect(dispatch).toContain('EXPO_ACCESS_TOKEN');
    expect(dispatch).toContain("npm:@supabase/supabase-js@2.117.2");
    expect(dispatch).not.toContain('esm.sh');
    expect(dispatch).toContain('DeviceNotRegistered');
    expect(cronAuthorized('Bearer secret-secret-secret', 'secret-secret-secret')).toBe(true);
    expect(cronAuthorized('Bearer anon', 'secret-secret-secret')).toBe(false);
    expect(cronAuthorized('Bearer short', 'short')).toBe(false);
    expect(read('../../supabase/functions/purge-notes/index.ts')).toContain('CRON_SECRET');
    expect(deletion).toContain("from '../_shared/serve.ts'");
  });

  it('garde les comptes de démo hors de la base hébergée', () => {
    expect(seed).not.toContain('nanometre');
    expect(seed).not.toContain('auth.users');
    expect(seed).not.toContain('11111111-1111-4111-8111-111111111111');
    expect(hosted).toContain('seed.catalogue.sql');
    expect(hosted).toContain('process.exit(1)');
    expect(hosted).not.toContain('seed.demo.sql');
    expect(demoLoginPrefill('local', true).password).toBe('nanometre');
    expect(demoLoginPrefill('local', false)).toEqual({ email: '', password: '' });
    expect(demoLoginPrefill('supabase', true)).toEqual({ email: '', password: '' });
  });

  it('borne la redirection, le périmètre et les passkeys', () => {
    expect(safeNext('/reserver/paiement')).toBe('/reserver/paiement');
    expect(safeNext('https://example.test')).toBe('/');
    expect(safeNext('//example.test')).toBe('/');
    expect(safeNext('lenanometre://admin')).toBe('/');
    expect(() => scopeBarber('coiffeur', null, null)).toThrow('Accès refusé');
    expect(() => planTeamInvite({ fullName: 'Noah', email: 'noah@exemple.ca', role: 'coiffeur', barberId: null })).toThrow(
      'Choisis la chaise de ce coiffeur.',
    );
    expect(passkeysAvailable).toBe(false);
    expect(passkeyRpId).toBe(SALON_DOMAIN);
    expect(passkeyPhases).toEqual(['A', 'B', 'C']);
    expect(maskClientName('Alex Gagnon')).toBe('Alex G.');
    const token = ['e30', btoa(JSON.stringify({ aal: 'aal2' })), 'sig'].join('.');
    expect(accessLevel(`Bearer ${token}`)).toBe('aal2');
    expect(accessLevel('Bearer e30.eyJhbGciOiJub25lIn0.sig')).toBe('aal1');
  });

  it('chiffre la session et refuse une prod incomplète', async () => {
    const key = new Uint8Array(32).fill(7);
    const cipher = await encryptSession(key, '{"access_token":"secret"}');
    expect(cipher).not.toContain('secret');
    expect(await decryptSession(key, cipher)).toBe('{"access_token":"secret"}');
    // N-5 : on inverse un bit (XOR 0x01), donc l’octet change toujours, quelle que soit sa valeur.
    const flipHexByte = (value: string, at: number) =>
      `${value.slice(0, at)}${(parseInt(value.slice(at, at + 2), 16) ^ 0x01).toString(16).padStart(2, '0')}${value.slice(at + 2)}`;
    expect(flipHexByte('00ff00', 2)).toBe('00fe00');
    expect(flipHexByte('0000', 0)).toBe('0100');
    const ivTampered = flipHexByte(cipher, 20);
    const bodyTampered = flipHexByte(cipher, cipher.indexOf('.') + 1);
    const tagTampered = flipHexByte(cipher, cipher.length - 2);
    for (const tampered of [ivTampered, bodyTampered, tagTampered]) {
      expect(tampered).not.toBe(cipher);
      expect(tampered).toHaveLength(cipher.length);
      await expect(decryptSession(key, tampered)).rejects.toThrow();
    }
    expect(() => assertRuntimeConfig({ dev: false, source: undefined, url: '', key: '' })).toThrow('Configuration de production incomplète.');
    expect(() => assertRuntimeConfig({ dev: false, source: 'supabase', url: '', key: '' })).toThrow('Configuration de production incomplète.');
    expect(() => assertRuntimeConfig({ dev: false, source: 'local', url: '', key: '' })).not.toThrow();
    expect(() => assertRuntimeConfig({ dev: true, source: 'local', url: '', key: '' })).not.toThrow();
    expect(deletion).not.toContain('../../../src/');
    expect(dispatch).toContain('../_shared/payments.ts');
    expect(read('../../supabase/functions/invite-team-member/index.ts')).not.toContain('../../../src/');
  });

  it('anonymise un client et protège le dernier propriétaire', async () => {
    const data = createLocalRepository(memoryStore());
    await data.ready;
    await data.signIn('karim@lenanometre.ca', 'nanometre');
    await expect(data.deleteAccount('SUPPRIMER')).rejects.toThrow('Il doit rester au moins un propriétaire actif.');
    await data.signOut();
    await data.signIn('alex.gagnon@exemple.ca', 'nanometre');
    await expect(data.deleteAccount('non')).rejects.toThrow('Écris SUPPRIMER pour confirmer.');
    await data.deleteAccount('SUPPRIMER');
    expect(data.getSession()).toBeNull();
    await expect(data.signIn('alex.gagnon@exemple.ca', 'nanometre')).rejects.toThrow('Courriel ou mot de passe incorrect.');
  });
});
