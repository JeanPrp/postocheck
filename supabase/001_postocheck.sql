-- PostoCheck — banco de dados da comunidade (Supabase / Postgres)
-- Rode no SQL Editor do Supabase (ou `supabase db push`).
-- Os dados da ANP NÃO ficam aqui: eles são arquivos estáticos gerados pelo pipeline.

-- ===================================================== tabelas
create table if not exists public.reviews (
  id           uuid primary key default gen_random_uuid(),
  station_id   text not null check (station_id ~ '^[0-9]{14}$'),     -- CNPJ do posto
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  stars        int  not null check (stars between 1 and 5),
  texto        text check (char_length(texto) <= 500),
  caminhoneiro boolean not null default false,
  status       text not null default 'publicado' check (status in ('publicado','oculto','removido')),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  unique (station_id, user_id)                                         -- 1 avaliação por pessoa por posto
);
create index if not exists reviews_station on public.reviews (station_id, created_at desc);

create table if not exists public.price_reports (
  id          uuid primary key default gen_random_uuid(),
  station_id  text not null check (station_id ~ '^[0-9]{14}$'),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  fuel        text not null check (fuel in ('gas','gasad','eta','s10','s500','gnv','arla')),
  price       numeric(5,2) not null check (price between 1 and 20),
  photo_path  text,
  status      text not null default 'publicado' check (status in ('publicado','oculto')),
  created_at  timestamptz not null default now()
);
create index if not exists price_station on public.price_reports (station_id, fuel, created_at desc);

create table if not exists public.problem_reports (
  id          uuid primary key default gen_random_uuid(),
  station_id  text not null check (station_id ~ '^[0-9]{14}$'),
  user_id     uuid not null default auth.uid() references auth.users on delete cascade,
  tipo        text not null check (tipo in ('bomba','qualidade','preco','atendimento','fechado','outro')),
  descricao   text check (char_length(descricao) <= 500),
  status      text not null default 'aberto' check (status in ('aberto','confirmado','descartado')),
  created_at  timestamptz not null default now()
);
create index if not exists problems_station on public.problem_reports (station_id, created_at desc);

create table if not exists public.flags (
  review_id  uuid not null references public.reviews on delete cascade,
  user_id    uuid not null default auth.uid() references auth.users on delete cascade,
  motivo     text not null check (motivo in ('ofensivo','falso','spam','dados_pessoais')),
  created_at timestamptz not null default now(),
  primary key (review_id, user_id)
);

-- Moderadores (coloque aqui o seu user_id pelo painel do Supabase)
create table if not exists public.moderators (user_id uuid primary key references auth.users on delete cascade);

create or replace function public.is_moderator() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.moderators where user_id = auth.uid()) $$;

-- ===================================================== proteção contra abuso
-- Limite: 15 envios por pessoa a cada 24 h em cada tabela
create or replace function public.rate_limit() returns trigger
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  execute format('select count(*) from public.%I where user_id = $1 and created_at > now() - interval ''24 hours''', TG_TABLE_NAME)
    into n using new.user_id;
  if n >= 15 then
    raise exception 'Limite diário atingido. Tente de novo amanhã.' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Textos não podem ter links, telefones, e-mails ou CPF (privacidade e spam)
create or replace function public.check_texto() returns trigger
language plpgsql as $$
declare t text := coalesce(to_jsonb(new)->>'texto', to_jsonb(new)->>'descricao', '');
begin
  if t ~* '(https?://|www\.|\.com|@[a-z0-9]|\d{4,5}[- ]?\d{4}|\d{3}\.?\d{3}\.?\d{3}-?\d{2})' then
    raise exception 'Não é permitido incluir links, telefones, e-mails ou documentos no texto.' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Preço da comunidade muito fora do preço da ANP fica oculto até alguém revisar
-- (o app envia o preço oficial de referência em `ref_price` via RPC; aqui só a regra de faixa)

drop trigger if exists rl_reviews on public.reviews;
create trigger rl_reviews before insert on public.reviews for each row execute function public.rate_limit();
drop trigger if exists rl_prices on public.price_reports;
create trigger rl_prices before insert on public.price_reports for each row execute function public.rate_limit();
drop trigger if exists rl_problems on public.problem_reports;
create trigger rl_problems before insert on public.problem_reports for each row execute function public.rate_limit();
drop trigger if exists tx_reviews on public.reviews;
create trigger tx_reviews before insert or update on public.reviews for each row execute function public.check_texto();
drop trigger if exists tx_problems on public.problem_reports;
create trigger tx_problems before insert on public.problem_reports for each row execute function public.check_texto();

-- 3 denúncias de pessoas diferentes escondem o comentário até um moderador revisar
create or replace function public.auto_hide() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select count(*) from public.flags where review_id = new.review_id) >= 3 then
    update public.reviews set status = 'oculto' where id = new.review_id and status = 'publicado';
  end if;
  return new;
