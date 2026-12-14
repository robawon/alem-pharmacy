ALTER TABLE public.user_credentials
  ADD COLUMN IF NOT EXISTS password_change_required boolean NOT NULL DEFAULT false;
