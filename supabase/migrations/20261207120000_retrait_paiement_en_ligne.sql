-- Plus aucun encaissement ni remboursement automatique.
-- La valeur d'enum en_ligne reste : les anciennes réservations restent lisibles.
-- Une annulation ne crée plus de travail. Le remboursement éventuel se règle au salon.
-- Les files refund_jobs, stripe_events et stripe_intent_jobs, ainsi que les colonnes
-- stripe_payment_intent_id et stripe_refund_cents, sont supprimées.

create or replace function public.cancel_booking(p_booking uuid)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings%rowtype;
  p public.payments%rowtype;
  v_within boolean;
  v_paid boolean;
  v_fee_dollars numeric;
  v_refund int := 0;
  v_gst_number text;
  v_qst_number text;
  v_policy text;
  v_owing int := 0;
begin
  select * into b from public.bookings where id = p_booking and client_id = auth.uid() for update;
  if not found then
    raise exception 'Rendez-vous introuvable.';
  end if;
  select * into p from public.payments where booking_id = b.id for update;
  if b.status in ('annule', 'annule_tardif') then
    raise exception 'Ce rendez-vous est déjà annulé.';
  end if;
  if b.status = 'honore' or b.starts_at <= now() then
    raise exception 'Ce rendez-vous ne peut plus être annulé.';
  end if;
  v_within := b.starts_at - now() < interval '24 hours';
  v_paid := b.payment_method = 'en_ligne' and p.status = 'paye';
  select onsite_late_policy, gst_number, qst_number into v_policy, v_gst_number, v_qst_number from public.salon_settings where id = 1;
  perform public.release_promo(b.id);
  if v_within and not v_paid and v_policy = 'a_la_prochaine' then
    v_fee_dollars := round((b.price_cents::numeric / 100) * 0.5, 2);
    v_owing := (v_fee_dollars * 100)::int;
  end if;
  -- Montant que le salon rendra au comptoir, s'il y a lieu. Rien n'est marqué remboursé.
  v_refund := case when not v_within and v_paid then b.total_cents else 0 end;
  update public.bookings
  set status = 'annule', cancelled_at = now(), loyalty_redeemed = false, fee_owing_cents = v_owing
  where id = b.id;
  update public.payments
  set status = case
        when v_paid then 'paye'::public.payment_status
        else 'echoue'::public.payment_status
      end,
      fee_cents = 0
  where booking_id = b.id;
  if b.loyalty_redeemed then
    update public.loyalty_accounts set rewards_available = rewards_available + 1 where client_id = auth.uid();
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (
    auth.uid(),
    'cancellation',
    'booking',
    b.id::text,
    jsonb_build_object(
      'within24h', v_within,
      'feeCents', 0,
      'owingCents', v_owing,
      'refundCents', 0,
      'salonRefundCents', v_refund,
      'gstNumber', v_gst_number,
      'qstNumber', v_qst_number
    )
  );
  return b.id;
end;
$$;