end $$;
drop trigger if exists flags_hide on public.flags;
create trigger flags_hide after insert on public.flags for each row execute function public.auto_hide();

-- ===================================================== permissões (RLS)
alter table public.reviews         enable row level security;
alter table public.price_reports   enable row level security;
alter table public.problem_reports enable row level security;
alter table public.flags           enable row level security;
alter table public.moderators      enable row level security;

drop policy if exists r_sel on public.reviews;
create policy r_sel on public.reviews for select using (status = 'publicado' or user_id = auth.uid() or public.is_moderator());
drop policy if exists r_ins on public.reviews;
create policy r_ins on public.reviews for insert to authenticated with check (user_id = auth.uid() and status = 'publicado');
drop policy if exists r_upd on public.reviews;
create policy r_upd on public.reviews for update to authenticated
  using (user_id = auth.uid() or public.is_moderator())
  with check ((user_id = auth.uid() and status = 'publicado') or public.is_moderator());
drop policy if exists r_del on public.reviews;
create policy r_del on public.reviews for delete to authenticated using (user_id = auth.uid() or public.is_moderator());

drop policy if exists p_sel on public.price_reports;
create policy p_sel on public.price_reports for select using (status = 'publicado' or user_id = auth.uid() or public.is_moderator());
drop policy if exists p_ins on public.price_reports;
create policy p_ins on public.price_reports for insert to authenticated with check (user_id = auth.uid() and status = 'publicado');
drop policy if exists p_mod on public.price_reports;
create policy p_mod on public.price_reports for update to authenticated using (public.is_moderator());

-- Relatos de problema são privados: só quem enviou e os moderadores veem
drop policy if exists pr_sel on public.problem_reports;
create policy pr_sel on public.problem_reports for select to authenticated using (user_id = auth.uid() or public.is_moderator());
drop policy if exists pr_ins on public.problem_reports;
create policy pr_ins on public.problem_reports for insert to authenticated with check (user_id = auth.uid() and status = 'aberto');
drop policy if exists pr_mod on public.problem_reports;
create policy pr_mod on public.problem_reports for update to authenticated using (public.is_moderator());

drop policy if exists f_ins on public.flags;
create policy f_ins on public.flags for insert to authenticated with check (user_id = auth.uid());
drop policy if exists f_sel on public.flags;
create policy f_sel on public.flags for select to authenticated using (user_id = auth.uid() or public.is_moderator());

drop policy if exists m_sel on public.moderators;
create policy m_sel on public.moderators for select to authenticated using (user_id = auth.uid());

-- ===================================================== leituras para o app
-- Resumo por posto (média de estrelas, nº de relatos recentes, últimos preços da comunidade)
create or replace function public.station_summaries(ids text[])
returns table (station_id text, rating_avg numeric, rating_n int, problems_90d int, prices jsonb)
language sql stable security definer set search_path = public as $$
  with r as (
    select station_id, round(avg(stars)::numeric, 2) a, count(*)::int n
    from reviews where status = 'publicado' and station_id = any(ids) group by 1
  ), pr as (
    select station_id, count(distinct user_id)::int n
    from problem_reports where status <> 'descartado' and created_at > now() - interval '90 days'
      and station_id = any(ids) group by 1
  ), lp as (
    select distinct on (station_id, fuel) station_id, fuel, price, created_at
    from price_reports where status = 'publicado' and created_at > now() - interval '15 days'
      and station_id = any(ids)
    order by station_id, fuel, created_at desc
  ), p as (
    select station_id, jsonb_object_agg(fuel, jsonb_build_object('v', price, 'd', created_at)) j from lp group by 1
  )
  select s.id, r.a, coalesce(r.n, 0), coalesce(pr.n, 0), p.j
  from unnest(ids) s(id)
  left join r on r.station_id = s.id
  left join pr on pr.station_id = s.id
  left join p on p.station_id = s.id
  where r.n is not null or pr.n is not null or p.j is not null;
$$;
grant execute on function public.station_summaries(text[]) to anon, authenticated;

-- LGPD: a pessoa apaga tudo o que enviou
create or replace function public.delete_my_data() returns void
language sql security definer set search_path = public as $$
  delete from public.flags where user_id = auth.uid();
  delete from public.reviews where user_id = auth.uid();
  delete from public.price_reports where user_id = auth.uid();
  delete from public.problem_reports where user_id = auth.uid();
$$;
grant execute on function public.delete_my_data() to authenticated;

-- ===================================================== fotos de preço
insert into storage.buckets (id, name, public) values ('fotos-preco', 'fotos-preco', false)
on conflict (id) do nothing;
drop policy if exists foto_ins on storage.objects;
create policy foto_ins on storage.objects for insert to authenticated
  with check (bucket_id = 'fotos-preco' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists foto_sel on storage.objects;
create policy foto_sel on storage.objects for select to authenticated
  using (bucket_id = 'fotos-preco' and ((storage.foldername(name))[1] = auth.uid()::text or public.is_moderator()));
