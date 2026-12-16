ALTER TABLE public.user_credentials
  ADD COLUMN IF NOT EXISTS credential_version integer NOT NULL DEFAULT 1;

CREATE TABLE IF NOT EXISTS public.account_switch_authorizations (
  owner_staff_id text NOT NULL REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  target_staff_id text NOT NULL REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  granted_by text REFERENCES public.staff_profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_switch_authorizations_pkey PRIMARY KEY (owner_staff_id, target_staff_id),
  CONSTRAINT account_switch_authorizations_not_self CHECK (owner_staff_id <> target_staff_id)
);

CREATE INDEX IF NOT EXISTS account_switch_authorizations_target_idx
  ON public.account_switch_authorizations (target_staff_id);
CREATE INDEX IF NOT EXISTS account_switch_authorizations_granted_by_idx
  ON public.account_switch_authorizations (granted_by);

CREATE TABLE IF NOT EXISTS public.account_switch_links (
  owner_staff_id text NOT NULL REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  target_staff_id text NOT NULL REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  credential_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_switch_links_pkey PRIMARY KEY (owner_staff_id, target_staff_id),
  CONSTRAINT account_switch_links_not_self CHECK (owner_staff_id <> target_staff_id)
);

CREATE INDEX IF NOT EXISTS account_switch_links_target_idx
  ON public.account_switch_links (target_staff_id);

CREATE TABLE IF NOT EXISTS public.account_switch_sessions (
  session_id text NOT NULL,
  root_staff_id text NOT NULL REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  active_staff_id text NOT NULL REFERENCES public.staff_profiles(id) ON DELETE CASCADE,
  root_credential_version integer NOT NULL,
  active_credential_version integer NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT account_switch_sessions_pkey PRIMARY KEY (session_id)
);

CREATE INDEX IF NOT EXISTS account_switch_sessions_root_expiry_idx
  ON public.account_switch_sessions (root_staff_id, expires_at);
CREATE INDEX IF NOT EXISTS account_switch_sessions_active_expiry_idx
  ON public.account_switch_sessions (active_staff_id, expires_at);
CREATE INDEX IF NOT EXISTS account_switch_sessions_expiry_idx
  ON public.account_switch_sessions (expires_at);

ALTER TABLE public.account_switch_authorizations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_switch_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_switch_sessions ENABLE ROW LEVEL SECURITY;