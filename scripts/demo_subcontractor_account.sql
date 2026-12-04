-- =============================================================================
-- Demo account for the Subcontractor Portal (workshop) — fictional data only
--   Login:  demo.portal@example.com   PIN 2468
--   Sub:    Alex Rivera, "Rivera Electric Services LLC" (fictional)
-- Only the sub's OWN business: customers, estimates, invoices to other
-- clients, payments, timer, expenses, mileage. NO work orders, NO EMF hours,
-- NO EMF invoices — nothing shows up in EMF's dispatch, review or payroll.
-- Customer e-mails use example.com (reserved, never delivered).
-- Re-runnable: running it again resets the demo to this state.
-- =============================================================================

-- helper: one other-client invoice with its lines → invoice_id
CREATE OR REPLACE FUNCTION pg_temp.demo_invoice(
  p_uid uuid, p_cust uuid, p_status text, p_start date, p_end date,
  p_sent timestamptz, p_paid timestamptz, p_lines jsonb, p_estimate uuid DEFAULT NULL)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE
  v_id uuid; v_total numeric; c record;
BEGIN
  SELECT * INTO c FROM public.contractor_customers WHERE customer_id = p_cust;
  SELECT round(sum((l->>'q')::numeric * (l->>'r')::numeric), 2) INTO v_total FROM jsonb_array_elements(p_lines) l;
  INSERT INTO public.subcontractor_invoices (
    user_id, invoice_number, client_type, customer_id, estimate_id,
    client_name, client_address, client_city, client_state, client_zip, client_email,
    period_start, period_end,
    total_regular_hours, total_ot_hours, total_hours_amount, total_miles, total_mileage_amount, total_tech_material,
    total_line_items_amount, grand_total, status, sent_to_email, sent_at, paid_at, amount_paid)
  VALUES (
    p_uid, public.next_subcontractor_invoice_number(p_uid, 'AR'), 'other', p_cust, p_estimate,
    c.name, c.address, c.city, c.state, c.zip, c.email,
    p_start, p_end, 0, 0, 0, 0, 0, 0,
    v_total, v_total, p_status, c.email, p_sent, p_paid, 0)
  RETURNING invoice_id INTO v_id;
  INSERT INTO public.subcontractor_invoice_items (invoice_id, item_type, description, quantity, rate, amount)
  SELECT v_id, 'custom', l->>'d', (l->>'q')::numeric, (l->>'r')::numeric, round((l->>'q')::numeric * (l->>'r')::numeric, 2)
  FROM jsonb_array_elements(p_lines) l;
  RETURN v_id;
END $f$;

-- helper: one estimate with its lines → estimate_id
CREATE OR REPLACE FUNCTION pg_temp.demo_estimate(
  p_uid uuid, p_no text, p_cust uuid, p_title text, p_status text, p_valid date,
  p_sent timestamptz, p_decided timestamptz, p_notes text, p_lines jsonb)
RETURNS uuid LANGUAGE plpgsql AS $f$
DECLARE v_id uuid; c record;
BEGIN
  SELECT * INTO c FROM public.contractor_customers WHERE customer_id = p_cust;
  INSERT INTO public.contractor_estimates (user_id, estimate_number, customer_id, client_name, client_address, client_city,
    client_state, client_zip, client_email, title, notes, valid_until, total, status, sent_at, sent_to_email, decided_at, created_at)
  SELECT p_uid, p_no, p_cust, c.name, c.address, c.city, c.state, c.zip, c.email, p_title, p_notes, p_valid,
         round(sum((l->>'q')::numeric * (l->>'r')::numeric), 2), p_status, p_sent,
         CASE WHEN p_sent IS NOT NULL THEN c.email END, p_decided, COALESCE(p_sent, now()) - interval '1 day'
  FROM jsonb_array_elements(p_lines) l
  RETURNING estimate_id INTO v_id;
  INSERT INTO public.contractor_estimate_items (estimate_id, position, description, quantity, rate, amount)
  SELECT v_id, (o - 1)::int, l->>'d', (l->>'q')::numeric, (l->>'r')::numeric, round((l->>'q')::numeric * (l->>'r')::numeric, 2)
  FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS t(l, o);
  RETURN v_id;
