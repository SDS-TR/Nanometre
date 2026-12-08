import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { zonedParts } from '../domain/zonedTime';
import { resolveTestDatabase } from './databaseGuard';

const databaseUrl = resolveTestDatabase() ?? undefined;
const root = path.resolve(import.meta.dirname, '../..');
const clientId = '11111111-1111-4111-8111-111111111111';
const ownerId = '22222222-2222-4222-8222-222222222222';
const inviteeId = '44444444-4444-4444-8444-444444444444';
const barberId = '20000000-0000-4000-8000-000000000002';
const serviceId = '30000000-0000-4000-8000-000000000001';

type Claims = { sub?: string; aal?: string };

describe.skipIf(!databaseUrl)('politiques et RPC sur Postgres', () => {
  const pool = new pg.Pool({ connectionString: databaseUrl });

  beforeAll(async () => {
    const psql = (file: string) => {
      execFileSync('psql', [databaseUrl!, '-v', 'ON_ERROR_STOP=1', '-f', file], { stdio: 'pipe' });
    };
    execFileSync(
      'psql',
      [databaseUrl!, '-v', 'ON_ERROR_STOP=1', '-c', 'drop schema if exists public cascade; create schema public; drop schema if exists auth cascade;'],
      { stdio: 'pipe' },
    );
    psql(path.join(root, 'supabase/tests/bootstrap.sql'));
    const migrations = readdirSync(path.join(root, 'supabase/migrations'))
      .filter((name) => name.endsWith('.sql'))
      .sort();
    for (const name of migrations) {
      psql(path.join(root, 'supabase/migrations', name));
    }
    await pool.query(
      `insert into public.salon_settings (id, name, tagline, address, city, gst_number, qst_number, phone, onsite_late_policy)
       values (1, 'Le Nanomètre', 'Barbier', '8812, rue Hochelaga', 'Montréal (Québec) H1L 2M9', '123456789 RT0001', '1234567890 TQ0001', '418 555-0199', 'a_la_prochaine')`,
    );
    await pool.query(
      `insert into public.barbers (id, slug, full_name, short_name, specialty, bio, years, photo_path, sort_order)
       values ($1, 'julien-morel', 'Julien Morel', 'Julien', 'Coupe', 'Bio', 6, 'julien-morel', 2)`,
      [barberId],
    );
    await pool.query(
      `insert into public.services (id, slug, name, description, duration_minutes, price_cents, photo_path, sort_order)
       values ($1, 'coupe-classique', 'Coupe classique', 'Ciseaux', 30, 3500, 'coupe-classique', 1)`,
      [serviceId],
    );
    await insertUser(pool, clientId, 'alex.gagnon@exemple.ca', 'Alex Gagnon', 'client', null);
    await insertUser(pool, ownerId, 'karim@lenanometre.ca', 'Karim B.', 'proprietaire', barberId);
    await insertUser(pool, inviteeId, 'invite@exemple.ca', 'Invité', 'client', null);
    await pool.query(`update public.profiles set active = false, invited_at = now(), barber_id = null where id = $1`, [inviteeId]);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('retire la confirmation de paiement en ligne et ferme les fonctions d’admin à anon', async () => {
    const gone = await pool.query(
      `select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'confirm_online_payment'`,
    );
    expect(gone.rows[0].n).toBe(0);
    for (const name of ['admin_cancel(uuid)', 'admin_dashboard(date, text)', 'admin_team()', 'apply_promo(uuid, text)', 'set_push_token(text)', 'enqueue_booking_notifications(uuid, text, text, text)']) {
      const allowed = await pool.query(`select has_function_privilege('anon', $1, 'execute') as ok`, [`public.${name}`]);
      expect(allowed.rows[0].ok).toBe(false);
    }
  });

  it('ne laisse à anon que le catalogue et la demande de suppression', async () => {
    const { rows } = await pool.query<{ proname: string }>(
      `select p.proname
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')
       order by 1`,
    );
    expect(rows.map((row) => row.proname)).toEqual([
      'list_slots',
      'request_account_deletion',
      'salon_public',
      'visible_barbers',
      'visible_reviews',
      'visible_services',
    ]);
    await pool.query(`create or replace function public.later_probe() returns int language sql as $$ select 1 $$`);
    const created = await pool.query(`select has_function_privilege('anon', 'public.later_probe()', 'execute') as ok`);
    expect(created.rows[0].ok).toBe(false);
  });

  it('laisse un client lire son profil et empêche un propriétaire aal1 de changer un rôle', async () => {
    const visible = await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
      client.query(`select id from public.profiles where id = $1`, [clientId]),
    );
    expect(visible.rows).toHaveLength(1);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
        client.query(`update public.profiles set role = 'proprietaire' where id = $1`, [clientId]),
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
        client.query(`select public.admin_set_role($1::uuid, 'coiffeur')`, [clientId]),
      ),
    ).rejects.toThrow(/Vérification renforcée requise/);
  });

  it('refuse l’annulation d’un rendez-vous payé sans aal2 et ne prélève pas la carte', async () => {
    const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    await pool.query(`delete from public.bookings where id = $1`, [bookingId]);
    await insertBooking(pool, { id: bookingId, clientId, method: 'en_ligne', status: 'confirme', pay: 'paye', total: 6324, price: 5500, offsetHours: 3 });
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
        client.query(`select public.admin_cancel($1::uuid)`, [bookingId]),
      ),
    ).rejects.toThrow(/Vérification renforcée requise/);
    await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query(`select public.admin_cancel($1::uuid)`, [bookingId]),
    );
    const row = await pool.query<{ status: string; pay: string; fee: number; owing: number }>(
      `select b.status::text as status, p.status::text as pay, p.fee_cents as fee, b.fee_owing_cents as owing
       from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
      [bookingId],
    );
    expect(row.rows[0]).toEqual({ status: 'annule', pay: 'paye', fee: 0, owing: 0 });
  });

  it('réactive une invitation une seule fois', async () => {
    await pool.query(`update auth.users set last_sign_in_at = now() where id = $1`, [inviteeId]);
    const first = await pool.query<{ active: boolean; invited_at: string | null }>(
      `select active, invited_at from public.profiles where id = $1`,
      [inviteeId],
    );
    expect(first.rows[0].active).toBe(true);
    expect(first.rows[0].invited_at).toBeNull();
    await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query(`select public.admin_set_active($1::uuid, false)`, [inviteeId]),
    );
    await pool.query(`update auth.users set last_sign_in_at = now() + interval '1 minute' where id = $1`, [inviteeId]);
    const second = await pool.query<{ active: boolean; invited_at: string | null }>(
      `select active, invited_at from public.profiles where id = $1`,
      [inviteeId],
    );
    expect(second.rows[0].active).toBe(false);
    expect(second.rows[0].invited_at).toBeNull();
  });

  it('bloque les codes promo après trente tentatives enregistrées', async () => {
    await pool.query(`delete from public.promo_attempts where user_id = $1`, [clientId]);
    let last: { ok?: boolean; error?: string } = {};
    await withRole(pool, 'authenticated', { sub: clientId }, async (client) => {
      for (let index = 0; index < 40; index += 1) {
        const result = await client.query(`select public.validate_promo('INCONNU', '2026-10-06', 5500) as quote`);
        last = result.rows[0].quote;
      }
    });
    const count = await pool.query(`select count(*)::int as n from public.promo_attempts where user_id = $1`, [clientId]);
    expect(count.rows[0].n).toBe(40);
    expect(last.ok).toBe(false);
    expect(last.error).toMatch(/Trop de tentatives/);
  });

  it('retient les frais d’une annulation tardive sur place', async () => {
    const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    await pool.query(`delete from public.bookings where id = $1`, [bookingId]);
    await insertBooking(pool, { id: bookingId, clientId, method: 'sur_place', status: 'confirme', pay: 'a_encaisser', total: 4024, price: 3500, offsetHours: 5 });
    await withRole(pool, 'authenticated', { sub: clientId }, (client) => client.query(`select public.cancel_booking($1::uuid)`, [bookingId]));
    const row = await pool.query(`select fee_owing_cents from public.bookings where id = $1`, [bookingId]);
    expect(row.rows[0].fee_owing_cents).toBe(1750);
  });

  it('ne laisse abandonner un paiement en attente qu’à son client', async () => {
    const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    await pool.query(`delete from public.bookings where id = $1`, [bookingId]);
    await insertBooking(pool, {
      id: bookingId,
      clientId,
      method: 'en_ligne',
      status: 'en_attente_paiement',
      pay: 'en_attente',
      total: 4024,
      price: 3500,
      offsetHours: 7,
    });
    await withRole(pool, 'authenticated', { sub: ownerId }, (client) =>
      client.query(`select public.abandon_checkout($1::uuid)`, [bookingId]),
    );
    const kept = await pool.query<{ status: string }>(`select status::text as status from public.bookings where id = $1`, [bookingId]);
    expect(kept.rows[0].status).toBe('en_attente_paiement');
    await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
      client.query(`select public.abandon_checkout($1::uuid)`, [bookingId]),
    );
    const gone = await pool.query<{ n: number }>(`select count(*)::int as n from public.bookings where id = $1`, [bookingId]);
    expect(gone.rows[0].n).toBe(0);
  });

  it('ne laisse noter qu’une visite honorée, une seule fois, et seulement la sienne', async () => {
    const honored = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa31';
    const direct = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa32';
    const upcoming = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa33';
    const foreign = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa34';
    const padded = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa35';
    for (const id of [honored, direct, upcoming, foreign, padded]) {
      await pool.query(`delete from public.bookings where id = $1`, [id]);
    }
    await insertBooking(pool, { id: honored, clientId, method: 'sur_place', status: 'honore', pay: 'paye', total: 4024, price: 3500, offsetHours: -80 });
    await insertBooking(pool, { id: direct, clientId, method: 'sur_place', status: 'honore', pay: 'paye', total: 4024, price: 3500, offsetHours: -100 });
    await insertBooking(pool, { id: upcoming, clientId, method: 'sur_place', status: 'confirme', pay: 'a_encaisser', total: 4024, price: 3500, offsetHours: 40 });
    await insertBooking(pool, { id: foreign, clientId: ownerId, method: 'sur_place', status: 'honore', pay: 'paye', total: 4024, price: 3500, offsetHours: -120 });
    await insertBooking(pool, { id: padded, clientId, method: 'sur_place', status: 'honore', pay: 'paye', total: 4024, price: 3500, offsetHours: -140 });

    const privileges = await pool.query<{ ins: boolean; sel: boolean; upd: boolean; anon: boolean }>(
      `select
         has_table_privilege('authenticated', 'public.reviews', 'INSERT') as ins,
         has_table_privilege('authenticated', 'public.reviews', 'SELECT') as sel,
         has_table_privilege('authenticated', 'public.reviews', 'UPDATE') as upd,
         has_table_privilege('anon', 'public.reviews', 'INSERT') as anon`,
    );
    expect(privileges.rows[0]).toEqual({ ins: true, sel: false, upd: false, anon: false });
    const anonCall = await pool.query<{ ok: boolean }>(
      `select has_function_privilege('anon', 'public.submit_review(uuid, int, text)', 'execute') as ok`,
    );
    expect(anonCall.rows[0].ok).toBe(false);

    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 5, 'Trop tôt')`, [upcoming]),
      ),
    ).rejects.toThrow(/coupe honorée/);
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 5, 'Pas le mien')`, [foreign]),
      ),
    ).rejects.toThrow(/coupe honorée/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 4, 'Pas le mien')`, [honored]),
      ),
    ).rejects.toThrow(/coupe honorée/);
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 0, 'Note')`, [honored]),
      ),
    ).rejects.toThrow(/entre 1 et 5/);
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 5, $2)`, [honored, 'a'.repeat(601)]),
      ),
    ).rejects.toThrow(/600 caractères/);

    const created = await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
      client.query<{ id: string }>(`select public.submit_review($1::uuid, 5, '  Très bien  ') as id`, [honored]),
    );
    const reviewId = created.rows[0].id;
    const stored = await pool.query<{ body: string; status: string; client_id: string }>(
      `select body, status::text as status, client_id from public.reviews where id = $1`,
      [reviewId],
    );
    expect(stored.rows[0]).toEqual({ body: 'Très bien', status: 'en_attente', client_id: clientId });
    const mine = await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
      client.query<{ data: { id: string; reviewed: boolean; reviewStars: number | null }[] }>(`select public.my_bookings() as data`),
    );
    expect(mine.rows[0].data.find((booking) => booking?.id === honored)).toMatchObject({ reviewed: true, reviewStars: 5 });
    expect(mine.rows[0].data.find((booking) => booking?.id === upcoming)).toMatchObject({ reviewed: false, reviewStars: null });
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 4, 'Encore')`, [honored]),
      ),
    ).rejects.toThrow(/déjà noté/);

    const hidden = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { id: string }[] }>(`select public.visible_reviews($1::uuid) as data`, [barberId]),
    );
    expect(hidden.rows[0].data.some((review) => review.id === reviewId)).toBe(false);
    const staff = await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
      client.query<{ data: { id: string; status: string; stars: number }[] }>(`select public.admin_reviews() as data`),
    );
    expect(staff.rows[0].data.find((review) => review.id === reviewId)).toMatchObject({ status: 'en_attente', stars: 5 });

    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(
          `insert into public.reviews (booking_id, client_id, barber_id, service_id, client_name, stars, body, status)
           values ($1, $2, $3, $4, 'Alex Gagnon', 5, 'Publié trop tôt', 'publie')`,
          [direct, clientId, barberId, serviceId],
        ),
      ),
    ).rejects.toThrow(/row-level security|politique/i);
    await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
      client.query(
        `insert into public.reviews (booking_id, client_id, barber_id, service_id, client_name, stars, body, status)
         values ($1, $2, $3, $4, 'Alex Gagnon', 4, $5, 'en_attente')`,
        [direct, clientId, barberId, serviceId, `${' '.repeat(80)}Depuis la table${' '.repeat(80)}`],
      ),
    );
    const trimmed = await pool.query<{ body: string; n: number }>(
      `select body, char_length(body)::int as n from public.reviews where booking_id = $1`,
      [direct],
    );
    expect(trimmed.rows[0]).toEqual({ body: 'Depuis la table', n: 'Depuis la table'.length });
    let paddedStored = false;
    try {
      await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(
          `insert into public.reviews (booking_id, client_id, barber_id, service_id, client_name, stars, body, status)
           values ($1, $2, $3, $4, 'Alex Gagnon', 4, $5, 'en_attente')`,
          [padded, clientId, barberId, serviceId, `${' '.repeat(4000)}Court${' '.repeat(4000)}`],
        ),
      );
      paddedStored = true;
    } catch (error) {
      expect(String(error)).toMatch(/600 caractères|row-level security|politique/i);
    }
    const inflated = await pool.query<{ body: string | null; n: number }>(
      `select max(body) as body, coalesce(max(char_length(body)), 0)::int as n from public.reviews where booking_id = $1`,
      [padded],
    );
    expect(inflated.rows[0].n).toBeLessThanOrEqual(600);
    if (paddedStored) {
      expect(inflated.rows[0].body).toBe('Court');
    }
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.submit_review($1::uuid, 3, 'Déjà inséré')`, [direct]),
      ),
    ).rejects.toThrow(/déjà noté/);
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`update public.reviews set status = 'publie' where booking_id = $1`, [direct]),
      ),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withRole(pool, 'anon', {}, (client) =>
        client.query(
          `insert into public.reviews (booking_id, client_id, barber_id, service_id, client_name, stars, body, status)
           values ($1, $2, $3, $4, 'Alex Gagnon', 5, 'Anonyme', 'en_attente')`,
          [foreign, clientId, barberId, serviceId],
        ),
      ),
    ).rejects.toThrow(/permission denied/i);

    await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query(`select public.admin_moderate_review($1::uuid, 'publie')`, [reviewId]),
    );
    const visible = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { id: string; status: string; clientName: string }[] }>(`select public.visible_reviews($1::uuid) as data`, [barberId]),
    );
    expect(visible.rows[0].data.find((review) => review.id === reviewId)).toMatchObject({
      status: 'publie',
      clientName: 'Alex G.',
    });
    await pool.query(`delete from public.reviews where booking_id = any($1::uuid[])`, [[honored, direct, upcoming, foreign, padded]]);
  });

  it('laisse un ancien paiement en ligne à régler au salon', async () => {
    const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa8';
    await pool.query(`delete from public.bookings where id = $1`, [bookingId]);
    await insertBooking(pool, {
      id: bookingId,
      clientId,
      method: 'en_ligne',
      status: 'confirme',
      pay: 'paye',
      total: 6324,
      price: 5500,
      offsetHours: 30,
    });
    await withRole(pool, 'authenticated', { sub: clientId }, (client) => client.query(`select public.cancel_booking($1::uuid)`, [bookingId]));
    const row = await pool.query<{ status: string; pay: string; refunded: number }>(
      `select b.status::text as status, p.status::text as pay, p.refunded_cents as refunded
       from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
      [bookingId],
    );
    expect(row.rows[0]).toEqual({ status: 'annule', pay: 'paye', refunded: 0 });
    const audit = await pool.query<{ detail: { salonRefundCents: number } }>(
      `select detail from public.audit_log where entity_id = $1 and action = 'cancellation' order by created_at desc limit 1`,
      [bookingId],
    );
    expect(audit.rows[0].detail.salonRefundCents).toBe(6324);
  });

  it('laisse postgres purger les notes et n’annonce pas un panier expiré', async () => {
    await pool.query('select public.purge_client_notes()');
    const bookingId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4';
    await pool.query(`delete from public.bookings where id = $1`, [bookingId]);
    await insertBooking(pool, {
      id: bookingId,
      clientId,
      method: 'en_ligne',
      status: 'en_attente_paiement',
      pay: 'en_attente',
      total: 4024,
      price: 3500,
      createdAt: new Date(Date.now() - 20 * 60 * 1000).toISOString(),
      offsetHours: 9,
    });
    await pool.query(
      `insert into public.notification_prefs (user_id, enabled) values ($1, true) on conflict (user_id) do update set enabled = true`,
      [clientId],
    );
    await withRole(pool, 'service_role', {}, (db) => db.query(`select public.expire_stale_checkouts()`));
    const notes = await pool.query(
      `select count(*)::int as n from public.notification_jobs where booking_id = $1 and kind = 'annulation'`,
      [bookingId],
    );
    expect(notes.rows[0].n).toBe(0);
  });

  it('plafonne les demandes de suppression anonymes et prévient le propriétaire', async () => {
    await withRole(pool, 'anon', {}, async (client) => {
      for (let index = 0; index < 4; index += 1) {
        await client.query(`select public.request_account_deletion($1)`, ['alex.gagnon@exemple.ca']);
      }
      for (let index = 0; index < 25; index += 1) {
        await client.query(`select public.request_account_deletion($1)`, [`visiteur${index}@exemple.ca`]);
      }
    });
    const requests = await pool.query(`select count(*)::int as n from public.deletion_requests`);
    expect(requests.rows[0].n).toBe(20);
    const same = await pool.query(`select count(*)::int as n from public.deletion_requests where email = 'alex.gagnon@exemple.ca'`);
    expect(same.rows[0].n).toBe(3);
    const notices = await pool.query(
      `select count(*)::int as n from public.notification_jobs where kind = 'suppression_compte' and user_id = $1`,
      [ownerId],
    );
    expect(notices.rows[0].n).toBe(20);
  });

  it('exige aal2 pour le tableau de bord', async () => {
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
        client.query(`select public.admin_dashboard(current_date, 'jour')`),
      ),
    ).rejects.toThrow(/Vérification renforcée requise/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(`select public.admin_clients()`)),
    ).rejects.toThrow(/Vérification renforcée requise/);
    for (const sql of [
      `select public.admin_move('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7'::uuid, current_date, 600)`,
      `select public.admin_block('20000000-0000-4000-8000-000000000002'::uuid, current_date, 600, 60, 'pause')`,
      `select public.admin_barber_setup()`,
      `select public.admin_moderate_review('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa7'::uuid, 'masque')`,
    ]) {
      await expect(
        withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(sql)),
      ).rejects.toThrow(/Vérification renforcée requise/);
    }
    const dashboard = await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query(`select public.admin_dashboard(current_date, 'jour') as data`),
    );
    expect(dashboard.rows[0].data).toBeTruthy();
  });

  it('ferme les nouvelles tables à anon et garde le RLS sur les tables existantes', async () => {
    await pool.query(`drop table if exists public.privilege_probe`);
    const open = await pool.query(
      `select c.relname
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`,
    );
    expect(open.rows).toEqual([]);
    await pool.query(`create table public.privilege_probe (id int)`);
    const priv = await pool.query(`select has_table_privilege('anon', 'public.privilege_probe', 'SELECT') as ok`);
    expect(priv.rows[0].ok).toBe(false);
    await pool.query(`drop table public.privilege_probe`);
    const salon = await pool.query(`select public.salon_public() as data`);
    expect(salon.rows[0].data[0].taxNumbersPlaceholder).toBe(true);
  });

  it('admin_move refuse un jour fermé et une heure hors grille sans rien écrire', async () => {
    const id = '55555555-5555-4555-8555-555555555555';
    await pool.query(`insert into public.barber_services (barber_id, service_id) values ($1, $2) on conflict do nothing`, [barberId, serviceId]);
    for (const weekday of [2, 3, 4, 5, 6]) {
      await pool.query(
        `insert into public.schedules (barber_id, weekday, start_minute, end_minute)
         values ($1, $2, 540, 1140)
         on conflict (barber_id, weekday) do nothing`,
        [barberId, weekday],
      );
    }
    await insertBooking(pool, {
      id,
      clientId,
      method: 'sur_place',
      status: 'confirme',
      pay: 'a_encaisser',
      total: 4024,
      price: 3500,
      offsetHours: 72,
    });
    const before = await pool.query<{ starts_at: Date }>(`select starts_at from public.bookings where id = $1`, [id]);
    // Le lundi est ouvert par défaut : le propriétaire le ferme d’abord dans les horaires du salon.
    await pool.query(`update public.salon_hours set is_open = false where weekday = 1`);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_move($1::uuid, $2::date, 540)`, [id, upcoming(1)]),
      ),
    ).rejects.toThrow(/fermé/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_move($1::uuid, $2::date, 7)`, [id, upcoming(3)]),
      ),
    ).rejects.toThrow(/invalide|heures/);
    const after = await pool.query<{ starts_at: Date }>(`select starts_at from public.bookings where id = $1`, [id]);
    expect(after.rows[0].starts_at.toISOString()).toBe(before.rows[0].starts_at.toISOString());
    await pool.query(`update public.salon_hours set is_open = true, open_minute = 0, close_minute = 1440 where weekday = 1`);
  });

  it('ajoute un rendez-vous au salon et refuse un créneau pris, bloqué ou fermé', async () => {
    const coiffeurId = '33333333-3333-4333-8333-333333333333';
    const testBarber = '20000000-0000-4000-8000-000000000099';
    const day = upcoming(4);
    const createdIds: string[] = [];
    await pool.query(
      `insert into public.barbers (id, slug, full_name, short_name, specialty, bio, years, photo_path, sort_order)
       values ($1, 'manuel-test', 'Manuel Test', 'Manuel', 'Coupe', 'Bio', 1, 'manuel', 99)
       on conflict (id) do nothing`,
      [testBarber],
    );
    const existing = await pool.query(`select id from public.profiles where id = $1`, [coiffeurId]);
    if (existing.rowCount === 0) {
      await insertUser(pool, coiffeurId, 'julien.manuel@lenanometre.ca', 'Julien Morel', 'coiffeur', testBarber);
    }
    await pool.query(`update public.barbers set active = true where id = $1`, [barberId]);
    await pool.query(`update public.services set active = true where id = $1`, [serviceId]);
    await pool.query(`insert into public.barber_services (barber_id, service_id) values ($1, $2) on conflict do nothing`, [barberId, serviceId]);
    for (const weekday of [0, 1, 2, 3, 4, 5, 6]) {
      await pool.query(
        `insert into public.schedules (barber_id, weekday, start_minute, end_minute)
         values ($1, $2, 540, 1140)
         on conflict (barber_id, weekday) do nothing`,
        [barberId, weekday],
      );
    }
    const savedHours = await pool.query<{ is_open: boolean; open_minute: number; close_minute: number }>(
      `select is_open, open_minute, close_minute from public.salon_hours where weekday = 4`,
    );
    await pool.query(`update public.salon_hours set is_open = true, open_minute = 0, close_minute = 1440 where weekday = 4`);
    const call = (sql: string, params: unknown[], aal: 'aal1' | 'aal2' = 'aal2', sub = ownerId) =>
      withRole(pool, 'authenticated', { sub, aal }, (client) => client.query(sql, params));
    const create = `select public.admin_create_booking($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6::date, $7) as id`;
    try {
      await expect(call(create, [clientId, null, 'Alex', serviceId, barberId, day, 900], 'aal2', clientId)).rejects.toThrow(/Accès refusé/);
      await expect(call(create, [clientId, null, 'Alex', serviceId, barberId, day, 900], 'aal2', coiffeurId)).rejects.toThrow(/Accès refusé/);
      await expect(call(create, [clientId, null, 'Alex', serviceId, barberId, day, 900], 'aal1')).rejects.toThrow(/Vérification renforcée requise/);
      await expect(call(create, [coiffeurId, null, 'Julien', serviceId, barberId, day, 900])).rejects.toThrow(/Choisis un client/);
      await expect(call(create, [null, null, 'A', serviceId, barberId, day, 900])).rejects.toThrow(/nom du client/);

      const anon = await pool.query(
        `select has_function_privilege('anon', 'public.admin_create_booking(uuid, uuid, text, uuid, uuid, date, integer)', 'execute') as ok`,
      );
      expect(anon.rows[0].ok).toBe(false);
      const staff = await pool.query(
        `select has_function_privilege('authenticated', 'public.admin_create_booking(uuid, uuid, text, uuid, uuid, date, integer)', 'execute') as ok`,
      );
      expect(staff.rows[0].ok).toBe(true);

      const created = await call(create, [clientId, null, 'Mauvais nom', serviceId, barberId, day, 900]);
      createdIds.push(created.rows[0].id);
      const row = await pool.query<{
        id: string;
        client_name: string;
        method: string;
        status: string;
        pay: string;
        loyalty: boolean;
      }>(
        `select b.id, b.client_name, b.payment_method::text as method, b.status::text as status, p.status::text as pay, b.loyalty_redeemed as loyalty
         from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
        [created.rows[0].id],
      );
      expect(row.rows[0]).toMatchObject({
        client_name: 'Alex Gagnon',
        method: 'sur_place',
        status: 'confirme',
        pay: 'a_encaisser',
        loyalty: false,
      });
      const logged = await pool.query(
        `select detail->>'client' as client, detail->>'paiement' as paiement from public.audit_log where action = 'rendez_vous_manuel' and entity_id = $1`,
        [created.rows[0].id],
      );
      expect(logged.rows[0]).toEqual({ client: 'Alex Gagnon', paiement: 'sur_place' });
      await expect(call(create, [null, null, '  Sam   Roy ', serviceId, barberId, day, 900])).rejects.toThrow(/déjà un rendez-vous/);

      const guest = await call(create, [null, null, '  Sam   Roy ', serviceId, barberId, day, 960]);
      createdIds.push(guest.rows[0].id);
      const guestRow = await pool.query<{ client_name: string; client_id: string | null }>(
        `select client_name, client_id from public.bookings where id = $1`,
        [guest.rows[0].id],
      );
      expect(guestRow.rows[0]).toEqual({ client_name: 'Sam Roy', client_id: null });

      const fiche = await call(`select public.admin_add_salon_client($1, $2, $3) as data`, ['Camille Roy', '418 555-0142', null]);
      const salonId = (fiche.rows[0].data as { id: string }).id;
      await expect(call(create, [clientId, salonId, 'Camille Roy', serviceId, barberId, day, 990])).rejects.toThrow(/Choisis un client/);
      const linked = await call(create, [null, salonId, 'Mauvais nom', serviceId, barberId, day, 990]);
      createdIds.push(linked.rows[0].id);
      const linkedRow = await pool.query<{ client_name: string; client_id: string | null; salon_client_id: string }>(
        `select client_name, client_id, salon_client_id from public.bookings where id = $1`,
        [linked.rows[0].id],
      );
      expect(linkedRow.rows[0]).toEqual({ client_name: 'Camille Roy', client_id: null, salon_client_id: salonId });
      await expect(
        call(create, [null, '99999999-9999-4999-8999-999999999999', 'Inconnu', serviceId, barberId, day, 1080]),
      ).rejects.toThrow(/introuvable/);

      await pool.query(
        `insert into public.blocked_slots (barber_id, starts_at, ends_at, reason)
         values ($1, ($2::date::timestamp + make_interval(mins => 1020)) at time zone 'America/Toronto',
                 ($2::date::timestamp + make_interval(mins => 1080)) at time zone 'America/Toronto', 'Pause')`,
        [barberId, day],
      );
      await expect(call(create, [null, null, 'Lucie Poirier', serviceId, barberId, day, 1020])).rejects.toThrow(/bloqué/);

      await pool.query(`update public.salon_hours set is_open = false where weekday = 1`);
      await expect(call(create, [null, null, 'Lucie Poirier', serviceId, barberId, upcoming(1), 900])).rejects.toThrow(/fermé/);
    } finally {
      await pool.query(`update public.salon_hours set is_open = true, open_minute = 0, close_minute = 1440 where weekday = 1`);
      const hours = savedHours.rows[0];
      if (hours) {
        await pool.query(`update public.salon_hours set is_open = $1, open_minute = $2, close_minute = $3 where weekday = 4`, [
          hours.is_open,
          hours.open_minute,
          hours.close_minute,
        ]);
      }
      await pool.query(
        `delete from public.blocked_slots where barber_id = $1 and reason = 'Pause' and (starts_at at time zone 'America/Toronto')::date = $2::date`,
        [barberId, day],
      );
      if (createdIds.length > 0) {
        await pool.query(`delete from public.notification_jobs where booking_id = any($1::uuid[])`, [createdIds]);
        await pool.query(`delete from public.bookings where id = any($1::uuid[])`, [createdIds]);
      }
      await pool.query(`delete from public.salon_clients where full_name = 'Camille Roy'`);
      await pool.query(`delete from auth.users where id = $1`, [coiffeurId]);
      await pool.query(`delete from public.barbers where id = $1`, [testBarber]);
    }
  });

  it('refuse un prix nul et un pourcentage hors limites, et garde le compteur promo', async () => {
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_update_service($1::uuid, 0)`, [serviceId]),
      ),
    ).rejects.toThrow(/Tarif invalide/);
    const price = await pool.query<{ price_cents: number }>(`select price_cents from public.services where id = $1`, [serviceId]);
    expect(price.rows[0].price_cents).toBe(3500);
    await pool.query(
      `insert into public.promo_codes (code, discount_type, value, starts_on, ends_on, usage_limit, usage_count)
       values ('ETE20', 'percent', 20, '2026-07-01', '2026-08-31', 30, 30)
       on conflict (code) do update set usage_count = 30, usage_limit = 30`,
    );
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_save_promo($1::jsonb)`, [
          JSON.stringify({
            code: 'ETE20',
            discountType: 'percent',
            value: 150,
            startsOn: '2026-07-01',
            endsOn: '2026-12-31',
            usageLimit: null,
            usageCount: 0,
            active: true,
          }),
        ]),
      ),
    ).rejects.toThrow(/100/);
    const kept = await pool.query<{ usage_count: number; value: string }>(`select usage_count, value from public.promo_codes where code = 'ETE20'`);
    expect(kept.rows[0].usage_count).toBe(30);
    expect(Number(kept.rows[0].value)).toBe(20);
  });

  it('confirme au salon même si l’appel demande le paiement en ligne, et refuse congé ou coiffeur inactif', async () => {
    await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
    await pool.query(`delete from public.promo_attempts where user_id = $1`, [clientId]);
    await pool.query(`delete from public.promo_redemptions where client_id = $1`, [clientId]);
    await pool.query(`delete from public.payments where booking_id in (select id from public.bookings where client_id = $1)`, [clientId]);
    await pool.query(`delete from public.bookings where client_id = $1`, [clientId]);
    await pool.query(`insert into public.barber_services (barber_id, service_id) values ($1, $2) on conflict do nothing`, [barberId, serviceId]);
    for (const weekday of [2, 3, 4, 5, 6]) {
      await pool.query(
        `insert into public.schedules (barber_id, weekday, start_minute, end_minute)
         values ($1, $2, 540, 1140)
         on conflict (barber_id, weekday) do nothing`,
        [barberId, weekday],
      );
    }
    const book = (date: string, method: 'sur_place' | 'en_ligne', promo: string | null) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) =>
        client.query<{ data: { ok: boolean; id?: string; totalCents?: number; error?: string } }>(
          `select public.create_booking($1::uuid, $2::uuid, $3::date, 660, $4::public.payment_method, false, $5) as data`,
          [serviceId, barberId, date, method, promo],
        ),
      );

    // Dates relatives au jour réel : create_booking refuse un créneau passé selon now() côté Postgres.
    const friday = upcoming(5);
    const wednesday = upcoming(3);
    const promoFrom = addDays(torontoToday(), -1);
    const promoTo = addDays(torontoToday(), 90);
    const onsite = await book(friday, 'sur_place', null);
    expect(onsite.rows[0].data.ok).toBe(true);
    expect(onsite.rows[0].data.totalCents).toBe(4024);
    const onsiteRow = await pool.query<{ status: string; pay: string }>(
      `select b.status::text as status, p.status::text as pay
       from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
      [onsite.rows[0].data.id],
    );
    expect(onsiteRow.rows[0]).toEqual({ status: 'confirme', pay: 'a_encaisser' });

    const online = await book(wednesday, 'en_ligne', null);
    expect(online.rows[0].data.ok).toBe(true);
    expect(online.rows[0].data.totalCents).toBe(4024);
    const onlineRow = await pool.query<{ status: string; pay: string }>(
      `select b.status::text as status, p.status::text as pay
       from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
      [online.rows[0].data.id],
    );
    expect(onlineRow.rows[0]).toEqual({ status: 'confirme', pay: 'a_encaisser' });
    const onlineMethod = await pool.query<{ method: string }>(
      `select payment_method::text as method from public.bookings where id = $1`,
      [online.rows[0].data.id],
    );
    expect(onlineMethod.rows[0].method).toBe('sur_place');

    await pool.query(
      `insert into public.promo_codes (code, discount_type, value, starts_on, ends_on, usage_limit, usage_count)
       values ('MARDI15', 'percent', 15, $1, $2, 40, 0)
       on conflict (code) do update set value = 15, usage_count = 0, usage_limit = 40, active = true, starts_on = $1, ends_on = $2`,
      [promoFrom, promoTo],
    );
    const reduced = await book(addDays(friday, 7), 'sur_place', 'mardi15');
    expect(reduced.rows[0].data).toMatchObject({ ok: true, totalCents: 3421 });
    const promoUse = await pool.query<{ usage_count: number; discount_cents: number }>(
      `select c.usage_count, b.discount_cents
       from public.promo_codes c
       join public.bookings b on b.promo_code = c.code
       where c.code = 'MARDI15' and b.id = $1`,
      [reduced.rows[0].data.id],
    );
    expect(promoUse.rows[0].usage_count).toBe(1);
    expect(promoUse.rows[0].discount_cents).toBe(525);

    await pool.query(`delete from public.promo_redemptions where client_id = $1`, [clientId]);
    await pool.query(`delete from public.payments where booking_id in (select id from public.bookings where client_id = $1)`, [clientId]);
    await pool.query(`delete from public.bookings where client_id = $1`, [clientId]);

    await pool.query(`delete from public.schedules where barber_id = $1 and weekday = 5`, [barberId]);
    const closed = await book(addDays(friday, 14), 'sur_place', null);
    expect(closed.rows[0].data.ok).toBe(false);
    expect(closed.rows[0].data.error).toMatch(/ne travaille pas/);
    await pool.query(
      `insert into public.schedules (barber_id, weekday, start_minute, end_minute) values ($1, 5, 540, 1140)`,
      [barberId],
    );

    await pool.query(`update public.barbers set active = false where id = $1`, [barberId]);
    const inactive = await book(addDays(wednesday, 7), 'sur_place', null);
    expect(inactive.rows[0].data.ok).toBe(false);
    expect(inactive.rows[0].data.error).toMatch(/inactif/);
    await pool.query(`update public.barbers set active = true where id = $1`, [barberId]);

    await pool.query(
      `insert into public.promo_codes (code, discount_type, value, starts_on, ends_on, usage_limit, usage_count, active)
       values ('LIBRE100', 'percent', 100, $1, $2, 5, 0, true)
       on conflict (code) do update set value = 100, usage_count = 0, active = true, starts_on = $1, ends_on = $2`,
      [promoFrom, promoTo],
    );
    const free = await book(addDays(wednesday, 14), 'en_ligne', 'LIBRE100');
    expect(free.rows[0].data).toMatchObject({ ok: true, totalCents: 0 });
    const freeRow = await pool.query<{ status: string; pay: string; amount: number }>(
      `select b.status::text as status, p.status::text as pay, p.amount_cents as amount
       from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
      [free.rows[0].data.id],
    );
    expect(freeRow.rows[0]).toEqual({ status: 'confirme', pay: 'a_encaisser', amount: 0 });
    const consumed = await pool.query<{ usage_count: number }>(`select usage_count from public.promo_codes where code = 'LIBRE100'`);
    expect(consumed.rows[0].usage_count).toBe(1);

    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_update_salon(-600, 5000, 'aucun', true)`),
      ),
    ).rejects.toThrow(/Réglage invalide/);

    await pool.query(`delete from public.promo_redemptions where booking_id in (select id from public.bookings where starts_at > now())`);
    await pool.query(`delete from public.payments where booking_id in (select id from public.bookings where starts_at > now())`);
    await pool.query(`delete from public.bookings where starts_at > now()`);
    const pastId = '66666666-6666-4666-8666-666666666666';
    await pool.query(
      `insert into public.bookings (
         id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
         price_cents, gst_cents, qst_cents, total_cents, payment_method, status
       ) values (
         $1, $2, 'Loïc Bergeron', $3, $4, '2026-09-01 12:00:00+00', '2026-09-01 12:30:00+00', 30,
         3500, 175, 349, 4024, 'sur_place'::public.payment_method, 'honore'::public.booking_status
       )`,
      [pastId, clientId, barberId, serviceId],
    );
    await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query(`select public.admin_update_salon(600, 1020, 'aucun', false)`),
    );
    const futureId = '77777777-7777-4777-8777-777777777777';
    await pool.query(
      `insert into public.bookings (
         id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
         price_cents, gst_cents, qst_cents, total_cents, payment_method, status
       ) values (
         $1, $2, 'Loïc Bergeron', $3, $4, ($5::date + time '12:00') at time zone 'UTC', ($5::date + time '12:30') at time zone 'UTC', 30,
         3500, 175, 349, 4024, 'sur_place'::public.payment_method, 'confirme'::public.booking_status
       )`,
      [futureId, clientId, barberId, serviceId, upcoming(2)],
    );
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_update_salon(600, 1020, 'aucun', false)`),
      ),
    ).rejects.toThrow(/sortent/);
    try {
      await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_update_salon(600, 1020, 'aucun', false)`),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      expect(message).not.toMatch(/Loïc|Bergeron/);
      expect(message).toContain(futureId);
    }
    await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query(`select public.admin_update_salon(540, 1140, 'a_la_prochaine', true)`),
    );

    const path = await pool.query<{ proconfig: string[] | null }>(
      `select proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname = 'create_booking'`,
    );
    expect(path.rows[0].proconfig?.join(' ')).toMatch(/search_path=""/);
  });

  it('ajoute, retire et réactive une chaise sans perdre l’historique', async () => {
    const coiffeurId = '55555555-5555-4555-8555-555555555555';
    const owner = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const asClient = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const book = (barber: string, service: string, date: string) =>
      asClient<{ data: { ok: boolean; id?: string; error?: string } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
        [service, barber, date],
      );
    await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);

    for (const name of ['admin_barbers()', 'admin_create_barber(text, text, text, integer[], uuid[])', 'admin_archive_barber(uuid)', 'admin_reactivate_barber(uuid)', 'catalogue_slug(text, text)', 'assert_owner(text)']) {
      const allowed = await pool.query(`select has_function_privilege('anon', $1, 'execute') as ok`, [`public.${name}`]);
      expect(allowed.rows[0].ok).toBe(false);
    }
    const create = `select public.admin_create_barber('Noah Pelletier', 'Noah', '', array[2,3,4,5,6], array[$1::uuid]) as id`;
    await expect(asClient(create, [serviceId])).rejects.toThrow(/Accès refusé/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(create, [serviceId])),
    ).rejects.toThrow(/Vérification renforcée requise/);
    await expect(owner(`select public.admin_create_barber('Noah Pelletier', 'Noah', '', array[7], array[$1::uuid])`, [serviceId])).rejects.toThrow(
      /jour de la semaine|au moins un jour/,
    );
    await expect(owner(`select public.admin_create_barber('Noah Pelletier', 'Noah', '', array[2], array[]::uuid[])`)).rejects.toThrow(
      /au moins une prestation/,
    );
    const created = await owner<{ id: string }>(create, [serviceId]);
    const noah = created.rows[0].id;
    const row = await pool.query(`select slug, photo_path, active from public.barbers where id = $1`, [noah]);
    expect(row.rows[0]).toEqual({ slug: 'noah-pelletier', photo_path: '', active: true });
    const publicList = await withRole(pool, 'anon', {}, (client) => client.query<{ data: { id: string }[] }>(`select public.visible_barbers() as data`));
    expect(publicList.rows[0].data.map((item) => item.id)).toContain(noah);
    const wednesday = upcoming(3);
    const slots = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { available: boolean; barberId: string | null }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, wednesday, noah]),
    );
    expect(slots.rows[0].data.some((slot) => slot.available && slot.barberId === noah)).toBe(true);

    await insertUser(pool, coiffeurId, 'noah@lenanometre.ca', 'Noah Pelletier', 'coiffeur', noah);
    await expect(
      withRole(pool, 'authenticated', { sub: coiffeurId, aal: 'aal2' }, (client) => client.query(`select public.admin_archive_barber($1::uuid)`, [noah])),
    ).rejects.toThrow(/Accès refusé/);

    const booked = await book(noah, serviceId, wednesday);
    expect(booked.rows[0].data.ok).toBe(true);
    await expect(owner(`select public.admin_archive_barber($1::uuid)`, [noah])).rejects.toThrow(/Noah Pelletier a encore 1 rendez-vous à venir/);
    const stillActive = await pool.query(`select active from public.barbers where id = $1`, [noah]);
    expect(stillActive.rows[0].active).toBe(true);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [booked.rows[0].data.id]);

    const archived = await owner<{ data: { deactivatedAccounts: number } }>(`select public.admin_archive_barber($1::uuid) as data`, [noah]);
    expect(archived.rows[0].data.deactivatedAccounts).toBe(1);
    const account = await pool.query(`select active, invited_at from public.profiles where id = $1`, [coiffeurId]);
    expect(account.rows[0]).toEqual({ active: false, invited_at: null });
    const hidden = await withRole(pool, 'anon', {}, (client) => client.query<{ data: { id: string }[] }>(`select public.visible_barbers() as data`));
    expect(hidden.rows[0].data.map((item) => item.id)).not.toContain(noah);
    const noSlots = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, addDays(wednesday, 7), noah]),
    );
    expect(noSlots.rows[0].data.some((slot) => slot.available)).toBe(false);
    const refused = await book(noah, serviceId, addDays(wednesday, 7));
    expect(refused.rows[0].data).toMatchObject({ ok: false, error: 'Ce coiffeur est inactif.' });
    const history = await asClient<{ data: ({ id: string; barberName: string } | null)[] }>(`select public.my_bookings() as data`);
    expect(history.rows[0].data.find((item) => item?.id === booked.rows[0].data.id)?.barberName).toBe('Noah Pelletier');
    const managed = await owner<{ data: { id: string; active: boolean }[] }>(`select public.admin_barbers() as data`);
    expect(managed.rows[0].data.find((item) => item.id === noah)?.active).toBe(false);
    const logged = await pool.query(`select count(*)::int as n from public.audit_log where action = 'coiffeur_retrait' and entity_id = $1`, [noah]);
    expect(logged.rows[0].n).toBe(1);
    await expect(owner(`select public.admin_set_active($1::uuid, true)`, [coiffeurId])).rejects.toThrow(/chaise de ce coiffeur est retirée/);

    await owner(`select public.admin_reactivate_barber($1::uuid)`, [noah]);
    await expect(owner(`select public.admin_reactivate_barber($1::uuid)`, [noah])).rejects.toThrow(/déjà actif/);
    await owner(`select public.admin_set_active($1::uuid, true)`, [coiffeurId]);

    // Dernière chaise active : refus. Chaise liée au propriétaire : il reste propriétaire actif.
    await pool.query(`update public.profiles set active = false where id = $1`, [coiffeurId]);
    await owner(`select public.admin_archive_barber($1::uuid)`, [noah]);
    await expect(owner(`select public.admin_archive_barber($1::uuid)`, [barberId])).rejects.toThrow(/au moins un coiffeur actif/);
    await owner(`select public.admin_reactivate_barber($1::uuid)`, [noah]);
    await pool.query(`update public.bookings set status = 'annule' where barber_id = $1 and ends_at > now() and status in ('confirme', 'en_attente_paiement')`, [barberId]);
    await owner(`select public.admin_archive_barber($1::uuid)`, [barberId]);
    const ownerRow = await pool.query(`select role::text as role, active from public.profiles where id = $1`, [ownerId]);
    expect(ownerRow.rows[0]).toEqual({ role: 'proprietaire', active: true });
    await owner(`select public.admin_reactivate_barber($1::uuid)`, [barberId]);

    const config = await pool.query<{ proname: string; cfg: string }>(
      `select p.proname, array_to_string(p.proconfig, ' ') as cfg from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('admin_barbers', 'admin_create_barber', 'admin_archive_barber', 'admin_reactivate_barber',
         'admin_services', 'admin_create_service', 'admin_archive_service', 'admin_reactivate_service', 'admin_set_service', 'admin_set_active',
         'admin_move', 'list_slots', 'assert_owner', 'catalogue_slug')`,
    );
    expect(config.rows).toHaveLength(14);
    for (const fn of config.rows) {
      expect(fn.cfg, fn.proname).toMatch(/search_path=""/);
    }
  });

  it('ajoute, retire et réactive une prestation sans toucher aux reçus', async () => {
    const owner = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const asClient = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
    const noah = (await pool.query<{ id: string }>(`select id from public.barbers where slug = 'noah-pelletier'`)).rows[0].id;

    const createService = `select public.admin_create_service($1, $2, $3, $4, $5::uuid[]) as id`;
    await expect(asClient(createService, ['Coupe longue', '', 45, 4200, [noah]])).rejects.toThrow(/Accès refusé/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(createService, ['Coupe longue', '', 45, 4200, [noah]])),
    ).rejects.toThrow(/Vérification renforcée requise/);
    await expect(owner(createService, ['coupe classique', '', 30, 3500, [noah]])).rejects.toThrow(/déjà ce nom/);
    await expect(owner(createService, ['Coupe longue', '', 7, 4200, [noah]])).rejects.toThrow(/Durée invalide/);
    await expect(owner(createService, ['Coupe longue', '', 45, 0, [noah]])).rejects.toThrow(/Tarif invalide/);
    await expect(owner(createService, ['Coupe longue', '', 45, 4200, []])).rejects.toThrow(/au moins un coiffeur actif/);
    const longue = (await owner<{ id: string }>(createService, ['Coupe longue', 'Cheveux mi-longs', 45, 4200, [noah]])).rows[0].id;
    const offeredBy = await pool.query(`select barber_id from public.barber_services where service_id = $1`, [longue]);
    expect(offeredBy.rows.map((item) => item.barber_id)).toEqual([noah]);
    const catalogue = await withRole(pool, 'anon', {}, (client) => client.query<{ data: { id: string }[] }>(`select public.visible_services() as data`));
    expect(catalogue.rows[0].data.map((item) => item.id)).toContain(longue);

    // Noah ne garde que la nouvelle prestation : on ne peut ni la lui enlever, ni la retirer du catalogue.
    await owner(`select public.admin_set_service($1::uuid, $2::uuid, false)`, [noah, serviceId]);
    await expect(owner(`select public.admin_set_service($1::uuid, $2::uuid, false)`, [noah, longue])).rejects.toThrow(/garder au moins une prestation/);
    await expect(owner(`select public.admin_archive_service($1::uuid)`, [longue])).rejects.toThrow(/seule prestation de : Noah/);
    await owner(`select public.admin_set_service($1::uuid, $2::uuid, true)`, [noah, serviceId]);

    const thursday = upcoming(4);
    const booked = await asClient<{ data: { ok: boolean; id: string } }>(
      `select public.create_booking($1::uuid, $2::uuid, $3::date, 660, 'sur_place'::public.payment_method, false, null) as data`,
      [longue, noah, thursday],
    );
    expect(booked.rows[0].data.ok).toBe(true);
    await expect(owner(`select public.admin_archive_service($1::uuid)`, [longue])).rejects.toThrow(/« Coupe longue » a encore 1 rendez-vous à venir/);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [booked.rows[0].data.id]);
    const pastId = '88888888-8888-4888-8888-888888888888';
    await pool.query(
      `insert into public.bookings (
         id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
         price_cents, gst_cents, qst_cents, total_cents, payment_method, status
       ) values (
         $1, $2, 'Alex Gagnon', $3, $4, '2026-09-02 14:00:00+00', '2026-09-02 14:45:00+00', 45,
         4200, 210, 419, 4829, 'sur_place'::public.payment_method, 'confirme'::public.booking_status
       )`,
      [pastId, clientId, noah, longue],
    );
    await pool.query(
      `insert into public.payments (booking_id, method, status, amount_cents) values ($1, 'sur_place'::public.payment_method, 'a_encaisser'::public.payment_status, 4829)`,
      [pastId],
    );
    await owner(`select public.admin_archive_service($1::uuid)`, [longue]);
    const gone = await withRole(pool, 'anon', {}, (client) => client.query<{ data: { id: string }[] }>(`select public.visible_services() as data`));
    expect(gone.rows[0].data.map((item) => item.id)).not.toContain(longue);
    await expect(
      withRole(pool, 'anon', {}, (client) => client.query(`select public.list_slots($1::uuid, $2::date, null)`, [longue, addDays(thursday, 7)])),
    ).rejects.toThrow(/Prestation introuvable/);
    const refused = await asClient<{ data: { ok: boolean; error: string } }>(
      `select public.create_booking($1::uuid, $2::uuid, $3::date, 660, 'sur_place'::public.payment_method, false, null) as data`,
      [longue, noah, addDays(thursday, 7)],
    );
    expect(refused.rows[0].data).toMatchObject({ ok: false, error: 'Prestation introuvable.' });
    const history = await asClient<{ data: ({ id: string; serviceName: string; priceCents: number; totalCents: number } | null)[] }>(
      `select public.my_bookings() as data`,
    );
    expect(history.rows[0].data.find((item) => item?.id === pastId)).toMatchObject({ serviceName: 'Coupe longue', priceCents: 4200, totalCents: 4829 });
    await expect(owner(`select public.admin_move($1::uuid, $2::date, 600)`, [pastId, addDays(thursday, 7)])).rejects.toThrow(/prestation est retirée/);
    const managed = await owner<{ data: { id: string; active: boolean }[] }>(`select public.admin_services() as data`);
    expect(managed.rows[0].data.find((item) => item.id === longue)?.active).toBe(false);
    await expect(owner(`select public.admin_set_service($1::uuid, $2::uuid, true)`, [barberId, longue])).rejects.toThrow(/retirée/);

    await owner(`select public.admin_reactivate_service($1::uuid)`, [longue]);
    await owner(`select public.admin_archive_service($1::uuid)`, [longue]);
    await expect(owner(`select public.admin_archive_service($1::uuid)`, [serviceId])).rejects.toThrow(/au moins une prestation/);
    const audit = await pool.query<{ action: string }>(
      `select action from public.audit_log where entity = 'service' and entity_id = $1 order by created_at`,
      [longue],
    );
    expect(audit.rows.map((item) => item.action)).toEqual(['prestation_ajout', 'prestation_retrait', 'prestation_reactivation', 'prestation_retrait']);
    await owner(`select public.admin_reactivate_service($1::uuid)`, [longue]);
  });

  it('durcit l’équipe et le catalogue : verrous, heures du salon, jours, réactivation et plafond d’invitations', async () => {
    const owner = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const asClient = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const book = (barber: string, date: string, start: number) =>
      asClient<{ data: { ok: boolean; id?: string; error?: string } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, $4, 'sur_place'::public.payment_method, false, null) as data`,
        [serviceId, barber, date, start],
      );
    const freeClient = async () => {
      await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
      await pool.query(
        `update public.bookings set status = 'annule', cancelled_at = now()
         where client_id = $1 and starts_at > now() and status in ('confirme', 'en_attente_paiement')`,
        [clientId],
      );
    };
    await freeClient();

    const ousmane = (
      await owner<{ id: string }>(`select public.admin_create_barber('Ousmane Diallo', 'Ousmane', '', array[2,3,4,5,6], array[$1::uuid]) as id`, [serviceId])
    ).rows[0].id;
    const rasage = (
      await owner<{ id: string }>(`select public.admin_create_service('Rasage test', '', 30, 2500, array[$1::uuid]) as id`, [ousmane])
    ).rows[0].id;

    // M-2 : list_slots suit salon_hours (jour par jour), comme create_booking.
    const week = (openMinute: number, closeMinute: number, open = true) =>
      JSON.stringify([0, 1, 2, 3, 4, 5, 6].map((weekday) =>
        weekday === 3 ? { weekday, open, openMinute: open ? openMinute : null, closeMinute: open ? closeMinute : null } : { weekday, open: true, openMinute: 0, closeMinute: 1440 },
      ));
    await owner(`select public.admin_set_salon_hours($1::jsonb, true)`, [week(600, 960)]);
    const wednesday = addDays(upcoming(3), 7);
    const narrow = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { startMinute: number }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, wednesday, ousmane]),
    );
    const narrowStarts = narrow.rows[0].data.map((slot) => slot.startMinute);
    expect(narrowStarts[0]).toBe(600);
    expect(narrowStarts[narrowStarts.length - 1]).toBe(930);
    await owner(`select public.admin_set_salon_hours($1::jsonb, true)`, [week(480, 1200)]);
    const wide = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { startMinute: number; available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, wednesday, ousmane]),
    );
    expect(wide.rows[0].data[0]).toMatchObject({ startMinute: 480, available: true });
    expect(wide.rows[0].data[wide.rows[0].data.length - 1].startMinute).toBe(1170);
    const early = await book(ousmane, wednesday, 480);
    expect(early.rows[0].data.ok).toBe(true);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [early.rows[0].data.id]);
    await owner(`select public.admin_set_salon_hours($1::jsonb, true)`, [week(0, 1440)]);
    await freeClient();

    // F-3 : jours bornés, dernier jour gardé, rendez-vous à venir protégés, messages en français.
    await owner(`select public.admin_set_weekday($1::uuid, 0, true)`, [ousmane]);
    await owner(`select public.admin_set_weekday($1::uuid, 0, false)`, [ousmane]);
    await expect(owner(`select public.admin_set_weekday($1::uuid, 99, true)`, [ousmane])).rejects.toThrow(/^Choisis un jour de la semaine/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(`select public.admin_set_weekday($1::uuid, 3, false)`, [ousmane])),
    ).rejects.toThrow(/Vérification renforcée requise/);
    const thisWednesday = upcoming(3);
    const onWednesday = await book(ousmane, thisWednesday, 600);
    expect(onWednesday.rows[0].data.ok).toBe(true);
    await expect(owner(`select public.admin_set_weekday($1::uuid, 3, false)`, [ousmane])).rejects.toThrow(
      /Ousmane a encore 1 rendez-vous à venir le mercredi/,
    );
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [onWednesday.rows[0].data.id]);
    for (const day of [3, 4, 5, 6]) {
      await owner(`select public.admin_set_weekday($1::uuid, $2, false)`, [ousmane, day]);
    }
    await expect(owner(`select public.admin_set_weekday($1::uuid, 2, false)`, [ousmane])).rejects.toThrow(/Ousmane doit garder au moins un jour de travail/);
    for (const day of [3, 4, 5, 6]) {
      await owner(`select public.admin_set_weekday($1::uuid, $2, true)`, [ousmane, day]);
    }
    const schedule = await pool.query<{ days: number[] }>(`select array_agg(weekday order by weekday) as days from public.schedules where barber_id = $1`, [ousmane]);
    expect(schedule.rows[0].days).toEqual([2, 3, 4, 5, 6]);
    const dayAudit = await pool.query(`select count(*)::int as n from public.audit_log where action = 'coiffeur_jour' and entity_id = $1`, [ousmane]);
    expect(dayAudit.rows[0].n).toBe(10);
    await freeClient();

    // F-4 : deux retraits simultanés ne laissent pas Ousmane sans prestation.
    const first = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    const second = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    try {
      await first.query(`select public.admin_set_service($1::uuid, $2::uuid, false)`, [ousmane, serviceId]);
      const racing = second.query(`select public.admin_set_service($1::uuid, $2::uuid, false)`, [ousmane, rasage]);
      const outcome = racing.then(
        () => 'ok',
        (error: Error) => error.message,
      );
      await sleep(300);
      await first.query('commit');
      expect(await outcome).toMatch(/garder au moins une prestation/);
      await second.query('rollback');
    } finally {
      first.release();
      second.release();
    }
    const left = await pool.query(`select count(*)::int as n from public.barber_services where barber_id = $1`, [ousmane]);
    expect(left.rows[0].n).toBe(1);
    await owner(`select public.admin_set_service($1::uuid, $2::uuid, true)`, [ousmane, serviceId]);

    // M-1 : un rendez-vous passé ramené dans le futur ne finit pas sur une chaise retirée.
    const pastId = '99999999-9999-4999-8999-999999999991';
    await pool.query(
      `insert into public.bookings (
         id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
         price_cents, gst_cents, qst_cents, total_cents, payment_method, status
       ) values (
         $1, $2, 'Alex Gagnon', $3, $4, '2026-09-02 14:00:00+00', '2026-09-02 14:30:00+00', 30,
         3500, 175, 349, 4024, 'sur_place'::public.payment_method, 'confirme'::public.booking_status
       )`,
      [pastId, clientId, ousmane, serviceId],
    );
    const target = addDays(upcoming(4), 7);
    // G : l’archivage tient la chaise, le déplacement attend puis est refusé.
    let archiving = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    let moving = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    try {
      await archiving.query(`select public.admin_archive_barber($1::uuid)`, [ousmane]);
      const outcome = moving.query(`select public.admin_move($1::uuid, $2::date, 600)`, [pastId, target]).then(
        () => 'ok',
        (error: Error) => error.message,
      );
      await sleep(300);
      await archiving.query('commit');
      expect(await outcome).toMatch(/Ce coiffeur est retiré/);
      await moving.query('rollback');
    } finally {
      archiving.release();
      moving.release();
    }
    const stayedPast = await pool.query(`select starts_at < now() as past from public.bookings where id = $1`, [pastId]);
    expect(stayedPast.rows[0].past).toBe(true);
    await owner(`select public.admin_reactivate_barber($1::uuid)`, [ousmane]);
    // H : le déplacement tient la chaise, l’archivage attend puis voit le rendez-vous à venir.
    archiving = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    moving = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    try {
      await moving.query(`select public.admin_move($1::uuid, $2::date, 600)`, [pastId, target]);
      const outcome = archiving.query(`select public.admin_archive_barber($1::uuid)`, [ousmane]).then(
        () => 'ok',
        (error: Error) => error.message,
      );
      await sleep(300);
      await moving.query('commit');
      expect(await outcome).toMatch(/Ousmane Diallo a encore 1 rendez-vous à venir/);
      await archiving.query('rollback');
    } finally {
      archiving.release();
      moving.release();
    }
    const orphan = await pool.query(
      `select count(*)::int as n from public.bookings bk join public.barbers b on b.id = bk.barber_id
       where not b.active and bk.status = 'confirme' and bk.ends_at > now()`,
    );
    expect(orphan.rows[0].n).toBe(0);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [pastId]);

    // F-2 : une chaise ne revient pas sans prestation active.
    await owner(`select public.admin_archive_barber($1::uuid)`, [ousmane]);
    await owner(`select public.admin_set_service($1::uuid, $2::uuid, false)`, [ousmane, serviceId]);
    await owner(`select public.admin_archive_service($1::uuid)`, [rasage]);
    await expect(owner(`select public.admin_reactivate_barber($1::uuid)`, [ousmane])).rejects.toThrow(
      /Ousmane n’offre plus aucune prestation active/,
    );
    const stillArchived = await pool.query(`select active from public.barbers where id = $1`, [ousmane]);
    expect(stillArchived.rows[0].active).toBe(false);

    // F-1 : ni la première connexion, ni un changement de rôle n’activent un coiffeur sur une chaise retirée.
    const lateInvite = '66666666-6666-4666-8666-666666666666';
    await insertUser(pool, lateInvite, 'ousmane@lenanometre.ca', 'Ousmane Diallo', 'coiffeur', ousmane);
    await pool.query(`update public.profiles set active = false, invited_at = now() where id = $1`, [lateInvite]);
    await pool.query(`update auth.users set last_sign_in_at = now() where id = $1`, [lateInvite]);
    const blocked = await pool.query(`select active, invited_at from public.profiles where id = $1`, [lateInvite]);
    expect(blocked.rows[0]).toEqual({ active: false, invited_at: null });
    const blockedAudit = await pool.query(
      `select detail->>'raison' as raison from public.audit_log where action = 'activation_bloquee' and entity_id = $1`,
      [lateInvite],
    );
    expect(blockedAudit.rows.map((row) => row.raison)).toEqual(['chaise_retiree']);
    const coOwner = '77777777-7777-4777-8777-777777777777';
    await insertUser(pool, coOwner, 'associe@lenanometre.ca', 'Associé', 'proprietaire', ousmane);
    await expect(owner(`select public.admin_set_role($1::uuid, 'coiffeur')`, [coOwner])).rejects.toThrow(/chaise de ce coiffeur est retirée/);
    const coOwnerRow = await pool.query(`select role::text as role, active from public.profiles where id = $1`, [coOwner]);
    expect(coOwnerRow.rows[0]).toEqual({ role: 'proprietaire', active: true });

    // F-2 (suite) : une prestation ajoutée sur la chaise retirée permet la réactivation.
    await owner(`select public.admin_set_service($1::uuid, $2::uuid, true)`, [ousmane, serviceId]);
    await owner(`select public.admin_reactivate_barber($1::uuid)`, [ousmane]);
    // Sur une chaise active, le changement de rôle reste possible.
    await owner(`select public.admin_set_role($1::uuid, 'coiffeur')`, [coOwner]);
    await owner(`select public.admin_set_role($1::uuid, 'proprietaire')`, [coOwner]);
    await pool.query(`update public.profiles set active = false where id = $1`, [coOwner]);

    // F-5 : plafond de 10 invitations par heure et par propriétaire, réservé à la clé de service.
    const claim = `select public.claim_invite_attempt($1::uuid) as ok`;
    for (const role of ['anon', 'authenticated'] as const) {
      const allowed = await pool.query(`select has_function_privilege($1, 'public.claim_invite_attempt(uuid)', 'execute') as ok`, [role]);
      expect(allowed.rows[0].ok).toBe(false);
    }
    await expect(owner(claim, [ownerId])).rejects.toThrow(/permission denied/);
    await pool.query(`delete from public.invite_attempts where owner_id = $1`, [ownerId]);
    const answers: boolean[] = [];
    for (let index = 0; index < 11; index += 1) {
      const result = await withRole(pool, 'service_role', {}, (client) => client.query<{ ok: boolean }>(claim, [ownerId]));
      answers.push(result.rows[0].ok);
    }
    expect(answers.filter(Boolean)).toHaveLength(10);
    expect(answers[10]).toBe(false);
    const capped = await pool.query(`select count(*)::int as n from public.audit_log where action = 'invitation_plafond' and actor_id = $1`, [ownerId]);
    expect(capped.rows[0].n).toBe(1);
    await pool.query(`update public.invite_attempts set created_at = now() - interval '2 hours' where owner_id = $1`, [ownerId]);
    const reopened = await withRole(pool, 'service_role', {}, (client) => client.query<{ ok: boolean }>(claim, [ownerId]));
    expect(reopened.rows[0].ok).toBe(true);
    await pool.query(`delete from public.invite_attempts where owner_id = $1`, [ownerId]);
    const rls = await pool.query(`select relrowsecurity from pg_class where oid = 'public.invite_attempts'::regclass`);
    expect(rls.rows[0].relrowsecurity).toBe(true);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query(`select * from public.invite_attempts`)),
    ).rejects.toThrow(/permission denied/);

    const config = await pool.query<{ proname: string; cfg: string }>(
      `select p.proname, array_to_string(p.proconfig, ' ') as cfg from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('admin_set_weekday', 'admin_set_role', 'activate_invited_profile', 'claim_invite_attempt',
         'admin_reactivate_barber', 'admin_set_service', 'admin_move', 'list_slots')`,
    );
    expect(config.rows).toHaveLength(8);
    for (const fn of config.rows) {
      expect(fn.cfg, fn.proname).toMatch(/search_path=""/);
      expect(fn.cfg, fn.proname).not.toMatch(/search_path=public/);
    }
    await owner(`select public.admin_reactivate_service($1::uuid)`, [rasage]);
    await freeClient();
  });

  it('suivis du catalogue : N-1 protège les rendez-vous d’une prestation, N-4 exige un coiffeur actif', async () => {
    const owner = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const asClient = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const freeClient = async () => {
      await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
      await pool.query(
        `update public.bookings set status = 'annule', cancelled_at = now()
         where client_id = $1 and starts_at > now() and status in ('confirme', 'en_attente_paiement')`,
        [clientId],
      );
    };
    await freeClient();
    const amadou = (
      await owner<{ id: string }>(`select public.admin_create_barber('Amadou Ba', 'Amadou', '', array[2,3,4,5,6], array[$1::uuid]) as id`, [serviceId])
    ).rows[0].id;
    const taille = (
      await owner<{ id: string }>(`select public.admin_create_service('Taille de barbe test', '', 30, 2000, array[$1::uuid]) as id`, [amadou])
    ).rows[0].id;
    const setService = `select public.admin_set_service($1::uuid, $2::uuid, $3::boolean)`;

    // N-1 : un rendez-vous à venir pour ce couple bloque le retrait, avec le nombre et le nom.
    const thursday = upcoming(4);
    const booked = await asClient<{ data: { ok: boolean; id: string } }>(
      `select public.create_booking($1::uuid, $2::uuid, $3::date, 660, 'sur_place'::public.payment_method, false, null) as data`,
      [serviceId, amadou, thursday],
    );
    expect(booked.rows[0].data.ok).toBe(true);
    await expect(owner(setService, [amadou, serviceId, false])).rejects.toThrow(
      'Amadou a encore 1 rendez-vous à venir pour « Coupe classique ». Déplace-les ou annule-les dans l’agenda, puis réessaie.',
    );
    const kept = await pool.query(`select count(*)::int as n from public.barber_services where barber_id = $1 and service_id = $2`, [amadou, serviceId]);
    expect(kept.rows[0].n).toBe(1);
    // Le rendez-vous reste déplaçable, puisque le lien est gardé.
    await owner(`select public.admin_move($1::uuid, $2::date, 600)`, [booked.rows[0].data.id, addDays(thursday, 7)]);
    await expect(owner(setService, [amadou, serviceId, false])).rejects.toThrow(/Amadou a encore 1 rendez-vous à venir pour « Coupe classique »/);
    // En attente de paiement compte aussi ; un rendez-vous annulé ou passé ne compte pas.
    await pool.query(`update public.bookings set status = 'en_attente_paiement' where id = $1`, [booked.rows[0].data.id]);
    await expect(owner(setService, [amadou, serviceId, false])).rejects.toThrow(/rendez-vous à venir pour/);
    const pastId = '99999999-9999-4999-8999-999999999993';
    await pool.query(
      `insert into public.bookings (
         id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
         price_cents, gst_cents, qst_cents, total_cents, payment_method, status
       ) values (
         $1, $2, 'Alex Gagnon', $3, $4, '2026-09-02 14:00:00+00', '2026-09-02 14:30:00+00', 30,
         3500, 175, 349, 4024, 'sur_place'::public.payment_method, 'confirme'::public.booking_status
       )`,
      [pastId, clientId, amadou, serviceId],
    );
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [booked.rows[0].data.id]);
    // aal1 et client restent refusés.
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(setService, [amadou, serviceId, false])),
    ).rejects.toThrow(/Vérification renforcée requise/);
    await expect(asClient(setService, [amadou, serviceId, false])).rejects.toThrow(/Accès refusé/);
    await owner(setService, [amadou, serviceId, false]);
    await owner(setService, [amadou, serviceId, false]);
    await owner(setService, [amadou, serviceId, true]);
    await owner(setService, [amadou, serviceId, true]);
    const serviceAudit = await pool.query<{ offerte: string }>(
      `select detail->>'offerte' as offerte from public.audit_log
       where action = 'coiffeur_prestation' and entity_id = $1 order by created_at, id`,
      [amadou],
    );
    // Seuls les vrais changements sont journalisés.
    expect(serviceAudit.rows.map((row) => row.offerte)).toEqual(['false', 'true']);

    // N-1 sous concurrence : la réservation tient la chaise, le retrait attend puis voit le rendez-vous.
    await freeClient();
    const booking = await openSession(pool, { sub: clientId, aal: 'aal1' });
    const removing = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    try {
      const made = await booking.query<{ data: { ok: boolean } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, 720, 'sur_place'::public.payment_method, false, null) as data`,
        [serviceId, amadou, thursday],
      );
      expect(made.rows[0].data.ok).toBe(true);
      const outcome = removing.query(setService, [amadou, serviceId, false]).then(
        () => 'ok',
        (error: Error) => error.message,
      );
      await sleep(300);
      await booking.query('commit');
      expect(await outcome).toMatch(/Amadou a encore 1 rendez-vous à venir pour « Coupe classique »/);
      await removing.query('rollback');
    } finally {
      booking.release();
      removing.release();
    }
    const orphanBookings = await pool.query(
      `select count(*)::int as n from public.bookings bk
       where bk.status in ('confirme', 'en_attente_paiement') and bk.ends_at > now()
         and not exists (select 1 from public.barber_services bs where bs.barber_id = bk.barber_id and bs.service_id = bk.service_id)`,
    );
    expect(orphanBookings.rows[0].n).toBe(0);
    await freeClient();

    // N-4 : une prestation sans coiffeur actif ne revient pas au catalogue.
    const reactivate = `select public.admin_reactivate_service($1::uuid)`;
    const reactivateWith = `select public.admin_reactivate_service($1::uuid, $2::uuid[])`;
    await owner(`select public.admin_archive_service($1::uuid)`, [taille]);
    await owner(`select public.admin_archive_barber($1::uuid)`, [amadou]);
    await expect(owner(reactivate, [taille])).rejects.toThrow(
      '« Taille de barbe test » n’est faite par aucun coiffeur actif. Choisis au moins un coiffeur, puis réactive-la.',
    );
    await expect(owner(reactivateWith, [taille, [amadou]])).rejects.toThrow('Choisis au moins un coiffeur actif pour cette prestation.');
    await expect(owner(reactivateWith, [taille, ['00000000-0000-4000-8000-000000000999']])).rejects.toThrow(/au moins un coiffeur actif/);
    await expect(owner(`select public.admin_reactivate_service($1::uuid, array[null]::uuid[])`, [taille])).rejects.toThrow(/au moins un coiffeur actif/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(reactivateWith, [taille, [barberId]])),
    ).rejects.toThrow(/Vérification renforcée requise/);
    await expect(asClient(reactivateWith, [taille, [barberId]])).rejects.toThrow(/Accès refusé/);
    await expect(withRole(pool, 'anon', {}, (client) => client.query(reactivateWith, [taille, [barberId]]))).rejects.toThrow(/permission denied/);
    const stillOff = await pool.query(`select active from public.services where id = $1`, [taille]);
    expect(stillOff.rows[0].active).toBe(false);
    const noLink = await pool.query(`select count(*)::int as n from public.barber_services where service_id = $1 and barber_id = $2`, [taille, barberId]);
    expect(noLink.rows[0].n).toBe(0);
    const anonView = await withRole(pool, 'anon', {}, (client) => client.query<{ data: { id: string }[] }>(`select public.visible_services() as data`));
    expect(anonView.rows[0].data.map((item) => item.id)).not.toContain(taille);

    // Choisir un coiffeur actif dans le même appel réactive la prestation et la rend réservable.
    await owner(reactivateWith, [taille, [barberId, barberId]]);
    const back = await pool.query(`select active from public.services where id = $1`, [taille]);
    expect(back.rows[0].active).toBe(true);
    const linked = await pool.query(`select count(*)::int as n from public.barber_services where service_id = $1 and barber_id = $2`, [taille, barberId]);
    expect(linked.rows[0].n).toBe(1);
    const slots = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [taille, addDays(thursday, 14), barberId]),
    );
    expect(slots.rows[0].data.some((slot) => slot.available)).toBe(true);
    const revivalAudit = await pool.query<{ added: string }>(
      `select detail->>'coiffeurs_ajoutes' as added from public.audit_log where action = 'prestation_reactivation' and entity_id = $1`,
      [taille],
    );
    expect(revivalAudit.rows.map((row) => row.added)).toEqual(['1']);
    await expect(owner(reactivate, [taille])).rejects.toThrow(/déjà active/);

    // Sans choix, la réactivation passe quand un coiffeur actif la fait déjà.
    await owner(`select public.admin_archive_service($1::uuid)`, [taille]);
    await owner(reactivate, [taille]);

    // Mêmes garanties que les autres RPC : search_path vide, SECURITY DEFINER, pas d’ancienne signature.
    const fns = await pool.query<{ sig: string; cfg: string; secdef: boolean }>(
      `select p.oid::regprocedure::text as sig, array_to_string(p.proconfig, ' ') as cfg, p.prosecdef as secdef
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('admin_set_service', 'admin_reactivate_service') order by 1`,
    );
    expect(fns.rows.map((row) => row.sig)).toEqual(['admin_reactivate_service(uuid,uuid[])', 'admin_set_service(uuid,uuid,boolean)']);
    for (const fn of fns.rows) {
      expect(fn.secdef, fn.sig).toBe(true);
      expect(fn.cfg, fn.sig).toMatch(/search_path=""/);
    }
    for (const role of ['anon', 'public'] as const) {
      const allowed = await pool.query(
        role === 'public'
          ? `select bool_or(acl.privilege_type = 'EXECUTE') as ok from pg_proc p, aclexplode(p.proacl) acl
             where p.oid = 'public.admin_reactivate_service(uuid,uuid[])'::regprocedure and acl.grantee = 0`
          : `select has_function_privilege('anon', 'public.admin_reactivate_service(uuid,uuid[])', 'execute') as ok`,
      );
      expect(allowed.rows[0].ok ?? false, role).toBe(false);
    }
  });

  it('suivis de la revue : horaires du salon, prix, fiche prestation, réassignation et tableau 30 jours', async () => {
    const owner = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const ownerAal1 = (sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(sql, params));
    const asClient = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const freeClient = async () => {
      await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
      await pool.query(
        `update public.bookings set status = 'annule', cancelled_at = now()
         where client_id = $1 and starts_at > now() and status in ('confirme', 'en_attente_paiement')`,
        [clientId],
      );
    };
    type Day = { weekday: number; open: boolean; openMinute: number; closeMinute: number };
    const allDay = (): Day[] => [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: true, openMinute: 0, closeMinute: 1440 }));
    const withDay = (weekday: number, patch: Partial<Day>) => JSON.stringify(allDay().map((day) => (day.weekday === weekday ? { ...day, ...patch } : day)));
    const setHours = (week: string, force = false) => owner(`select public.admin_set_salon_hours($1::jsonb, $2)`, [week, force]);
    await freeClient();

    // Par défaut : 7 jours, 24 h sur 24, et salon_public le dit.
    const salon = await withRole(pool, 'anon', {}, (client) => client.query<{ data: { week: Day[] }[] }>(`select public.salon_public() as data`));
    expect(salon.rows[0].data[0].week).toHaveLength(7);
    expect(salon.rows[0].data[0].week.every((day) => day.open && day.openMinute === 0 && day.closeMinute === 1440)).toBe(true);

    // Horaires : propriétaire aal2 seulement, validation en français.
    await expect(ownerAal1(`select public.admin_set_salon_hours($1::jsonb, false)`, [JSON.stringify(allDay())])).rejects.toThrow(/Vérification renforcée requise/);
    await expect(asClient(`select public.admin_set_salon_hours($1::jsonb, false)`, [JSON.stringify(allDay())])).rejects.toThrow(/Accès refusé/);
    await expect(setHours(withDay(3, { openMinute: 900, closeMinute: 600 }))).rejects.toThrow(/^L’heure de fermeture doit suivre l’heure d’ouverture/);
    await expect(setHours(JSON.stringify(allDay().map((day) => ({ ...day, open: false }))))).rejects.toThrow(/^Le salon doit ouvrir au moins un jour/);
    await expect(setHours(JSON.stringify(allDay().slice(0, 6)))).rejects.toThrow(/^Réglage invalide/);
    await expect(setHours(withDay(3, { openMinute: 7 }))).rejects.toThrow(/^Réglage invalide/);

    const service = (
      await owner<{ id: string }>(`select public.admin_create_service('Coupe revue', '', 30, 3000, array[$1::uuid]) as id`, [barberId])
    ).rows[0].id;
    const amine = (
      await owner<{ id: string }>(`select public.admin_create_barber('Amine Revue', 'Amine', '', array[0,1,2,3,4,5,6], array[$1::uuid]) as id`, [service])
    ).rows[0].id;
    const sami = (
      await owner<{ id: string }>(`select public.admin_create_barber('Sami Revue', 'Sami', '', array[0,1,2,3,4,5,6], array[$1::uuid]) as id`, [service])
    ).rows[0].id;
    const slots = (date: string) =>
      withRole(pool, 'anon', {}, (client) =>
        client.query<{ data: { startMinute: number }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [service, date, amine]),
      ).then((result) => result.rows[0].data.map((slot) => slot.startMinute));
    const book = (barber: string, date: string, start: number) =>
      asClient<{ data: { ok: boolean; id?: string; error?: string } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, $4, 'sur_place'::public.payment_method, false, null) as data`,
        [service, barber, date, start],
      );

    // Créneaux = horaires du salon ∩ disponibilités du coiffeur ; journée complète par défaut.
    const sunday = upcoming(0);
    const sundaySlots = await slots(sunday);
    expect(sundaySlots[0]).toBe(0);
    expect(sundaySlots.at(-1)).toBe(1410);
    const early = await book(amine, sunday, 60);
    expect(early.rows[0].data.ok).toBe(true);

    // Fermer le dimanche touche un rendez-vous : refusé sans force, puis forcé et journalisé.
    await expect(setHours(withDay(0, { open: false }))).rejects.toThrow(/sortent des nouvelles heures \(1\)/);
    await setHours(withDay(0, { open: false }), true);
    expect(await slots(sunday)).toEqual([]);
    const closed = await book(amine, sunday, 600);
    expect(closed.rows[0].data.ok).toBe(false);
    const audit = await pool.query<{ detail: { force: boolean } }>(`select detail from public.audit_log where action = 'salon_horaires' order by created_at desc limit 1`);
    expect(audit.rows[0].detail.force).toBe(true);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [early.rows[0].data.id]);
    await freeClient();

    // Heures sur mesure le mercredi : 10 h à 14 h.
    const wednesday = upcoming(3);
    await setHours(withDay(3, { openMinute: 600, closeMinute: 840 }));
    const wednesdaySlots = await slots(wednesday);
    expect(wednesdaySlots[0]).toBe(600);
    expect(wednesdaySlots.at(-1)).toBe(810);
    expect((await book(amine, wednesday, 540)).rows[0].data.ok).toBe(false);
    await freeClient();
    await setHours(JSON.stringify(allDay()));

    // Prix : aal2, journal ancien/nouveau, historique lisible par le propriétaire seulement.
    await expect(ownerAal1(`select public.admin_update_service($1::uuid, 3200)`, [service])).rejects.toThrow(/Vérification renforcée requise/);
    await owner(`select public.admin_update_service($1::uuid, 3200)`, [service]);
    await owner(`select public.admin_update_service($1::uuid, 3200)`, [service]);
    await owner(`select public.admin_update_service($1::uuid, 3400)`, [service]);
    const history = await owner<{ data: { oldCents: number; newCents: number }[] }>(`select public.admin_service_price_history($1::uuid) as data`, [service]);
    expect(history.rows[0].data.map((row) => [row.oldCents, row.newCents])).toEqual([
      [3200, 3400],
      [3000, 3200],
    ]);
    await expect(asClient(`select public.admin_service_price_history($1::uuid)`, [service])).rejects.toThrow(/Accès refusé/);

    // Fiche prestation : nom, description, durée.
    await expect(owner(`select public.admin_update_service_details($1::uuid, 'Coupe classique', '', 30)`, [service])).rejects.toThrow(/porte déjà ce nom/);
    await expect(owner(`select public.admin_update_service_details($1::uuid, 'Coupe revue', '', 7)`, [service])).rejects.toThrow(/^Durée invalide/);
    await owner(`select public.admin_update_service_details($1::uuid, '  Coupe revue longue ', 'Avec finition', 45)`, [service]);
    const details = await pool.query(`select name, description, duration_minutes from public.services where id = $1`, [service]);
    expect(details.rows[0]).toEqual({ name: 'Coupe revue longue', description: 'Avec finition', duration_minutes: 45 });
    const detailAudit = await pool.query(`select count(*)::int as n from public.audit_log where action = 'prestation_modification' and entity_id = $1`, [service]);
    expect(detailAudit.rows[0].n).toBe(1);

    await pool.query(`insert into public.notification_prefs (user_id, enabled) values ($1, true) on conflict (user_id) do update set enabled = true`, [clientId]);
    // Réassignation : un rendez-vous part chez Sami, l’autre reste (Sami est déjà pris).
    const thursday = upcoming(4);
    const first = await book(amine, thursday, 600);
    expect(first.rows[0].data.ok).toBe(true);
    await freeClientAttempts();
    const second = await book(amine, thursday, 720);
    expect(second.rows[0].data.ok).toBe(true);
    await pool.query(
      `insert into public.blocked_slots (barber_id, starts_at, ends_at, reason)
       values ($1, ($2::date + time '12:00') at time zone 'America/Toronto', ($2::date + time '13:30') at time zone 'America/Toronto', 'Congé')`,
      [sami, thursday],
    );
    await expect(owner(`select public.admin_reassign_barber_bookings($1::uuid, $1::uuid)`, [amine])).rejects.toThrow(/^Choisis un autre coiffeur actif/);
    await expect(ownerAal1(`select public.admin_reassign_barber_bookings($1::uuid, $2::uuid)`, [amine, sami])).rejects.toThrow(/Vérification renforcée requise/);
    const moved = await owner<{ data: { moved: number; kept: number } }>(`select public.admin_reassign_barber_bookings($1::uuid, $2::uuid) as data`, [amine, sami]);
    expect(moved.rows[0].data).toEqual({ moved: 1, kept: 1 });
    const owners = await pool.query(`select id, barber_id from public.bookings where id = any($1::uuid[])`, [[first.rows[0].data.id, second.rows[0].data.id]]);
    expect(Object.fromEntries(owners.rows.map((row) => [row.id, row.barber_id]))).toEqual({
      [first.rows[0].data.id!]: sami,
      [second.rows[0].data.id!]: amine,
    });
    const notice = await pool.query(`select count(*)::int as n from public.notification_jobs where booking_id = $1 and kind = 'changement'`, [first.rows[0].data.id]);
    expect(notice.rows[0].n).toBeGreaterThan(0);
    const reassignAudit = await pool.query(`select detail from public.audit_log where action = 'coiffeur_reassignation' and entity_id = $1`, [amine]);
    expect(reassignAudit.rows[0].detail).toMatchObject({ reassignes: 1, restants: 1 });
    await freeClient();

    // M-2 : la réassignation respecte les heures de travail du coiffeur cible et les heures du salon.
    const friday = upcoming(5);
    const morning = await book(amine, friday, 600);
    expect(morning.rows[0].data.ok).toBe(true);
    await freeClientAttempts();
    const afternoon = await book(amine, friday, 900);
    expect(afternoon.rows[0].data.ok).toBe(true);
    await pool.query(`update public.schedules set start_minute = 540, end_minute = 720 where barber_id = $1 and weekday = 5`, [sami]);
    await pool.query(`update public.salon_hours set close_minute = 630 where weekday = 5`);
    const blockedByHours = await owner<{ data: { moved: number; kept: number } }>(`select public.admin_reassign_barber_bookings($1::uuid, $2::uuid) as data`, [amine, sami]);
    expect(blockedByHours.rows[0].data).toMatchObject({ moved: 0 });
    await pool.query(`update public.salon_hours set close_minute = 1440 where weekday = 5`);
    await owner(`select public.admin_reassign_barber_bookings($1::uuid, $2::uuid) as data`, [amine, sami]);
    const fridayOwners = await pool.query(`select id, barber_id from public.bookings where id = any($1::uuid[])`, [[morning.rows[0].data.id, afternoon.rows[0].data.id]]);
    expect(Object.fromEntries(fridayOwners.rows.map((row) => [row.id, row.barber_id]))).toEqual({
      [morning.rows[0].data.id!]: sami,
      [afternoon.rows[0].data.id!]: amine,
    });
    // Les créneaux et la réservation suivent aussi les heures du coiffeur (salon ∩ coiffeur).
    await freeClient();
    const samiSlots = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { startMinute: number; available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [service, friday, sami]),
    );
    const samiOpen = samiSlots.rows[0].data.filter((slot) => slot.available).map((slot) => slot.startMinute);
    expect(Math.min(...samiOpen)).toBe(540);
    expect((await book(sami, friday, 900)).rows[0].data.ok).toBe(false);
    await pool.query(`update public.schedules set start_minute = 0, end_minute = 1440 where barber_id = $1 and weekday = 5`, [sami]);
    await freeClient();

    // F-1 et F-2 : 10 rendez-vous hors horaires, total réel dans le message, 8 identifiants listés,
    // puis enregistrement forcé : journal (conflits, ids) et clients avisés.
    const saturday = upcoming(6);
    const many = await pool.query<{ id: string }>(
      `insert into public.bookings (client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
         price_cents, gst_cents, qst_cents, total_cents, payment_method, status)
       select $1, 'Client revue', $2, $3,
         ($4::date + make_interval(mins => 60 * g)) at time zone 'America/Toronto',
         ($4::date + make_interval(mins => 60 * g + 30)) at time zone 'America/Toronto',
         30, 3000, 0, 0, 3000, 'sur_place', 'confirme'
       from generate_series(1, 10) g returning id`,
      [clientId, sami, service, saturday],
    );
    const manyIds = many.rows.map((row) => row.id);
    const refused = await setHours(withDay(6, { open: false })).then(
      () => '',
      (error: Error) => error.message,
    );
    expect(refused).toMatch(/sortent des nouvelles heures \(10\)/);
    expect(refused.split('Identifiants : ')[1].split(', ')).toHaveLength(8);
    await setHours(withDay(6, { open: false }), true);
    const forcedAudit = await pool.query<{ detail: { force: boolean; conflits: number; ids: string[] } }>(
      `select detail from public.audit_log where action = 'salon_horaires' order by created_at desc limit 1`,
    );
    expect(forcedAudit.rows[0].detail).toMatchObject({ force: true, conflits: 10 });
    expect([...forcedAudit.rows[0].detail.ids].sort()).toEqual([...manyIds].sort());
    const warned = await pool.query(
      `select count(distinct booking_id)::int as n from public.notification_jobs where booking_id = any($1::uuid[]) and kind = 'changement'`,
      [manyIds],
    );
    expect(warned.rows[0].n).toBe(10);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = any($1::uuid[])`, [manyIds]);
    await setHours(JSON.stringify(allDay()));
    await freeClient();

    // M-1 sous concurrence : le changement d’heures tient les 7 jours ; la réservation attend et lit les nouvelles heures.
    const monday = upcoming(1);
    const hoursSession = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    const bookingSession = await openSession(pool, { sub: clientId, aal: 'aal1' });
    try {
      await hoursSession.query(`select public.admin_set_salon_hours($1::jsonb, false)`, [withDay(1, { open: false })]);
      const pending = bookingSession.query<{ data: { ok: boolean; error?: string } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
        [service, amine, monday],
      );
      await sleep(300);
      await hoursSession.query('commit');
      expect((await pending).rows[0].data).toMatchObject({ ok: false, error: 'Créneau invalide.' });
      await bookingSession.query('rollback');
    } finally {
      hoursSession.release();
      bookingSession.release();
    }
    await setHours(JSON.stringify(allDay()));
    await freeClient();
    // Sens inverse : la réservation passe d’abord ; le changement d’heures attend puis la voit comme conflit.
    const firstBooking = await openSession(pool, { sub: clientId, aal: 'aal1' });
    const laterHours = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    try {
      const made = await firstBooking.query<{ data: { ok: boolean } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
        [service, amine, monday],
      );
      expect(made.rows[0].data.ok).toBe(true);
      const outcome = laterHours.query(`select public.admin_set_salon_hours($1::jsonb, false)`, [withDay(1, { open: false })]).then(
        () => 'ok',
        (error: Error) => error.message,
      );
      await sleep(300);
      await firstBooking.query('commit');
      expect(await outcome).toMatch(/sortent des nouvelles heures \(1\)/);
      await laterHours.query('rollback');
    } finally {
      firstBooking.release();
      laterHours.release();
    }
    await freeClient();

    // F-3 : la durée modifiée pendant une réservation est celle enregistrée.
    const detailsSession = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    const durationBooking = await openSession(pool, { sub: clientId, aal: 'aal1' });
    try {
      await detailsSession.query(`select public.admin_update_service_details($1::uuid, 'Coupe revue longue', 'Avec finition', 60)`, [service]);
      const pending = durationBooking.query<{ data: { ok: boolean; id?: string } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
        [service, amine, monday],
      );
      await sleep(300);
      await detailsSession.query('commit');
      const made = (await pending).rows[0].data;
      expect(made.ok).toBe(true);
      await durationBooking.query('commit');
      const stored = await pool.query(`select duration_minutes from public.bookings where id = $1`, [made.id]);
      expect(stored.rows[0].duration_minutes).toBe(60);
    } finally {
      detailsSession.release();
      durationBooking.release();
    }
    await freeClient();

    // Tableau 30 jours : bornes et annulations par coiffeur.
    const today = torontoToday();
    const board = await owner<{ data: { from: string; to: string; perBarber: { name: string; cancelled: number }[] } }>(
      `select public.admin_dashboard($1::date, '30j') as data`,
      [today],
    );
    expect(board.rows[0].data.from).toBe(addDays(today, -29));
    expect(board.rows[0].data.to).toBe(today);
    expect(board.rows[0].data.perBarber.every((row) => typeof row.cancelled === 'number')).toBe(true);
    await expect(ownerAal1(`select public.admin_dashboard($1::date, '30j')`, [today])).rejects.toThrow(/Vérification renforcée requise/);

    const paidId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
    const honoredId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
    const onlineId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb3';
    const coiffeurId = '12345678-1234-4234-8234-1234567890ab';
    const chairId = '20000000-0000-4000-8000-000000000099';
    await pool.query(`delete from public.bookings where id = any($1::uuid[])`, [[paidId, honoredId, onlineId]]);
    try {
      await pool.query(
        `insert into public.barbers (id, slug, full_name, short_name, specialty, bio, years, photo_path, sort_order)
         values ($1, 'chaise-paiement', 'Léa Paiement', 'Léa', 'Coupe', 'Bio', 4, 'lea', 9)`,
        [chairId],
      );
      await insertUser(pool, coiffeurId, 'lea.paiement@exemple.ca', 'Léa Paiement', 'coiffeur', chairId);
      const closed = await pool.query<{ relrowsecurity: boolean; select_auth: boolean; select_anon: boolean }>(
        `select c.relrowsecurity,
                has_table_privilege('authenticated', 'public.payments', 'select') as select_auth,
                has_table_privilege('anon', 'public.payments', 'select') as select_anon
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relname = 'payments'`,
      );
      expect(closed.rows[0]).toEqual({ relrowsecurity: true, select_auth: false, select_anon: false });
      const executable = await pool.query<{ anon: boolean; auth: boolean }>(
        `select has_function_privilege('anon', p.oid, 'execute') as anon,
                has_function_privilege('authenticated', p.oid, 'execute') as auth
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public' and p.proname = 'admin_record_onsite_payment'`,
      );
      expect(executable.rows[0]).toEqual({ anon: false, auth: true });
      await expect(
        withRole(pool, 'authenticated', { sub: clientId }, (client) => client.query(`select * from public.payments`)),
      ).rejects.toThrow(/permission denied/i);
      await expect(
        withRole(pool, 'authenticated', { sub: clientId, aal: 'aal2' }, (client) =>
          client.query(`update public.payments set status = 'paye'`),
        ),
      ).rejects.toThrow(/permission denied/i);

      await insertBooking(pool, { id: paidId, clientId, method: 'sur_place', status: 'confirme', pay: 'a_encaisser', total: 4024, price: 3500, offsetHours: 400 });
      await insertBooking(pool, { id: honoredId, clientId, method: 'sur_place', status: 'confirme', pay: 'a_encaisser', total: 4024, price: 3500, offsetHours: -400 });
      await insertBooking(pool, { id: onlineId, clientId, method: 'en_ligne', status: 'confirme', pay: 'paye', total: 4024, price: 3500, offsetHours: 420 });

      await expect(
        withRole(pool, 'authenticated', { sub: clientId, aal: 'aal2' }, (client) =>
          client.query(`select public.admin_record_onsite_payment($1::uuid, 'especes', 4024)`, [paidId]),
        ),
      ).rejects.toThrow(/Accès refusé/);
      await expect(
        withRole(pool, 'authenticated', { sub: coiffeurId, aal: 'aal2' }, (client) =>
          client.query(`select public.admin_payments($1::date, $2::date)`, [addDays(torontoToday(), -1), addDays(torontoToday(), 30)]),
        ),
      ).rejects.toThrow(/Accès refusé/);
      await expect(
        withRole(pool, 'authenticated', { sub: coiffeurId, aal: 'aal2' }, (client) =>
          client.query(`select public.admin_record_onsite_payment($1::uuid, 'carte', 4024)`, [paidId]),
        ),
      ).rejects.toThrow(/Accès refusé/);
      await expect(
        withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
          client.query(`select public.admin_record_onsite_payment($1::uuid, 'especes', 4024)`, [paidId]),
        ),
      ).rejects.toThrow(/Vérification renforcée requise/);
      await expect(
        withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
          client.query(`select public.admin_record_onsite_payment($1::uuid, 'especes', 100)`, [paidId]),
        ),
      ).rejects.toThrow(/Le montant doit être celui du rendez-vous/);
      const stillDue = await pool.query(`select status::text as status from public.payments where booking_id = $1`, [paidId]);
      expect(stillDue.rows[0].status).toBe('a_encaisser');

      await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_record_onsite_payment($1::uuid, 'especes', 4024)`, [paidId]),
      );
      const noted = await pool.query<{ status: string; tender: string; amount: number; recorder: string }>(
        `select status::text as status, tender::text as tender, amount_cents as amount, recorded_by::text as recorder
         from public.payments where booking_id = $1`,
        [paidId],
      );
      expect(noted.rows[0]).toEqual({ status: 'paye', tender: 'especes', amount: 4024, recorder: ownerId });
      const journal = await pool.query(`select action, detail from public.audit_log where entity_id = $1 and action = 'paiement_salon'`, [paidId]);
      expect(journal.rows[0].action).toBe('paiement_salon');
      expect(journal.rows[0].detail).toMatchObject({ tender: 'especes', amountCents: 4024 });
      await withRole(pool, 'authenticated', { sub: clientId }, (client) =>
        client.query(`select public.cancel_booking($1::uuid)`, [paidId]),
      );
      const kept = await pool.query<{ status: string; pay: string }>(
        `select b.status::text as status, p.status::text as pay
         from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
        [paidId],
      );
      expect(kept.rows[0]).toEqual({ status: 'annule', pay: 'paye' });
      await expect(
        withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
          client.query(`select public.admin_record_onsite_payment($1::uuid, 'carte', 4024)`, [paidId]),
        ),
      ).rejects.toThrow(/Ce paiement est déjà noté/);
      await expect(
        withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
          client.query(`select public.admin_record_onsite_payment($1::uuid, 'carte', 4024)`, [onlineId]),
        ),
      ).rejects.toThrow(/Un ancien paiement en ligne ne se note pas ici/);

      await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query(`select public.admin_honor($1::uuid)`, [honoredId]),
      );
      const afterHonor = await pool.query<{ status: string; pay: string }>(
        `select b.status::text as status, p.status::text as pay
         from public.bookings b join public.payments p on p.booking_id = b.id where b.id = $1`,
        [honoredId],
      );
      expect(afterHonor.rows[0]).toEqual({ status: 'honore', pay: 'a_encaisser' });

      const history = await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
        client.query<{ data: { bookingId: string; status: string; tender: string | null; amountCents: number }[] }>(
          `select public.admin_payments(
             ((now() at time zone 'America/Toronto')::date - 30),
             ((now() at time zone 'America/Toronto')::date + 30)
           ) as data`,
        ),
      );
      const row = history.rows[0].data.find((item) => item.bookingId === paidId);
      expect(row).toMatchObject({ status: 'paye', tender: 'especes', amountCents: 4024 });
    } finally {
      await pool.query(`delete from public.audit_log where entity_id = any($1::text[]) or actor_id = $2`, [[paidId, honoredId, onlineId], coiffeurId]);
      await pool.query(`delete from public.bookings where id = any($1::uuid[])`, [[paidId, honoredId, onlineId]]);
      await pool.query(`delete from auth.users where id = $1`, [coiffeurId]);
      await pool.query(`delete from public.barbers where id = $1`, [chairId]);
    }

    async function freeClientAttempts() {
      await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
    }
  });

  it('fixe search_path sur les taxes et l’occupation sans changer les résultats', async () => {
    const config = await pool.query<{ sig: string; cfg: string | null }>(
      `select p.oid::regprocedure::text as sig, array_to_string(p.proconfig, ' ') as cfg
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('line_taxes', 'occupancy_minutes')
       order by 1`,
    );
    expect(config.rows.map((row) => row.sig)).toEqual(['line_taxes(integer)', 'occupancy_minutes(integer)']);
    for (const fn of config.rows) {
      expect(fn.cfg, fn.sig).toMatch(/search_path=""/);
    }

    const taxes = await pool.query<{ cents: number; gst_cents: number; qst_cents: number; total_cents: number }>(
      `select v.cents, t.gst_cents, t.qst_cents, t.total_cents
       from (values (5500), (3500), (4000), (2500), (4500), (0)) as v(cents)
       cross join lateral public.line_taxes(v.cents) as t`,
    );
    expect(taxes.rows).toEqual([
      { cents: 5500, gst_cents: 275, qst_cents: 549, total_cents: 6324 },
      { cents: 3500, gst_cents: 175, qst_cents: 349, total_cents: 4024 },
      { cents: 4000, gst_cents: 200, qst_cents: 399, total_cents: 4599 },
      { cents: 2500, gst_cents: 125, qst_cents: 249, total_cents: 2874 },
      { cents: 4500, gst_cents: 225, qst_cents: 449, total_cents: 5174 },
      { cents: 0, gst_cents: 0, qst_cents: 0, total_cents: 0 },
    ]);

    const occupancy = await pool.query<{ duration: number; minutes: number }>(
      `select duration, public.occupancy_minutes(duration) as minutes
       from (values (1), (15), (20), (30), (45), (60)) as v(duration)
       order by duration`,
    );
    expect(occupancy.rows).toEqual([
      { duration: 1, minutes: 15 },
      { duration: 15, minutes: 15 },
      { duration: 20, minutes: 30 },
      { duration: 30, minutes: 30 },
      { duration: 45, minutes: 45 },
      { duration: 60, minutes: 60 },
    ]);
  });

  it('laisse le client déplacer son rendez-vous et refuse le reste', async () => {
    const date = addDays(upcoming(4), 56);
    const mine = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa10';
    const other = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa11';
    const near = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa12';
    const asClient = (sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query(sql, params));
    const savedHours = await pool.query<{ weekday: number; is_open: boolean; open_minute: number; close_minute: number }>(
      `select weekday, is_open, open_minute, close_minute from public.salon_hours order by weekday`,
    );
    const savedSchedules = await pool.query<{ weekday: number; start_minute: number; end_minute: number }>(
      `select weekday, start_minute, end_minute from public.schedules where barber_id = $1 order by weekday`,
      [barberId],
    );
    const restore = async () => {
      for (const row of savedHours.rows) {
        await pool.query(`update public.salon_hours set is_open = $2, open_minute = $3, close_minute = $4 where weekday = $1`, [
          row.weekday,
          row.is_open,
          row.open_minute,
          row.close_minute,
        ]);
      }
      await pool.query(`delete from public.schedules where barber_id = $1`, [barberId]);
      for (const row of savedSchedules.rows) {
        await pool.query(
          `insert into public.schedules (barber_id, weekday, start_minute, end_minute) values ($1, $2, $3, $4)`,
          [barberId, row.weekday, row.start_minute, row.end_minute],
        );
      }
      await pool.query(`delete from public.blocked_slots where reason = 'Pause client'`);
      await pool.query(`delete from public.payments where booking_id = any($1::uuid[])`, [[mine, other, near]]);
      await pool.query(`delete from public.bookings where id = any($1::uuid[])`, [[mine, other, near]]);
    };
    try {
      await pool.query(`update public.barbers set active = true where id = $1`, [barberId]);
      await pool.query(`insert into public.barber_services (barber_id, service_id) values ($1, $2) on conflict do nothing`, [barberId, serviceId]);
      for (const weekday of [2, 3, 4, 5, 6]) {
        await pool.query(
          `insert into public.schedules (barber_id, weekday, start_minute, end_minute)
           values ($1, $2, 540, 1140)
           on conflict (barber_id, weekday) do update set start_minute = 540, end_minute = 1140`,
          [barberId, weekday],
        );
      }
      await pool.query(`update public.salon_hours set is_open = true, open_minute = 0, close_minute = 1440 where weekday = extract(dow from $1::date)::int`, [date]);
      await pool.query(`delete from public.payments where booking_id in (select id from public.bookings where barber_id = $1 and (starts_at at time zone 'America/Toronto')::date = $2::date)`, [barberId, date]);
      await pool.query(`delete from public.bookings where barber_id = $1 and (starts_at at time zone 'America/Toronto')::date = $2::date`, [barberId, date]);
      await insertAt(pool, mine, date, 600);
      await insertAt(pool, other, date, 660);

      const anonExec = await pool.query(`select has_function_privilege('anon', 'public.client_reschedule(uuid, date, integer)', 'execute') as ok`);
      const authExec = await pool.query(`select has_function_privilege('authenticated', 'public.client_reschedule(uuid, date, integer)', 'execute') as ok`);
      expect(anonExec.rows[0].ok).toBe(false);
      expect(authExec.rows[0].ok).toBe(true);
      await expect(withRole(pool, 'anon', {}, (client) => client.query(`select public.client_reschedule($1::uuid, $2::date, 900)`, [mine, date]))).rejects.toThrow(/permission denied/i);
      await expect(asClient(`update public.bookings set starts_at = starts_at + interval '1 day' where id = $1`, [mine])).rejects.toThrow(/permission denied/i);
      await expect(
        withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
          client.query(`select public.client_reschedule($1::uuid, $2::date, 900)`, [mine, date]),
        ),
      ).rejects.toThrow(/introuvable/);

      await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, 660)`, [mine, date])).rejects.toThrow(/n’est pas libre/);
      await pool.query(
        `insert into public.blocked_slots (barber_id, starts_at, ends_at, reason)
         values ($1, ($2::timestamp + make_interval(mins => 720)) at time zone 'America/Toronto', ($2::timestamp + make_interval(mins => 780)) at time zone 'America/Toronto', 'Pause client')`,
        [barberId, date],
      );
      await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, 720)`, [mine, date])).rejects.toThrow(/n’est pas libre/);
      await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, 480)`, [mine, date])).rejects.toThrow(/hors des heures/);
      await pool.query(`update public.salon_hours set is_open = false where weekday = 1`);
      await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, 600)`, [mine, upcoming(1)])).rejects.toThrow(/fermé/);
      await pool.query(`update public.salon_hours set is_open = true, open_minute = 0, close_minute = 1440 where weekday = 1`);

      const freeHour = await pool.query<{ hour: number }>(
        `select h as hour from generate_series(1, 20) h
         where not exists (
           select 1 from public.bookings bk
           where bk.barber_id = $1
             and bk.status in ('en_attente_paiement', 'confirme', 'honore')
             and tstzrange(bk.starts_at, bk.ends_at, '[)') && tstzrange(now() + make_interval(hours => h), now() + make_interval(hours => h, mins => 30), '[)')
         )
         limit 1`,
        [barberId],
      );
      expect(freeHour.rows[0]?.hour).toBeGreaterThan(0);
      await insertAt(pool, near, date, 900);
      await pool.query(
        `update public.bookings
         set starts_at = now() + make_interval(hours => $2), ends_at = now() + make_interval(hours => $2, mins => 30)
         where id = $1`,
        [near, freeHour.rows[0].hour],
      );
      await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, 600)`, [near, date])).rejects.toThrow(/ne peut plus être modifié/);
      const nearStill = await pool.query<{ starts_at: Date }>(`select starts_at from public.bookings where id = $1`, [near]);

      const before = await pool.query<{ starts_at: Date }>(`select starts_at from public.bookings where id = $1`, [mine]);
      await asClient(`select public.client_reschedule($1::uuid, $2::date, 900)`, [mine, date]);
      const after = await pool.query<{ starts_at: Date; payment_method: string; price_cents: number }>(
        `select starts_at, payment_method::text, price_cents from public.bookings where id = $1`,
        [mine],
      );
      expect(after.rows[0].starts_at.toISOString()).not.toBe(before.rows[0].starts_at.toISOString());
      expect(after.rows[0].payment_method).toBe('sur_place');
      expect(after.rows[0].price_cents).toBe(3500);
      expect(nearStill.rows[0].starts_at.toISOString()).toBe(
        (await pool.query<{ starts_at: Date }>(`select starts_at from public.bookings where id = $1`, [near])).rows[0].starts_at.toISOString(),
      );
      const slots = await withRole(pool, 'anon', {}, (client) =>
        client.query<{ data: { startMinute: number; available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [
          serviceId,
          date,
          barberId,
        ]),
      );
      expect(slots.rows[0].data.find((slot) => slot.startMinute === 600)?.available).toBe(true);
      expect(slots.rows[0].data.find((slot) => slot.startMinute === 900)?.available).toBe(false);
      const exceptMine = await asClient(`select public.list_slots($1::uuid, $2::date, $3::uuid, $4::uuid) as data`, [serviceId, date, barberId, mine]);
      const exceptRows = (exceptMine.rows[0] as { data: { startMinute: number; available: boolean }[] }).data;
      expect(exceptRows.find((slot) => slot.startMinute === 900)?.available).toBe(true);
      const exceptOther = await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) =>
        client.query<{ data: { startMinute: number; available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid, $4::uuid) as data`, [
          serviceId,
          date,
          barberId,
          mine,
        ]),
      );
      expect(exceptOther.rows[0].data.find((slot) => slot.startMinute === 900)?.available).toBe(false);
      const audit = await pool.query(`select count(*)::int as n from public.audit_log where action = 'deplacement' and entity_id = $1 and actor_id = $2`, [mine, clientId]);
      expect(audit.rows[0].n).toBe(1);

      for (const weekday of [0, 1, 2, 3, 4, 5, 6]) {
        await pool.query(
          `insert into public.schedules (barber_id, weekday, start_minute, end_minute)
           values ($1, $2, 0, 1440)
           on conflict (barber_id, weekday) do update set start_minute = 0, end_minute = 1440`,
          [barberId, weekday],
        );
      }
      await pool.query(`update public.salon_hours set is_open = true, open_minute = 0, close_minute = 1440`);
      const soon = soonSlot();
      await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, $3)`, [other, soon.date, soon.minute])).rejects.toThrow(/24 h/);
      const otherStill = await pool.query<{ starts_at: Date }>(`select starts_at from public.bookings where id = $1`, [other]);
      expect(otherStill.rows[0].starts_at.toISOString()).toBe(
        (await pool.query<{ starts_at: Date }>(
          `select (($1::timestamp + make_interval(mins => 660)) at time zone 'America/Toronto') as starts_at`,
          [date],
        )).rows[0].starts_at.toISOString(),
      );
    } finally {
      await restore();
    }
  });

  it('ajoute un client sans compte, refuse le doublon et ferme la table au public', async () => {
    const chairA = '20000000-0000-4000-8000-000000000091';
    const chairB = '20000000-0000-4000-8000-000000000092';
    const coiffeurA = '55555555-5555-4555-8555-555555555591';
    const coiffeurB = '55555555-5555-4555-8555-555555555592';
    await pool.query(
      `insert into public.barbers (id, slug, full_name, short_name, specialty, bio, years, photo_path, sort_order)
       values ($1, 'chaise-ajout-a', 'Chaise A', 'A', 'Coupe', 'Bio', 4, 'chaise-ajout-a', 90),
              ($2, 'chaise-ajout-b', 'Chaise B', 'B', 'Coupe', 'Bio', 4, 'chaise-ajout-b', 91)`,
      [chairA, chairB],
    );
    await insertUser(pool, coiffeurA, 'coiffeur.a.ajout@lenanometre.ca', 'Coiffeur A', 'coiffeur', chairA);
    await insertUser(pool, coiffeurB, 'coiffeur.b.ajout@lenanometre.ca', 'Coiffeur B', 'coiffeur', chairB);

    const add = `select public.admin_add_salon_client($1, $2, $3) as data`;
    await expect(
      withRole(pool, 'anon', {}, (client) => client.query(add, ['Camille Roy', '418 555-0177', null])),
    ).rejects.toThrow(/permission denied/i);
    await expect(
      withRole(pool, 'authenticated', { sub: clientId }, (client) => client.query(add, ['Camille Roy', '418 555-0177', null])),
    ).rejects.toThrow(/Accès refusé/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(add, ['Camille Roy', '418 555-0177', null])),
    ).rejects.toThrow(/Vérification renforcée requise/);

    const created = await withRole(pool, 'authenticated', { sub: coiffeurA, aal: 'aal1' }, (client) =>
      client.query<{ data: { id: string; name: string; phone: string | null; email: string | null } }>(add, ['  Camille   Roy ', '1 (418) 555-0177', '']),
    );
    expect(created.rows[0].data).toMatchObject({ name: 'Camille Roy', phone: '418 555-0177', email: null });
    const camilleId = created.rows[0].data.id;

    const byOwner = await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query<{ data: { id: string; email: string | null } }>(add, ['Louis Bergeron', null, 'Louis@Exemple.CA']),
    );
    expect(byOwner.rows[0].data.email).toBe('louis@exemple.ca');
    const louisId = byOwner.rows[0].data.id;

    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query(add, ['Autre', null, 'LOUIS@exemple.ca'])),
    ).rejects.toThrow(/Un client a déjà ce courriel/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query(add, ['Alex', '418 555-0100', 'alex.gagnon@exemple.ca'])),
    ).rejects.toThrow(/Un client a déjà ce courriel/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query(add, ['Sans contact', '   ', '  '])),
    ).rejects.toThrow(/Indique un téléphone ou un courriel/);
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query(add, ['X', '418 555-0101', null])),
    ).rejects.toThrow(/Indique le nom du client/);

    const audit = await pool.query<{ detail: { name?: string } }>(
      `select detail from public.audit_log where action = 'ajout_client' and entity_id = $1`,
      [camilleId],
    );
    expect(audit.rows[0].detail).toEqual({ name: 'Camille Roy' });
    expect(JSON.stringify(audit.rows[0].detail)).not.toContain('418');
    expect(JSON.stringify(audit.rows[0].detail)).not.toContain('@');

    const visibleToB = await withRole(pool, 'authenticated', { sub: coiffeurB }, (client) =>
      client.query<{ data: { id: string }[] }>(`select public.admin_salon_clients() as data`),
    );
    expect(visibleToB.rows[0].data.map((row) => row.id)).toEqual([]);

    const visibleToA = await withRole(pool, 'authenticated', { sub: coiffeurA }, (client) =>
      client.query<{ data: { id: string; name: string; phone: string | null; email: string | null }[] }>(`select public.admin_salon_clients() as data`),
    );
    expect(visibleToA.rows[0].data).toEqual([{ id: camilleId, name: 'Camille Roy', phone: '418 555-0177', email: null }]);

    const ownerList = await withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) =>
      client.query<{ data: { id: string }[] }>(`select public.admin_salon_clients() as data`),
    );
    const ownerIds = ownerList.rows[0].data.map((row) => row.id);
    expect(ownerIds).toContain(camilleId);
    expect(ownerIds).toContain(louisId);

    const filesA = await withRole(pool, 'authenticated', { sub: coiffeurA }, (client) =>
      client.query<{ data: { id: string; points: number | null; spentHtCents: number | null; phone: string | null }[] }>(
        `select public.admin_clients() as data`,
      ),
    );
    const camilleFile = filesA.rows[0].data.find((row) => row.id === `salon:${camilleId}`);
    expect(camilleFile).toMatchObject({ phone: '418 555-0177', points: null, spentHtCents: null });
    expect(filesA.rows[0].data.some((row) => row.id === `salon:${louisId}`)).toBe(false);

    for (const name of ['admin_add_salon_client(text, text, text)', 'admin_salon_clients()']) {
      const anon = await pool.query(`select has_function_privilege('anon', $1, 'execute') as ok`, [`public.${name}`]);
      const authn = await pool.query(`select has_function_privilege('authenticated', $1, 'execute') as ok`, [`public.${name}`]);
      expect(anon.rows[0].ok).toBe(false);
      expect(authn.rows[0].ok).toBe(true);
    }
    const keyFn = await pool.query(`select has_function_privilege('anon', 'public.client_file_key(uuid, uuid, uuid)', 'execute') as anon,
                                            has_function_privilege('authenticated', 'public.client_file_key(uuid, uuid, uuid)', 'execute') as authn`);
    expect(keyFn.rows[0]).toEqual({ anon: false, authn: false });
    const table = await pool.query(
      `select has_table_privilege('anon', 'public.salon_clients', 'select') as anon,
              has_table_privilege('authenticated', 'public.salon_clients', 'select') as authn`,
    );
    expect(table.rows[0]).toEqual({ anon: false, authn: false });
    await expect(
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query(`select * from public.salon_clients`)),
    ).rejects.toThrow(/permission denied/i);

    const seen = await asStaff(pool, clientId, `select coalesce(array_agg(id::text), '{}') as ids from public.salon_clients`);
    expect(seen.rows[0].ids).toEqual([]);
    const own = await asStaff(pool, coiffeurA, `select coalesce(array_agg(id::text), '{}') as ids from public.salon_clients`);
    expect(own.rows[0].ids).toEqual([camilleId]);
    const all = await asStaff(pool, ownerId, `select coalesce(array_agg(id::text order by full_name), '{}') as ids from public.salon_clients`);
    expect(all.rows[0].ids).toEqual([camilleId, louisId]);
  });

  it('ferme une date ou une période, refuse les réservations, et rouvre au retrait', async () => {
    const owner = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal2' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const ownerAal1 = (sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: ownerId, aal: 'aal1' }, (client) => client.query(sql, params));
    const asClient = <T,>(sql: string, params: unknown[] = []) =>
      withRole(pool, 'authenticated', { sub: clientId, aal: 'aal1' }, (client) => client.query<T & pg.QueryResultRow>(sql, params));
    const date = addDays(upcoming(3), 14);
    const week = JSON.stringify([0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: true, openMinute: 0, closeMinute: 1440 })));
    await pool.query(
      `update public.bookings set status = 'annule', cancelled_at = now()
       where client_id = $1 and starts_at > now() and status in ('confirme', 'en_attente_paiement')`,
      [clientId],
    );
    await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
    await owner(`select public.admin_set_salon_hours($1::jsonb, false)`, [week]);

    const add = `select public.admin_add_salon_closure($1::date, $2::date, $3, $4) as id`;
    await expect(ownerAal1(add, [date, date, 'Congé', false])).rejects.toThrow(/Vérification renforcée requise/);
    await expect(asClient(add, [date, date, 'Congé', false])).rejects.toThrow(/Accès refusé/);
    await expect(owner(add, [addDays(date, 2), date, 'Congé', false])).rejects.toThrow(/date de fin doit suivre/);
    await expect(owner(add, ['2020-01-01', '2020-01-02', '', false])).rejects.toThrow(/déjà passée/);
    await expect(owner(add, [date, addDays(date, 366), 'Congé', false])).rejects.toThrow(/trop longue/);

    const closureId = (await owner<{ id: string }>(add, [date, date, 'Vacances', false])).rows[0].id;
    const published = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { closures: { id: string; startsOn: string; endsOn: string; reason: string }[] }[] }>(`select public.salon_public() as data`),
    );
    expect(published.rows[0].data[0].closures).toContainEqual({ id: closureId, startsOn: date, endsOn: date, reason: 'Vacances' });
    const hidden = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: unknown[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, date, barberId]),
    );
    expect(hidden.rows[0].data).toEqual([]);
    const refused = await asClient<{ data: { ok: boolean; error?: string } }>(
      `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
      [serviceId, barberId, date],
    );
    expect(refused.rows[0].data).toEqual({ ok: false, error: 'Le salon est fermé ce jour-là.' });
    await expect(
      pool.query(
        `insert into public.bookings (
           client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
           price_cents, gst_cents, qst_cents, total_cents, payment_method, status
         ) values (
           $1, 'Alex Gagnon', $2, $3,
           ($4::date + time '10:00') at time zone 'America/Toronto',
           ($4::date + time '10:30') at time zone 'America/Toronto',
           30, 3500, 0, 0, 3500, 'sur_place', 'confirme'
         )`,
        [clientId, barberId, serviceId, date],
      ),
    ).rejects.toThrow(/fermé ce jour-là/);
    await expect(owner(add, [date, addDays(date, 1), 'Double', false])).rejects.toThrow(/chevauche/);
    await expect(owner(`select public.admin_remove_salon_closure($1::uuid)`, ['00000000-0000-4000-8000-000000000099'])).rejects.toThrow(/Fermeture introuvable/);

    await owner(`select public.admin_remove_salon_closure($1::uuid)`, [closureId]);
    const reopened = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { startMinute: number; available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, date, barberId]),
    );
    expect(reopened.rows[0].data.some((slot) => slot.available)).toBe(true);
    await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
    const booked = await asClient<{ data: { ok: boolean; id?: string; error?: string } }>(
      `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
      [serviceId, barberId, date],
    );
    expect(booked.rows[0].data.ok).toBe(true);
    const bookingId = booked.rows[0].data.id!;
    await expect(owner(add, [date, addDays(date, 1), 'Vacances', false])).rejects.toThrow(
      new RegExp(`tombent pendant la fermeture \\(1\\).*${bookingId}`),
    );
    const forced = (await owner<{ id: string }>(add, [date, addDays(date, 1), 'Vacances', true])).rows[0].id;
    const kept = await pool.query<{ status: string }>(`select status::text as status from public.bookings where id = $1`, [bookingId]);
    expect(kept.rows[0].status).toBe('confirme');
    await pool.query(`delete from public.booking_attempts where user_id = $1`, [clientId]);
    const stillClosed = await asClient<{ data: { ok: boolean; error?: string } }>(
      `select public.create_booking($1::uuid, $2::uuid, $3::date, 630, 'sur_place'::public.payment_method, false, null) as data`,
      [serviceId, barberId, addDays(date, 1)],
    );
    expect(stillClosed.rows[0].data).toMatchObject({ ok: false, error: 'Le salon est fermé ce jour-là.' });
    await expect(asClient(`select public.client_reschedule($1::uuid, $2::date, 720)`, [bookingId, addDays(date, 1)])).rejects.toThrow(/fermé ce jour-là/);
    const hiddenExcept = await asClient<{ data: unknown[] }>(
      `select public.list_slots($1::uuid, $2::date, $3::uuid, $4::uuid) as data`,
      [serviceId, date, barberId, bookingId],
    );
    expect(hiddenExcept.rows[0].data).toEqual([]);
    await expect(owner(`select public.admin_move($1::uuid, $2::date, 630)`, [bookingId, date])).rejects.toThrow(/fermé ce jour-là/);
    const minute = await pool.query<{ start: number }>(
      `select (extract(hour from starts_at at time zone 'America/Toronto') * 60
        + extract(minute from starts_at at time zone 'America/Toronto'))::int as start
       from public.bookings where id = $1`,
      [bookingId],
    );
    expect(minute.rows[0].start).toBe(600);

    const later = addDays(date, 21);
    const closing = await openSession(pool, { sub: ownerId, aal: 'aal2' });
    const racing = await openSession(pool, { sub: clientId, aal: 'aal1' });
    try {
      await closing.query(add, [later, later, 'Congé', false]);
      const pending = racing.query<{ data: { ok: boolean; error?: string } }>(
        `select public.create_booking($1::uuid, $2::uuid, $3::date, 600, 'sur_place'::public.payment_method, false, null) as data`,
        [serviceId, barberId, later],
      );
      await sleep(300);
      await closing.query('commit');
      expect((await pending).rows[0].data).toMatchObject({ ok: false, error: 'Le salon est fermé ce jour-là.' });
      await racing.query('rollback');
    } finally {
      closing.release();
      racing.release();
    }

    await owner(`select public.admin_remove_salon_closure($1::uuid)`, [forced]);
    await pool.query(`update public.bookings set status = 'annule', cancelled_at = now() where id = $1`, [bookingId]);
    const blockId = (
      await owner<{ id: string }>(`select public.admin_block($1::uuid, $2::date, 600, 660, 'Pause') as id`, [barberId, date])
    ).rows[0].id;
    const closures = await pool.query<{ n: number }>(
      `select count(*)::int as n from public.salon_closures
       where daterange(starts_on, ends_on, '[]') @> $1::date`,
      [date],
    );
    expect(closures.rows[0].n).toBe(0);
    const mixed = await withRole(pool, 'anon', {}, (client) =>
      client.query<{ data: { startMinute: number; available: boolean }[] }>(`select public.list_slots($1::uuid, $2::date, $3::uuid) as data`, [serviceId, date, barberId]),
    );
    expect(mixed.rows[0].data.find((slot) => slot.startMinute === 600)?.available).toBe(false);
    expect(mixed.rows[0].data.some((slot) => slot.available)).toBe(true);
    await owner(`select public.admin_unblock($1::uuid)`, [blockId]);

    const locked = await pool.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where oid = 'public.salon_closures'::regclass`);
    expect(locked.rows[0].relrowsecurity).toBe(true);
    await expect(withRole(pool, 'anon', {}, (client) => client.query(`select * from public.salon_closures`))).rejects.toThrow(/permission denied/i);
    for (const signature of ['public.admin_add_salon_closure(date,date,text,boolean)', 'public.admin_remove_salon_closure(uuid)']) {
      const allowed = await pool.query(`select has_function_privilege('anon', $1, 'execute') as ok`, [signature]);
      expect(allowed.rows[0].ok).toBe(false);
    }
    const config = await pool.query<{ proname: string; cfg: string }>(
      `select p.proname, array_to_string(p.proconfig, ' ') as cfg
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in (
         'admin_add_salon_closure', 'admin_remove_salon_closure', 'salon_date_closed', 'lock_salon_closures', 'reject_booking_on_salon_closure'
       )`,
    );
    expect(config.rows).toHaveLength(5);
    for (const fn of config.rows) {
      expect(fn.cfg, fn.proname).toMatch(/search_path=""/);
    }
  });

  it('ouvre le tableau et enregistre les horaires avec pg_safeupdate', async () => {
    const defs = await pool.query<{ proname: string; def: string }>(
      `select p.proname, pg_get_functiondef(p.oid) as def
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'public' and p.proname in ('admin_dashboard', 'admin_set_salon_hours')
       order by 1`,
    );
    expect(defs.rows.map((row) => row.proname)).toEqual(['admin_dashboard', 'admin_set_salon_hours']);
    for (const row of defs.rows) {
      const deletes = [...row.def.matchAll(/\bdelete\s+from\s+[^;]*;/gi)].map((match) => match[0]);
      expect(deletes, row.proname).not.toEqual([]);
      for (const statement of deletes) {
        expect(statement, row.proname).toMatch(/\bwhere\b/i);
      }
    }

    const client = await pool.connect();
    try {
      let guarded = false;
      for (const library of ['safeupdate', 'pg_safeupdate']) {
        try {
          await client.query(`load '${library}'`);
          guarded = true;
          break;
        } catch {
          // Cette instance Postgres ne fournit pas la bibliothèque.
        }
      }
      await client.query('begin');
      if (guarded) {
        await client.query('create temporary table safeupdate_probe (id int) on commit drop');
        await client.query('savepoint probe');
        let refused = false;
        try {
          await client.query('delete from safeupdate_probe');
        } catch (error) {
          refused = error instanceof Error && /DELETE requires a WHERE clause/.test(error.message);
          await client.query('rollback to savepoint probe');
        }
        expect(refused).toBe(true);
        await client.query('delete from safeupdate_probe where true');
      }
      await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerId]);
      await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
      await client.query(`select set_config('request.jwt.claims', $1, true)`, [
        JSON.stringify({ aal: 'aal2', role: 'authenticated', sub: ownerId }),
      ]);
      await client.query('set local role authenticated');

      const today = torontoToday();
      const first = await client.query<{ data: { booked: number } }>(`select public.admin_dashboard($1::date, 'jour') as data`, [today]);
      const second = await client.query<{ data: { booked: number } }>(`select public.admin_dashboard($1::date, 'jour') as data`, [today]);
      expect(second.rows[0].data).toEqual(first.rows[0].data);

      const week = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({ weekday, open: true, openMinute: 0, closeMinute: 1440 }));
      await client.query(`select public.admin_set_salon_hours($1::jsonb, true)`, [JSON.stringify(week)]);
      await client.query(`select public.admin_set_salon_hours($1::jsonb, true)`, [JSON.stringify(week)]);
    } finally {
      try {
        await client.query('rollback');
      } catch {
        // La transaction est déjà annulée.
      }
      // pg_safeupdate reste chargé dans ce processus Postgres : on ne rend pas la connexion au pool.
      client.release(new Error('session pg_safeupdate'));
    }
  });
});

