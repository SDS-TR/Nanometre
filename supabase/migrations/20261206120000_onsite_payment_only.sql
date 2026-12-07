-- Paiement au salon seulement.
-- Aucune colonne ni table n'est supprimée : les paiements en ligne déjà enregistrés restent.
-- create_booking confirme toujours, payable au salon, même si l'appel envoie en_ligne.
-- L'annulation tardive ne retient plus 50 % sur une carte. Rien n'est prélevé.
-- Si le salon a choisi « dû à la prochaine visite » et que rien n'a été encaissé en ligne,
-- le montant est noté (fee_owing_cents). Une annulation gratuite (> 24 h) d'un paiement
-- en ligne déjà capturé demande encore le remboursement du montant entier.

create or replace function public.create_booking(
  p_service_id uuid,
  p_barber_id uuid,
  p_date date,
  p_start_minute int,
  p_method public.payment_method,
  p_redeem boolean,
  p_promo text default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_name text;
  v_duration int;
  v_price int;
  v_open int;
  v_close int;
  v_sched_from int;
  v_sched_to int;
  v_occupancy int;
  v_dow int;
  v_starts timestamptz;
  v_gst int;
  v_qst int;
  v_total int;
  v_id uuid := gen_random_uuid();
  v_rewards int;
  v_quote jsonb;
  v_discount int := 0;
  v_code text;
  v_booking_status public.booking_status;
  v_payment_status public.payment_status;
begin
  if v_user is null then
    raise exception 'Connecte-toi pour continuer.';
  end if;
  insert into public.booking_attempts (user_id) values (v_user);
  if not exists (select 1 from public.profiles where id = v_user and active) then
    return jsonb_build_object('ok', false, 'error', 'Profil inactif');
  end if;
  if (select email_confirmed_at from auth.users where id = v_user) is null then
    return jsonb_build_object('ok', false, 'error', 'Confirme ton courriel avant de réserver.');
  end if;
  if (select count(*) from public.booking_attempts where user_id = v_user and created_at > now() - interval '1 hour') > 8 then
    return jsonb_build_object('ok', false, 'error', 'Trop de réservations. Réessaie dans une heure.');
  end if;
  if (
    select count(*) from public.bookings
    where client_id = v_user and starts_at > now() and status in ('en_attente_paiement', 'confirme')
  ) >= 3 then
    return jsonb_build_object('ok', false, 'error', 'Tu as déjà trois rendez-vous à venir.');
  end if;
  perform 1 from public.barbers where id = p_barber_id for update;
  select full_name into v_name from public.profiles where id = v_user;
  -- F-3 : lue après le verrou de la chaise et verrouillée (FOR SHARE) : une modification
  -- concurrente de la fiche attend la fin de la réservation, ou la réservation lit la nouvelle valeur.
  select duration_minutes, price_cents into v_duration, v_price
  from public.services where id = p_service_id and active for share;
  if v_duration is null then
    return jsonb_build_object('ok', false, 'error', 'Prestation introuvable.');
  end if;
  if not exists (select 1 from public.barbers where id = p_barber_id and active) then
    return jsonb_build_object('ok', false, 'error', 'Ce coiffeur est inactif.');
  end if;
  if not exists (
    select 1 from public.barber_services where barber_id = p_barber_id and service_id = p_service_id
  ) then
    return jsonb_build_object('ok', false, 'error', 'Ce coiffeur ne fait pas cette prestation.');
  end if;
  v_dow := extract(dow from p_date)::int;
  -- M-1 : ligne du jour relue après le verrou de la chaise, en FOR SHARE :
  -- admin_set_salon_hours (FOR UPDATE) ne peut pas la changer avant notre commit.
  select case when h.is_open then h.open_minute end, case when h.is_open then h.close_minute end
    into v_open, v_close
  from public.salon_hours h where h.weekday = v_dow for share;
  v_occupancy := public.occupancy_minutes(v_duration);
  select s.start_minute, s.end_minute into v_sched_from, v_sched_to
  from public.schedules s where s.barber_id = p_barber_id and s.weekday = v_dow;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'Ce coiffeur ne travaille pas ce jour-là.');
  end if;
  -- Jour fermé : greatest/least ignorent les null, on refuse avant l’intersection.
  if v_open is null then
    return jsonb_build_object('ok', false, 'error', 'Créneau invalide.');
  end if;
  -- Heures du salon ∩ heures du coiffeur.
  v_open := greatest(v_open, v_sched_from);
  v_close := least(v_close, v_sched_to);
  if v_open is null or p_start_minute < v_open or p_start_minute % 15 <> 0 or p_start_minute + v_occupancy > v_close then
    return jsonb_build_object('ok', false, 'error', 'Créneau invalide.');
  end if;
  v_starts := (p_date::timestamp + make_interval(mins => p_start_minute)) at time zone 'America/Toronto';
  if v_starts <= now() then
    return jsonb_build_object('ok', false, 'error', 'Ce créneau est déjà passé.');
  end if;
  if exists (
    select 1 from public.bookings bk
    where bk.barber_id = p_barber_id
      and bk.status in ('en_attente_paiement', 'confirme', 'honore')
      and tstzrange(bk.starts_at, bk.starts_at + make_interval(mins => public.occupancy_minutes(bk.duration_minutes)), '[)')
        && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) or exists (
    select 1 from public.blocked_slots s
    where s.barber_id = p_barber_id
      and tstzrange(s.starts_at, s.ends_at, '[)') && tstzrange(v_starts, v_starts + make_interval(mins => v_occupancy), '[)')
  ) then
    return jsonb_build_object('ok', false, 'error', 'Ce créneau n’est plus libre.');
  end if;
  if not p_redeem and p_promo is not null and length(trim(p_promo)) > 0 then
    if exists (select 1 from public.promo_redemptions where client_id = v_user and code = upper(trim(p_promo))) then
      return jsonb_build_object('ok', false, 'error', 'Tu as déjà utilisé ce code.');
    end if;
    perform 1 from public.promo_codes where upper(code) = upper(trim(p_promo)) for update;
    v_quote := public.validate_promo(p_promo, p_date, v_price);
    if coalesce((v_quote->>'ok')::boolean, false) is not true then
      return jsonb_build_object('ok', false, 'error', coalesce(v_quote->>'error', 'Ce code n’est pas reconnu.'));
    end if;
    v_discount := (v_quote->>'discountCents')::int;
    v_code := v_quote->>'code';
    v_price := greatest(0, v_price - v_discount);
  end if;
  if p_redeem then
    select rewards_available into v_rewards from public.loyalty_accounts where client_id = v_user for update;
    if coalesce(v_rewards, 0) < 1 then
      return jsonb_build_object('ok', false, 'error', 'Aucune coupe offerte à utiliser.');
    end if;
    update public.loyalty_accounts set rewards_available = rewards_available - 1 where client_id = v_user;
    v_price := 0;
    v_discount := 0;
    v_code := null;
  end if;
  select gst_cents, qst_cents, total_cents into v_gst, v_qst, v_total from public.line_taxes(v_price);
  -- p_method reste dans la signature pour les clients déjà déployés.
  -- en_ligne est accepté puis ignoré : la réservation est toujours payable au salon.
  if p_method::text not in ('en_ligne', 'sur_place') then
    return jsonb_build_object('ok', false, 'error', 'Mode de paiement inconnu.');
  end if;
  v_booking_status := 'confirme'::public.booking_status;
  v_payment_status := 'a_encaisser'::public.payment_status;
  insert into public.bookings (
    id, client_id, client_name, barber_id, service_id, starts_at, ends_at, duration_minutes,
    price_cents, gst_cents, qst_cents, total_cents, payment_method, status, loyalty_redeemed,
    promo_code, discount_cents
  ) values (
    v_id, v_user, v_name, p_barber_id, p_service_id, v_starts, v_starts + make_interval(mins => v_duration), v_duration,
    v_price, v_gst, v_qst, v_total, 'sur_place'::public.payment_method,
    v_booking_status,
    p_redeem, v_code, v_discount
  );
  insert into public.payments (booking_id, method, status, amount_cents)
  values (v_id, 'sur_place'::public.payment_method, v_payment_status, v_total);
  if v_code is not null then
    insert into public.promo_redemptions (booking_id, client_id, code) values (v_id, v_user, v_code);
    update public.promo_codes set usage_count = usage_count + 1 where code = v_code;
  end if;
  return jsonb_build_object('ok', true, 'id', v_id, 'totalCents', v_total);
