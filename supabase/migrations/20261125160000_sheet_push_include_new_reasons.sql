-- The Clubhouse sheet push sends SyncStock's own point changes. Include the newer ledger
-- reasons too: automatic sign-up points, refund clawbacks and points shop spends.
create or replace function public.syncstock_points(p_member uuid)
returns integer language sql stable security definer set search_path to 'public' as $$
  select coalesce(sum(change),0)::int from points_ledger
   where member_id = p_member and reason in ('order','manual','expiry','referral','signup','refund','redeem');
$$;
