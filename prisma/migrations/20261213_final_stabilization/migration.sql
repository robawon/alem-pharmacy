ALTER TABLE public.staff_profiles
  ADD COLUMN IF NOT EXISTS avatar_url text;

ALTER TABLE public.uploaded_prescriptions
  ADD COLUMN IF NOT EXISTS requested_quantity integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.user_presence (
  staff_id text PRIMARY KEY REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  last_seen_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_password_resets (
  staff_id text PRIMARY KEY REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS audit_logs_timestamp_idx ON public.audit_logs (timestamp);
CREATE INDEX IF NOT EXISTS completed_sales_timestamp_idx ON public.completed_sales (timestamp);
CREATE INDEX IF NOT EXISTS customer_orders_status_created_at_idx ON public.customer_orders (status, created_at);
CREATE INDEX IF NOT EXISTS inventory_expiry_date_idx ON public.inventory (expiry_date);
CREATE INDEX IF NOT EXISTS pharmacy_orders_status_created_at_idx ON public.pharmacy_orders (status, created_at);
CREATE INDEX IF NOT EXISTS prescriptions_status_created_at_idx ON public.prescriptions (status, created_at);
CREATE INDEX IF NOT EXISTS staff_profiles_status_is_verified_idx ON public.staff_profiles (status, is_verified);
CREATE INDEX IF NOT EXISTS uploaded_prescriptions_user_uploaded_at_idx ON public.uploaded_prescriptions (user_id, uploaded_at);
CREATE INDEX IF NOT EXISTS uploaded_prescriptions_status_uploaded_at_idx ON public.uploaded_prescriptions (status, uploaded_at);
CREATE INDEX IF NOT EXISTS user_presence_last_seen_at_idx ON public.user_presence (last_seen_at);
CREATE INDEX IF NOT EXISTS user_password_resets_expires_at_idx ON public.user_password_resets (expires_at);
