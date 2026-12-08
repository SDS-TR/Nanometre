-- Un paiement déjà noté au salon reste « payé » si le rendez-vous est annulé.
-- Le remboursement éventuel se règle au comptoir, comme pour un ancien paiement en ligne.
-- Rien n’est marqué échoué : le reçu ne disparaît pas de l’encaissé.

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
  v_paid := p.status = 'paye';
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
  v_paid := p.status = 'paye';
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
