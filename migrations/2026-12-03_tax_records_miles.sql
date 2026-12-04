-- =============================================================================
-- 2026-12-03  Expenses: Mileage in MILES, not dollars
-- For the tax return the business miles count (Schedule C Part IV / Line 9
-- standard mileage); the dollar figure is only miles × IRS rate. Mileage
-- entries (category 'Mileage') now carry their miles; amount stays as the
-- value at the IRS rate for the estimate and is no longer added to the
-- dollar totals.
-- Backfill: automatic monthly entries → miles from their note ("… x mi …");
-- typed-in entries → amount ÷ IRS rate of their date.
-- RUN BEFORE the deploy. Re-runnable.
-- =============================================================================
ALTER TABLE public.contractor_tax_records
  ADD COLUMN IF NOT EXISTS miles numeric(9,1) CHECK (miles IS NULL OR miles >= 0);

-- automatic entries: sum of the "… mi" figures in the note
UPDATE public.contractor_tax_records r
SET miles = s.miles
FROM (
  SELECT t.record_id, round(sum(m[1]::numeric), 1) AS miles
  FROM public.contractor_tax_records t,
       LATERAL regexp_matches(t.notes, '([0-9]+(?:\.[0-9]+)?) mi\M', 'g') AS m
  WHERE t.category_name = 'Mileage' AND t.miles IS NULL
  GROUP BY t.record_id
) s
WHERE r.record_id = s.record_id;

-- typed-in entries without miles: back from the dollar amount
UPDATE public.contractor_tax_records
SET miles = round(amount / CASE
    WHEN entry_date >= '2026-07-01' AND entry_date <= '2026-12-31' THEN 0.76
    WHEN entry_date >= '2026-01-01' AND entry_date <= '2026-06-30' THEN 0.725
    WHEN entry_date >= '2025-01-01' AND entry_date <= '2025-12-31' THEN 0.70
    WHEN entry_date >= '2024-01-01' AND entry_date <= '2024-12-31' THEN 0.67
    WHEN entry_date >= '2023-01-01' AND entry_date <= '2023-12-31' THEN 0.655
  END, 1)
WHERE category_name = 'Mileage' AND miles IS NULL AND amount > 0
  AND entry_date BETWEEN '2023-01-01' AND '2026-12-31';

NOTIFY pgrst, 'reload schema';

-- check: Mileage entries per year — miles, value, any still without miles
SELECT tax_year, count(*) AS entries, sum(miles) AS miles, sum(amount) AS value_at_irs_rate,
       count(*) FILTER (WHERE miles IS NULL) AS without_miles
FROM public.contractor_tax_records
WHERE category_name = 'Mileage' AND NOT dismissed
GROUP BY tax_year ORDER BY tax_year;