create or replace function public.admin_cancel(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings%rowtype;
  p public.payments%rowtype;
  v_within boolean;
  v_paid boolean;
  v_fee_dollars numeric;
  v_refund int := 0;
  v_policy text;
  v_owing int := 0;
begin
  perform public.assert_staff('cancelClient');
  select * into b from public.bookings where id = p_booking for update;
  if not found then
    raise exception 'Rendez-vous introuvable.';
  end if;
  select * into p from public.payments where booking_id = b.id for update;
  if b.status in ('annule', 'annule_tardif') then
    raise exception 'Ce rendez-vous est déjà annulé.';
  end if;
  if b.status = 'honore' or b.starts_at <= now() then
    raise exception 'Ce rendez-vous ne peut plus être annulé.';
  end if;
  v_within := b.starts_at - now() < interval '24 hours';
  v_paid := b.payment_method = 'en_ligne' and p.status = 'paye';
  select onsite_late_policy into v_policy from public.salon_settings where id = 1;
  perform public.release_promo(b.id);
  if v_within and not v_paid and v_policy = 'a_la_prochaine' then
    v_fee_dollars := round((b.price_cents::numeric / 100) * 0.5, 2);
    v_owing := (v_fee_dollars * 100)::int;
  end if;
  v_refund := case when not v_within and v_paid then b.total_cents else 0 end;
  update public.bookings
  set status = 'annule', cancelled_at = now(), loyalty_redeemed = false, fee_owing_cents = v_owing
  where id = b.id;
  update public.payments
  set status = case
        when v_paid then 'paye'::public.payment_status
        else 'echoue'::public.payment_status
      end,
      fee_cents = 0
  where booking_id = b.id;
  if b.loyalty_redeemed and b.client_id is not null then
    update public.loyalty_accounts set rewards_available = rewards_available + 1 where client_id = b.client_id;
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (
    auth.uid(),
    'annulation',
    'booking',
    b.id::text,
    jsonb_build_object(
      'feeCents', 0,
      'owingCents', v_owing,
      'refundCents', 0,
      'salonRefundCents', v_refund,
      'client', b.client_name
    )
  );
end;
$$;

-- Le propriétaire note au grand livre un frais qu'il rend au salon. Aucun travail n'est créé.
create or replace function public.admin_refund_fee(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_fee int;
  v_name text;
begin
  perform public.assert_staff('refund');
  select fee_cents, (select client_name from public.bookings where id = p_booking)
  into v_fee, v_name
  from public.payments where booking_id = p_booking;
  if coalesce(v_fee, 0) <= 0 then
    raise exception 'Aucun frais à rembourser.';
  end if;
  update public.payments
  set refunded_cents = refunded_cents + fee_cents,
      fee_cents = 0,
      fee_gst_cents = 0,
      fee_qst_cents = 0,
      fee_ht_cents = 0,
      status = 'rembourse'::public.payment_status
  where booking_id = p_booking;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'remboursement_frais', 'booking', p_booking::text, jsonb_build_object('feeCents', v_fee, 'client', v_name));
end;
$$;

create or replace function public.apply_promo(p_booking uuid, p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  b public.bookings%rowtype;
  v_quote jsonb;
  v_discount int;
  v_net int;
  v_tax record;
begin
  if auth.uid() is null then
    raise exception 'Connecte-toi pour continuer.';
  end if;
  select * into b from public.bookings where id = p_booking and client_id = auth.uid() for update;
  if not found or b.status <> 'en_attente_paiement' or b.promo_code is not null then
    raise exception 'Ce code ne peut pas être appliqué.';
  end if;
  if exists (select 1 from public.promo_redemptions where client_id = auth.uid() and code = upper(trim(p_code))) then
    raise exception 'Tu as déjà utilisé ce code.';
  end if;
  perform 1 from public.promo_codes where upper(code) = upper(trim(p_code)) for update;
  v_quote := public.validate_promo(p_code, (b.starts_at at time zone 'America/Toronto')::date, b.price_cents + b.discount_cents);
  if coalesce((v_quote->>'ok')::boolean, false) is not true then
    raise exception '%', coalesce(v_quote->>'error', 'Ce code n’est pas reconnu.');
  end if;
  v_discount := (v_quote->>'discountCents')::int;
  v_net := greatest(0, b.price_cents + b.discount_cents - v_discount);
  select * into v_tax from public.line_taxes(v_net);
  update public.bookings
  set price_cents = v_net, discount_cents = v_discount, promo_code = v_quote->>'code',
      gst_cents = v_tax.gst_cents, qst_cents = v_tax.qst_cents, total_cents = v_tax.total_cents
  where id = b.id;
  update public.payments set amount_cents = v_tax.total_cents where booking_id = b.id;
  insert into public.promo_redemptions (booking_id, client_id, code) values (b.id, auth.uid(), v_quote->>'code');
  update public.promo_codes set usage_count = usage_count + 1 where code = v_quote->>'code';
  return b.id;
end;
$$;

create or replace function public.abandon_checkout(p_booking uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_redeem boolean;
begin
  select b.loyalty_redeemed
  into v_redeem
  from public.bookings b
  where b.id = p_booking and b.client_id = auth.uid() and b.status = 'en_attente_paiement';
  if not found then
    return;
  end if;
  perform public.release_promo(p_booking);
  if v_redeem then
    update public.loyalty_accounts
    set rewards_available = rewards_available + 1
    where client_id = auth.uid();
  end if;
  delete from public.bookings where id = p_booking;
end;
$$;

create or replace function public.prepare_account_deletion(p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row record;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Accès refusé' using errcode = '42501';
  end if;
  if exists (select 1 from public.profiles where id = p_user and role = 'proprietaire' and active)
     and (select count(*) from public.profiles where role = 'proprietaire' and active and id <> p_user) < 1 then
    raise exception 'Il doit rester au moins un propriétaire actif.';
  end if;
  for row in
    select b.id, b.loyalty_redeemed, p.status as pay_status, b.status
    from public.bookings b
    join public.payments p on p.booking_id = b.id
    where b.client_id = p_user
      and b.starts_at > now()
      and b.status in ('en_attente_paiement', 'confirme')
    for update of b
  loop
    perform public.release_promo(row.id);
    if row.loyalty_redeemed then
      update public.loyalty_accounts set rewards_available = rewards_available + 1 where client_id = p_user;
    end if;
    update public.bookings set status = 'annule', cancelled_at = now(), loyalty_redeemed = false where id = row.id;
    -- Un paiement déjà encaissé en ligne reste « payé » : le salon le rend au comptoir.
    if row.pay_status is distinct from 'paye' then
      update public.payments set status = 'echoue', refunded_cents = 0 where booking_id = row.id;
    end if;
  end loop;
  return '[]'::jsonb;
end;
$$;

create or replace function public.expire_stale_checkouts()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  row record;
  v_result jsonb := '[]'::jsonb;
begin
  if auth.role() is distinct from 'service_role' then
    raise exception 'Accès refusé' using errcode = '42501';
  end if;
  perform set_config('nanometre.skip_cancel_notice', '1', true);
  for row in
    select b.id, b.loyalty_redeemed, b.client_id
    from public.bookings b
    where b.status = 'en_attente_paiement' and b.created_at < now() - interval '15 minutes'
    for update of b
  loop
    perform public.release_promo(row.id);
    if row.loyalty_redeemed and row.client_id is not null then
      update public.loyalty_accounts set rewards_available = rewards_available + 1 where client_id = row.client_id;
    end if;
    update public.bookings set status = 'annule', cancelled_at = now(), loyalty_redeemed = false where id = row.id;
    update public.payments set status = 'echoue' where booking_id = row.id and status = 'en_attente';
    v_result := v_result || jsonb_build_array(row.id);
  end loop;
  return v_result;
end;
$$;

drop function if exists public.confirm_online_payment(uuid, text, int, text);
drop function if exists public.confirm_online_payment(uuid);
drop function if exists public.sync_stripe_refund(text, int);
drop function if exists public.enqueue_refund_job(uuid, int, text, text);
drop function if exists public.claim_stripe_event(text);
drop function if exists public.finish_stripe_event(text, boolean);
drop function if exists public.claim_refund_jobs();
drop function if exists public.claim_refund_job(text);
drop function if exists public.mark_refund_job(text, boolean, text);
drop function if exists public.pending_refund_jobs(uuid);
drop function if exists public.alert_stale_refunds();
drop function if exists public.claim_intent_jobs();
drop function if exists public.mark_intent_job(uuid, text, boolean, text);
drop function if exists public.service_begin_abandon(uuid, uuid);
drop function if exists public.service_finish_abandon(uuid, uuid, boolean);

drop table if exists public.stripe_intent_jobs;
drop table if exists public.refund_jobs;
drop table if exists public.stripe_events;

alter table public.payments drop column if exists stripe_payment_intent_id;
alter table public.payments drop column if exists stripe_refund_cents;