async function insertUser(pool: pg.Pool, id: string, email: string, name: string, role: string, barber: string | null) {
  await pool.query(
    `insert into auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change_token_new, email_change
    ) values (
      '00000000-0000-0000-0000-000000000000', $1, 'authenticated', 'authenticated', $2, 'x', now(),
      '{}'::jsonb, jsonb_build_object('full_name', $3::text), now(), now(), '', '', '', ''
    )`,
    [id, email, name],
  );
  await pool.query(`update public.profiles set role = $2::public.user_role, full_name = $3, barber_id = $4, active = true where id = $1`, [
    id,
    role,
    name,
    barber,
  ]);
}

/** Date du jour à Toronto, au format AAAA-MM-JJ. */
function torontoToday(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Toronto' }).format(new Date());
}

function addDays(date: string, days: number): string {
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

/** Prochain jour de semaine donné (0 = dimanche), au moins deux jours après aujourd’hui à Toronto. */
function upcoming(weekday: number): string {
  let date = addDays(torontoToday(), 2);
  while (new Date(`${date}T00:00:00Z`).getUTCDay() !== weekday) {
    date = addDays(date, 1);
  }
  return date;
}

async function insertBooking(
  pool: pg.Pool,
  input: {
    id: string;
    clientId: string;
    method: 'en_ligne' | 'sur_place';
    status: string;
    pay: string;
    total: number;
    price: number;
    createdAt?: string;
    offsetHours: number;
  },
) {
  await pool.query(
    `insert into public.bookings (
      id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
      price_cents, gst_cents, qst_cents, total_cents, payment_method, status, created_at
    ) values (
      $1, $2, 'Alex Gagnon', $3, $4, now() + make_interval(hours => $10), now() + make_interval(hours => $10, mins => 30), 30,
      $5, 175, 349, $6, $7::public.payment_method, $8::public.booking_status, coalesce($9::timestamptz, now())
    )`,
    [input.id, input.clientId, barberId, serviceId, input.price, input.total, input.method, input.status, input.createdAt ?? null, input.offsetHours],
  );
  await pool.query(
    `insert into public.payments (booking_id, method, status, amount_cents)
     values ($1, $2::public.payment_method, $3::public.payment_status, $4)`,
    [input.id, input.method, input.pay, input.total],
  );
}

/** Accorde la lecture le temps d'une transaction, pour vérifier la RLS, puis annule. */
async function asStaff(pool: pg.Pool, sub: string, sql: string) {
  const probe = await pool.connect();
  try {
    await probe.query('begin');
    await probe.query('grant select on public.salon_clients to authenticated');
    await probe.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub]);
    await probe.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
    await probe.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ aal: 'aal2', role: 'authenticated', sub }),
    ]);
    await probe.query('set local role authenticated');
    return await probe.query<{ ids: string[] }>(sql);
  } finally {
    await probe.query('rollback');
    probe.release();
  }
}

