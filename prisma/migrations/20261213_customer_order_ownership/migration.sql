ALTER TABLE public.customer_orders
  ADD COLUMN IF NOT EXISTS user_id text,
  ADD COLUMN IF NOT EXISTS pharmacist_viewed boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS customer_orders_user_created_at_idx
  ON public.customer_orders (user_id, created_at);