END $f$;

DO $$
DECLARE
  v_email text := 'demo.portal@example.com';
  v_uid uuid;
  c1 uuid; c2 uuid; c3 uuid; c4 uuid;
  i1 uuid; i2 uuid; i3 uuid; i4 uuid; i5 uuid;
  e1 uuid;
BEGIN
  -- ── user (role 'subcontractor' keeps it out of the tech/helper lists) ──
  SELECT user_id INTO v_uid FROM public.users WHERE lower(email) = v_email;
  IF v_uid IS NULL THEN
    BEGIN
      INSERT INTO public.users (first_name, last_name, email, role, is_active)
      VALUES ('Alex', 'Rivera', v_email, 'subcontractor', true) RETURNING user_id INTO v_uid;
    EXCEPTION WHEN OTHERS THEN
      INSERT INTO public.users (first_name, last_name, email, role, is_active)
      VALUES ('Alex', 'Rivera', v_email, 'helper', true) RETURNING user_id INTO v_uid;
      RAISE NOTICE 'role "subcontractor" not allowed here — demo user created as helper (it will show in helper lists)';
    END;
  ELSE
    UPDATE public.users SET is_active = true, first_name = 'Alex', last_name = 'Rivera' WHERE user_id = v_uid;
  END IF;

  -- ── reset earlier demo data ──
  DELETE FROM public.contractor_invoice_payments WHERE user_id = v_uid;
  DELETE FROM public.contractor_time_entries WHERE user_id = v_uid;
  UPDATE public.contractor_estimates SET invoice_id = NULL WHERE user_id = v_uid;
  DELETE FROM public.subcontractor_invoice_items WHERE invoice_id IN (SELECT invoice_id FROM public.subcontractor_invoices WHERE user_id = v_uid);
  DELETE FROM public.subcontractor_invoices WHERE user_id = v_uid;
  DELETE FROM public.contractor_estimates WHERE user_id = v_uid;
  DELETE FROM public.contractor_customers WHERE user_id = v_uid;
  DELETE FROM public.contractor_tax_records WHERE user_id = v_uid;
  DELETE FROM public.contractor_trips WHERE user_id = v_uid;
  DELETE FROM public.subcontractor_profiles WHERE user_id = v_uid;

  -- ── profile (PIN 2468) ──
  INSERT INTO public.subcontractor_profiles (user_id, is_enabled, subscription_status, hourly_rate, ot_rate, mileage_rate,
    business_name, business_address, pin_hash, language, reminder_days, tax_set_aside_pct, updated_at)
  VALUES (v_uid, true, 'trial', 45.00, 67.50, 0.70,
    'Rivera Electric Services LLC', E'1200 Demo Lane\nLexington, SC 29072',
    'scrypt$JQ8aveXjWsmQzJbBLBR95g==$JxJJnWUxvbcOFAECnROPDW3qLsMrRR0ciWQLPElfXT4=', 'en', 14, 12, now());

  -- ── customers ──
  INSERT INTO public.contractor_customers (user_id, name, address, city, state, zip, email, phone, hourly_rate, notes)
  VALUES (v_uid, 'Riverside Dental Group', '410 Harbor Dr', 'Columbia', 'SC', '29201', 'office@riverside-dental.example.com', '803-555-0141', 65, 'Office manager: Karen')
  RETURNING customer_id INTO c1;
  INSERT INTO public.contractor_customers (user_id, name, address, city, state, zip, email, phone, hourly_rate, notes)
  VALUES (v_uid, 'Lakeview Apartments LLC', '88 Lakeview Ct', 'Lexington', 'SC', '29072', 'maintenance@lakeview-apts.example.com', '803-555-0177', 55, 'Unit turnovers — key at leasing office')
  RETURNING customer_id INTO c2;
  INSERT INTO public.contractor_customers (user_id, name, address, city, state, zip, email, phone, hourly_rate, notes)
  VALUES (v_uid, 'Palmetto Brewing Co.', '2 Mill St', 'West Columbia', 'SC', '29169', 'ops@palmetto-brewing.example.com', '803-555-0123', 60, NULL)
  RETURNING customer_id INTO c3;
  INSERT INTO public.contractor_customers (user_id, name, address, city, state, zip, email, phone, hourly_rate, notes)
  VALUES (v_uid, 'Smith Residence', '57 Oak Hollow Rd', 'Irmo', 'SC', '29063', 'j.smith@example.com', '803-555-0199', NULL, 'Homeowner')
  RETURNING customer_id INTO c4;

  -- ── estimates ──
  e1 := pg_temp.demo_estimate(v_uid, 'EST-2026-AR-001', c1, 'Emergency lighting upgrade', 'accepted', '2026-12-18',
    '2026-11-18 10:15-05', '2026-11-25 14:02-05', '50% deposit on approval. Materials may change with supplier prices.',
    '[{"d":"Exit sign & emergency light replacement (12 fixtures)","q":1,"r":1450},{"d":"Annual 90-minute test report","q":1,"r":150}]');
  PERFORM pg_temp.demo_estimate(v_uid, 'EST-2026-AR-002', c3, 'Brewhouse 480V circuit for new fermenter', 'sent', '2026-12-28',
    '2026-11-28 09:40-05', NULL, 'Shutdown of panel B required — schedule with operations.',
    '[{"d":"Labor — new 480V circuit, conduit run 90 ft","q":20,"r":60},{"d":"Materials — breaker, wire, conduit, disconnect","q":1,"r":2350}]');
  PERFORM pg_temp.demo_estimate(v_uid, 'EST-2026-AR-003', c2, 'Parking lot pole lights (4)', 'draft', '2027-01-15',
    NULL, NULL, NULL,
    '[{"d":"LED pole light head, installed","q":4,"r":850},{"d":"Bucket lift rental (1 day)","q":1,"r":450}]');
  PERFORM pg_temp.demo_estimate(v_uid, 'EST-2026-AR-004', c4, 'Whole-house generator hookup', 'declined', '2026-10-31',
    '2026-10-06 16:20-04', '2026-10-20 11:00-04', NULL,
    '[{"d":"Generator interlock + inlet, permit included","q":1,"r":2800}]');

  -- ── invoices to own customers ──
  i1 := pg_temp.demo_invoice(v_uid, c1, 'paid', '2026-03-02', '2026-03-06', '2026-03-09 08:30-05', '2026-03-30 12:00-04',
    '[{"d":"Lighting retrofit — LED troffers (labor)","q":16,"r":65},{"d":"Materials — 24 LED troffers","q":1,"r":1860}]');
  i2 := pg_temp.demo_invoice(v_uid, c3, 'paid', '2026-08-18', '2026-08-20', '2026-08-21 17:05-04', '2026-09-15 12:00-04',
    '[{"d":"Panel upgrade to 200A (labor)","q":12,"r":60},{"d":"Materials — panel, breakers, grounding","q":1,"r":1240}]');
  i3 := pg_temp.demo_invoice(v_uid, c2, 'sent', '2026-11-03', '2026-11-07', '2026-11-10 07:45-05', NULL,
    '[{"d":"Unit turnover electrical repairs (6 units)","q":18,"r":55},{"d":"Smoke detectors, installed","q":12,"r":38}]');
  i4 := pg_temp.demo_invoice(v_uid, c4, 'sent', '2026-11-10', '2026-11-10', '2026-11-12 18:10-05', NULL,
    '[{"d":"Service call — breaker tripping, replaced GFCI","q":2,"r":75},{"d":"Trip charge","q":1,"r":45}]');
  i5 := pg_temp.demo_invoice(v_uid, c1, 'draft', '2026-12-01', '2026-12-01', NULL, NULL,
    '[{"d":"Exit sign & emergency light replacement (12 fixtures)","q":1,"r":1450},{"d":"Annual 90-minute test report","q":1,"r":150}]', e1);
  UPDATE public.contractor_estimates SET status = 'invoiced', invoice_id = i5 WHERE estimate_id = e1;

  -- ── payments (one part payment on the Lakeview invoice) ──
  INSERT INTO public.contractor_invoice_payments (invoice_id, user_id, amount, paid_on, method, reference, auto) VALUES
    (i1, v_uid, 2900.00, '2026-03-30', 'ach',   'ACH 88213', false),
    (i2, v_uid, 1000.00, '2026-09-02', 'check', '4471',      false),
    (i2, v_uid,  960.00, '2026-09-15', 'check', '4502',      false),
    (i3, v_uid,  600.00, '2026-11-24', 'zelle', 'ZL-2291',   false);
  UPDATE public.subcontractor_invoices i SET amount_paid = s.total
  FROM (SELECT invoice_id, sum(amount) total FROM public.contractor_invoice_payments WHERE user_id = v_uid GROUP BY invoice_id) s
  WHERE s.invoice_id = i.invoice_id;

  -- ── timer: unbilled time (Lakeview + Palmetto) ──
  INSERT INTO public.contractor_time_entries (user_id, customer_id, started_at, ended_at, minutes, description, rate) VALUES
    (v_uid, c2, '2026-12-01 08:00-05', '2026-12-01 11:00-05', 180, 'Unit 14 — outlets and switches', 55),
    (v_uid, c2, '2026-12-02 08:30-05', '2026-12-02 12:30-05', 240, 'Unit 9 — ceiling fan + 3-way switch', 55),
    (v_uid, c2, '2026-12-03 13:00-05', '2026-12-03 15:30-05', 150, 'Laundry room GFCI circuit', 55),
    (v_uid, c3, '2026-12-04 07:30-05', '2026-12-04 09:00-05',  90, 'Walk-through for fermenter circuit', 60);

  -- ── own trips (mileage log). The Taxes page turns Aug, Nov and Dec into
  --    monthly Mileage entries by itself, so those months get no fixed entry below ──
  INSERT INTO public.contractor_trips (user_id, trip_date, miles, purpose, from_place, to_place) VALUES
    (v_uid, '2026-08-04', 46.0, 'Riverside Dental — service call', 'Lexington', 'Columbia'),
    (v_uid, '2026-08-11', 38.5, 'Lakeview Apartments — unit turnovers', 'Lexington', 'Lexington'),
    (v_uid, '2026-08-18', 64.0, 'Palmetto Brewing — panel upgrade', 'Lexington', 'West Columbia'),
    (v_uid, '2026-08-19', 312.0, 'Myrtle Beach job (round trip)', 'Lexington', 'Myrtle Beach'),
    (v_uid, '2026-08-20', 64.0, 'Palmetto Brewing — panel upgrade, day 3', 'Lexington', 'West Columbia'),
    (v_uid, '2026-11-03', 38.5, 'Lakeview Apartments — unit turnovers', 'Lexington', 'Lexington'),
    (v_uid, '2026-11-05', 38.5, 'Lakeview Apartments — unit turnovers', 'Lexington', 'Lexington'),
    (v_uid, '2026-11-10', 22.0, 'Smith Residence — service call', 'Lexington', 'Irmo'),
    (v_uid, '2026-11-18', 46.0, 'Riverside Dental — estimate walk-through', 'Lexington', 'Columbia'),
    (v_uid, '2026-11-24', 27.5, 'Supply run — City Electric Supply', 'Lexington', 'Columbia'),
    (v_uid, '2026-12-01', 41.0, 'Supply run + Lakeview Apartments', 'Lexington', 'Columbia');

  -- ── expenses 2026 (one-off) ──
  INSERT INTO public.contractor_tax_records (user_id, tax_year, entry_date, category_name, amount, vendor, notes) VALUES
    (v_uid, 2026, '2026-01-05', 'Liability',   1284.00, 'Demo Mutual Insurance', 'General liability — annual premium'),
    (v_uid, 2026, '2026-01-20', 'Boots',        159.99, 'Work Boot Outlet',      'Safety-toe work boots'),
    (v_uid, 2026, '2026-02-14', 'Tools',        249.00, 'Home Depot',            'Impact driver kit'),
    (v_uid, 2026, '2026-04-11', 'Clothing',     134.85, 'Workwear Store',        'FR shirts (3)'),
    (v_uid, 2026, '2026-05-22', 'Maintenance',  119.95, 'Quick Lube',            'Oil change + tire rotation'),
    (v_uid, 2026, '2026-06-03', 'Tools',        129.97, 'Lowe''s',               'Digital multimeter'),
    (v_uid, 2026, '2026-07-09', 'Dental',       220.00, 'Family Dental',         'Cleaning + x-rays'),
    (v_uid, 2026, '2026-08-19', 'Hotels',       278.40, 'Hampton Inn',           'Myrtle Beach job — 2 nights'),
    (v_uid, 2026, '2026-10-02', 'Material',     186.42, 'City Electric Supply',  'Wire nuts, boxes, connectors (stock)'),
    (v_uid, 2026, '2026-12-01', 'Charity',      150.00, 'Food bank',             'Donation');

  -- ── expenses 2026 (monthly, Jan–Nov) ──
  INSERT INTO public.contractor_tax_records (user_id, tax_year, entry_date, category_name, amount, vendor, notes)
  SELECT v_uid, 2026, make_date(2026, m, 15), x.cat, x.amt + x.step * m, x.vendor, x.note
  FROM generate_series(1, 11) m,
  (VALUES ('Phone',       85.00,  0, 'Mobile carrier',     'Business phone line'),
          ('Internet',    35.00,  0, 'Internet provider',  'Home internet — 50% business'),
          ('Truck Loan', 612.33,  0, 'Auto lender',        'Work truck payment'),
          ('Gas',        180.00,  7, 'Gas station',        'Fuel — work truck'),
          ('Health',     410.00,  0, 'Health insurer',     'Health insurance premium')) AS x(cat, amt, step, vendor, note);

  -- ── mileage per month without trips (miles; amount = miles × IRS rate) ──
  INSERT INTO public.contractor_tax_records (user_id, tax_year, entry_date, category_name, miles, amount, notes)
  SELECT v_uid, 2026, (make_date(2026, m, 1) + interval '1 month - 1 day')::date, 'Mileage', mi,
         round(mi * CASE WHEN m <= 6 THEN 0.725 ELSE 0.76 END, 2),
         to_char(make_date(2026, m, 1), 'Mon YYYY') || ': ' || mi || ' mi business trips (demo)'
  FROM (VALUES (1, 412.0), (2, 388.0), (3, 455.0), (4, 501.0), (5, 476.0), (6, 530.0), (7, 610.0), (9, 498.0), (10, 522.0)) AS t(m, mi);

  RAISE NOTICE 'demo account ready: % / PIN 2468 (user_id %)', v_email, v_uid;
END $$;

-- ── check ───────────────────────────────────────────────────────────────────
SELECT
  (SELECT count(*) FROM public.contractor_customers c JOIN public.users u USING (user_id) WHERE u.email = 'demo.portal@example.com') AS customers,
  (SELECT count(*) FROM public.contractor_estimates e JOIN public.users u USING (user_id) WHERE u.email = 'demo.portal@example.com') AS estimates,
  (SELECT count(*) FROM public.subcontractor_invoices i JOIN public.users u USING (user_id) WHERE u.email = 'demo.portal@example.com') AS invoices,
  (SELECT count(*) FROM public.contractor_time_entries t JOIN public.users u USING (user_id) WHERE u.email = 'demo.portal@example.com') AS time_entries,
  (SELECT count(*) FROM public.contractor_tax_records r JOIN public.users u USING (user_id) WHERE u.email = 'demo.portal@example.com') AS expenses,
  (SELECT role FROM public.users WHERE email = 'demo.portal@example.com') AS role;
