-- Run this SQL in Supabase Dashboard -> SQL Editor

create table if not exists kw_sites (
  id text primary key,
  name text,
  location text,
  details text,
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists kw_work (
  id text primary key,
  name text,
  site text,
  status text,
  priority text,
  work_date date,
  note text,
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists kw_quotes (
  id text primary key,
  name text,
  site text,
  status text,
  revisions jsonb not null default '[]'::jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);

create table if not exists kw_pdfs (
  id text primary key,
  site text,
  pdf_path text,
  files jsonb not null default '[]'::jsonb,
  deleted boolean not null default false,
  updated_at timestamptz not null default now()
);

-- If kw_pdfs already exists, safely add pdf_path column:
alter table kw_pdfs add column if not exists pdf_path text;

-- Enable Row Level Security
alter table kw_sites enable row level security;
alter table kw_work enable row level security;
alter table kw_quotes enable row level security;
alter table kw_pdfs enable row level security;

-- Drop old policies if re-running
drop policy if exists "auth_all_sites" on kw_sites;
drop policy if exists "auth_all_work" on kw_work;
drop policy if exists "auth_all_quotes" on kw_quotes;
drop policy if exists "auth_all_pdfs" on kw_pdfs;

-- Allow authenticated users full access
create policy "auth_all_sites" on kw_sites for all to authenticated using (true) with check (true);
create policy "auth_all_work" on kw_work for all to authenticated using (true) with check (true);
create policy "auth_all_quotes" on kw_quotes for all to authenticated using (true) with check (true);
create policy "auth_all_pdfs" on kw_pdfs for all to authenticated using (true) with check (true);
