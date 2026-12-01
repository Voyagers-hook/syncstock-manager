-- Website collections (e.g. Christmas Gift Ideas): lists of website products chosen in SyncStock.
-- Additive only. RLS on with no policies: only edge functions (service role) can read or write.
create table if not exists public.web_collections (
  slug text primary key,
  title text not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.web_collection_items (
  id uuid primary key default gen_random_uuid(),
  collection_slug text not null references public.web_collections(slug) on delete cascade,
  sq_product_id text not null,
  product_id uuid,
  position integer not null default 0,
  added_at timestamptz not null default now(),
  unique (collection_slug, sq_product_id)
);
create index if not exists web_collection_items_slug_pos on public.web_collection_items (collection_slug, position);
alter table public.web_collections enable row level security;
alter table public.web_collection_items enable row level security;
insert into public.web_collections (slug, title) values ('christmas-gifts', 'Christmas Gift Ideas') on conflict (slug) do nothing;