end;
$$;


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
  v_stripe boolean;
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
  v_stripe := p.stripe_payment_intent_id is not null;
  select onsite_late_policy, gst_number, qst_number into v_policy, v_gst_number, v_qst_number from public.salon_settings where id = 1;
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
        when v_paid and v_refund > 0 and v_stripe then 'remboursement_en_cours'::public.payment_status
        when v_paid and v_refund > 0 then 'rembourse'::public.payment_status
        when v_paid then 'paye'::public.payment_status
        else 'echoue'::public.payment_status
      end,
      refunded_cents = v_refund,
      fee_cents = 0
  where booking_id = b.id;
  if v_stripe and v_refund > 0 then
    perform public.enqueue_refund_job(b.id, v_refund, 'refund-' || b.id::text || '-cancel', 'cancel');
  end if;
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
      'refundCents', v_refund,
      'stripe', v_stripe and v_refund > 0,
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
  v_stripe boolean;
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
  v_stripe := p.stripe_payment_intent_id is not null;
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
        when v_paid and v_refund > 0 and v_stripe then 'remboursement_en_cours'::public.payment_status
        when v_paid and v_refund > 0 then 'rembourse'::public.payment_status
        when v_paid then 'paye'::public.payment_status
        else 'echoue'::public.payment_status
      end,
      refunded_cents = v_refund,
      fee_cents = 0
  where booking_id = b.id;
  if v_stripe and v_refund > 0 then
    perform public.enqueue_refund_job(b.id, v_refund, 'refund-' || b.id::text || '-cancel', 'cancel');
  end if;
  if b.loyalty_redeemed and b.client_id is not null then
    update public.loyalty_accounts set rewards_available = rewards_available + 1 where client_id = b.client_id;
  end if;
  insert into public.audit_log (actor_id, action, entity, entity_id, detail)
  values (auth.uid(), 'annulation', 'booking', b.id::text, jsonb_build_object('feeCents', 0, 'owingCents', v_owing, 'refundCents', v_refund, 'stripe', v_stripe and v_refund > 0, 'client', b.client_name));
end;
$$;