async function withRole<T>(
  pool: pg.Pool,
  role: 'anon' | 'authenticated' | 'service_role',
  claims: Claims,
  fn: (client: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  const jwtRole = role;
  try {
    await client.query('begin');
    await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [claims.sub ?? '']);
    await client.query(`select set_config('request.jwt.claim.role', $1, true)`, [jwtRole]);
    await client.query(`select set_config('request.jwt.claims', $1, true)`, [
      JSON.stringify({ aal: claims.aal ?? 'aal1', role: jwtRole, sub: claims.sub ?? '' }),
    ]);
    await client.query(`set local role ${role}`);
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }
}

async function openSession(pool: pg.Pool, claims: Claims): Promise<pg.PoolClient> {
  const client = await pool.connect();
  await client.query('begin');
  await client.query(`select set_config('request.jwt.claim.sub', $1, true)`, [claims.sub ?? '']);
  await client.query(`select set_config('request.jwt.claim.role', 'authenticated', true)`);
  await client.query(`select set_config('request.jwt.claims', $1, true)`, [
    JSON.stringify({ aal: claims.aal ?? 'aal1', role: 'authenticated', sub: claims.sub ?? '' }),
  ]);
  await client.query('set local role authenticated');
  return client;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function insertAt(pool: pg.Pool, id: string, date: string, minute: number) {
  await pool.query(
    `insert into public.bookings (
      id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
      price_cents, gst_cents, qst_cents, total_cents, payment_method, status
    ) values (
      $1, $2, 'Alex Gagnon', $3, $4,
      ($5::timestamp + make_interval(mins => $6)) at time zone 'America/Toronto',
      ($5::timestamp + make_interval(mins => $6 + 30)) at time zone 'America/Toronto',
      30, 3500, 175, 349, 4024, 'sur_place', 'confirme'
    )`,
    [id, clientId, barberId, serviceId, date, minute],
  );
}

/** Une heure dans les deux prochaines heures, sur la grille de 15 min, donc à moins de 24 h. */
function soonSlot(): { date: string; minute: number } {
  const parts = zonedParts(new Date(Date.now() + 2 * 60 * 60 * 1000));
  let minute = Math.ceil(parts.minuteOfDay / 15) * 15;
  let date = parts.isoDate;
  if (minute > 1410) {
    minute = 0;
    date = addDays(date, 1);
  }
  return { date, minute };
}
