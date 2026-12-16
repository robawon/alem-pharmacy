-- Smart Medicine Scanner 2.0: strictly additive columns and draft/idempotency tables

ALTER TABLE public.inventory
  ADD COLUMN IF NOT EXISTS category text,
  ADD COLUMN IF NOT EXISTS purchase_price numeric(10,2),
  ADD COLUMN IF NOT EXISTS generic_name text,
  ADD COLUMN IF NOT EXISTS brand_name text,
  ADD COLUMN IF NOT EXISTS strength text,
  ADD COLUMN IF NOT EXISTS dosage_form text,
  ADD COLUMN IF NOT EXISTS active_ingredient text,
  ADD COLUMN IF NOT EXISTS manufacturer text,
  ADD COLUMN IF NOT EXISTS barcode text;

CREATE INDEX IF NOT EXISTS inventory_barcode_idx ON public.inventory (barcode);

ALTER TABLE public.catalog_items
  ADD COLUMN IF NOT EXISTS purchase_price numeric(10,2),
  ADD COLUMN IF NOT EXISTS brand_name text,
  ADD COLUMN IF NOT EXISTS active_ingredient text,
  ADD COLUMN IF NOT EXISTS manufacturer text,
  ADD COLUMN IF NOT EXISTS barcode text;

CREATE TABLE IF NOT EXISTS public.scanner_import_drafts (
  id text DEFAULT (gen_random_uuid())::text NOT NULL,
  title text NOT NULL,
  document_type text NOT NULL DEFAULT 'unknown',
  status text NOT NULL DEFAULT 'draft_incomplete',
  ocr_engine text NOT NULL DEFAULT 'local',
  page_count integer NOT NULL DEFAULT 1,
  sources jsonb NOT NULL DEFAULT '[]'::jsonb,
  items jsonb NOT NULL DEFAULT '[]'::jsonb,
  missing_count integer NOT NULL DEFAULT 0,
  created_by text REFERENCES public.staff_profiles(id) ON DELETE SET NULL,
  approved_by text REFERENCES public.staff_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  CONSTRAINT scanner_import_drafts_pkey PRIMARY KEY (id),
  CONSTRAINT scanner_import_drafts_status_check CHECK (
    status = ANY (ARRAY['draft_incomplete'::text, 'ready'::text, 'approved'::text, 'archived'::text])
  )
);

CREATE INDEX IF NOT EXISTS scanner_import_drafts_status_updated_idx
  ON public.scanner_import_drafts (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS scanner_import_drafts_creator_updated_idx
  ON public.scanner_import_drafts (created_by, updated_at DESC);

CREATE TABLE IF NOT EXISTS public.scanner_commit_receipts (
  idempotency_key text NOT NULL,
  draft_id text,
  committed_by text,
  summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT scanner_commit_receipts_pkey PRIMARY KEY (idempotency_key)
);

CREATE INDEX IF NOT EXISTS scanner_commit_receipts_created_idx
  ON public.scanner_commit_receipts (created_at DESC);

ALTER TABLE public.scanner_import_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.scanner_commit_receipts ENABLE ROW LEVEL SECURITY;
