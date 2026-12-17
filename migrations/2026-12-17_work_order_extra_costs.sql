-- Extra / external costs on a work order (shop fabrication, subcontractors,
-- rentals, transport, permits) that never pass through the technician flow.
-- Each row: our cost + its own markup %; non-billable rows count as cost only.
-- Quotes get free "extra cost" lines so an NTE request can carry them.
-- Case: PJ3363988 (2 x SOR-01 tables, $27,036.96 of mostly external cost).

create table if not exists public.work_order_extra_costs (
  cost_id      uuid primary key default gen_random_uuid(),
  wo_id        uuid not null references public.work_orders(wo_id) on delete cascade,
  category     text not null default 'other'
               check (category in ('external_labor','subcontractor','shop_fabrication','material','rental','equipment','transport','permit','other')),
  description  text not null,
  vendor       text,
  reference    text,                 -- invoice / receipt / PO number
  incurred_on  date,
  cost         numeric(12,2) not null default 0,   -- what it cost EMF
  markup_pct   numeric(5,2)  not null default 0,   -- what we add when billing
  billable     boolean not null default true,
  notes        text,
  created_by   uuid references public.users(user_id),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists idx_work_order_extra_costs_wo on public.work_order_extra_costs(wo_id);

alter table public.work_order_extra_costs enable row level security;
drop policy if exists "extra_costs_select" on public.work_order_extra_costs;
drop policy if exists "extra_costs_insert" on public.work_order_extra_costs;
drop policy if exists "extra_costs_update" on public.work_order_extra_costs;
drop policy if exists "extra_costs_delete" on public.work_order_extra_costs;
create policy "extra_costs_select" on public.work_order_extra_costs for select using (true);
create policy "extra_costs_insert" on public.work_order_extra_costs for insert with check (true);
create policy "extra_costs_update" on public.work_order_extra_costs for update using (true);
create policy "extra_costs_delete" on public.work_order_extra_costs for delete using (true);

-- Quotes: free extra lines [{ "description": "...", "amount": 1234.56 }] and their sum.
alter table public.work_order_quotes
  add column if not exists extra_costs       jsonb         not null default '[]'::jsonb,
  add column if not exists extra_costs_total numeric(12,2) not null default 0;
