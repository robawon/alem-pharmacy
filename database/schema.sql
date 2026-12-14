-- Alem Pharmacy PMS local PostgreSQL schema
-- Source: read-only schema inspection of the current PostgreSQL 16 database.
-- This file contains schema only; it does not insert application records.
-- Apply only to a newly created, empty database.

BEGIN;

CREATE TABLE public.audit_logs (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    action_type text NOT NULL,
    user_id text DEFAULT 'system'::text NOT NULL,
    user_role text DEFAULT 'admin'::text NOT NULL,
    payload_delta text NOT NULL,
    performed_by uuid,
    table_name text,
    record_id uuid,
    CONSTRAINT audit_logs_pkey PRIMARY KEY (id)
);

CREATE TABLE public.catalog_items (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    drug_name text NOT NULL,
    generic_name text NOT NULL,
    dosage text NOT NULL,
    category text NOT NULL,
    is_rx boolean DEFAULT false NOT NULL,
    unit_price numeric(10,2) NOT NULL,
    quantity integer DEFAULT 0 NOT NULL,
    in_stock boolean DEFAULT true NOT NULL,
    image_url text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT catalog_items_pkey PRIMARY KEY (id),
    CONSTRAINT catalog_items_category_check CHECK (
        category = ANY (ARRAY['otc'::text, 'prescription'::text, 'vitamins'::text, 'first_aid'::text])
    )
);

CREATE TABLE public.completed_sales (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    subtotal numeric(10,2) NOT NULL,
    discount jsonb,
    discount_amount numeric(10,2) DEFAULT 0 NOT NULL,
    tax numeric(10,2) DEFAULT 0 NOT NULL,
    total numeric(10,2) DEFAULT 0 NOT NULL,
    payment_method text NOT NULL,
    amount_tendered numeric(10,2) NOT NULL,
    change_due numeric(10,2) DEFAULT 0 NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL,
    salesperson_id text,
    cashier_id text,
    CONSTRAINT completed_sales_pkey PRIMARY KEY (id),
    CONSTRAINT completed_sales_payment_method_check CHECK (
        payment_method = ANY (ARRAY['cash'::text, 'card'::text, 'mobile'::text])
    )
);

CREATE TABLE public.customer_orders (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    patient_name text NOT NULL,
    items text[] DEFAULT '{}'::text[] NOT NULL,
    is_rx boolean DEFAULT false NOT NULL,
    status text DEFAULT 'placed'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    pickup_ready boolean DEFAULT false NOT NULL,
    contact_full_name text,
    contact_phone text,
    contact_email text,
    contact_address text,
    contact_notes text,
    prescription_file_name text,
    prescription_notes text,
    user_id text,
    pharmacist_viewed boolean DEFAULT false NOT NULL,
    CONSTRAINT customer_orders_pkey PRIMARY KEY (id),
    CONSTRAINT customer_orders_status_check CHECK (
        status = ANY (ARRAY['placed'::text, 'pharmacist_review'::text, 'preparing'::text, 'ready'::text, 'completed'::text, 'cancelled'::text])
    )
);

CREATE TABLE public.inventory (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    drug_name text NOT NULL,
    batch_number text NOT NULL,
    expiry_date date NOT NULL,
    safety_threshold integer DEFAULT 50 NOT NULL,
    unit_price numeric(10,2) NOT NULL,
    quantity integer DEFAULT 0 NOT NULL,
    quarantined boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT inventory_pkey PRIMARY KEY (id)
);

CREATE TABLE public.pharmacy_orders (
    id text NOT NULL,
    patient_name text NOT NULL,
    items jsonb DEFAULT '[]'::jsonb NOT NULL,
    subtotal numeric DEFAULT 0 NOT NULL,
    tax numeric DEFAULT 0 NOT NULL,
    total numeric DEFAULT 0 NOT NULL,
    status text DEFAULT 'pending_cashier'::text NOT NULL,
    created_by text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    received_by text,
    received_at timestamp with time zone,
    completed_at timestamp with time zone,
    sale_id text,
    pharmacist_viewed boolean DEFAULT false NOT NULL,
    CONSTRAINT pharmacy_orders_pkey PRIMARY KEY (id)
);

CREATE TABLE public.prescriptions (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    patient_name text NOT NULL,
    doctor_name text NOT NULL,
    patient_history text[] DEFAULT '{}'::text[] NOT NULL,
    drug_name text NOT NULL,
    batch_id text,
    dosage text NOT NULL,
    prescription_text text NOT NULL,
    conflict_warning text,
    status text DEFAULT 'pending'::text NOT NULL,
    rejection_reason text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    verified_at timestamp with time zone,
    rejected_at timestamp with time zone,
    CONSTRAINT prescriptions_pkey PRIMARY KEY (id),
    CONSTRAINT prescriptions_status_check CHECK (
        status = ANY (ARRAY['pending'::text, 'verified'::text, 'rejected'::text])
    )
);

CREATE TABLE public.staff_profiles (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    role text NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    joined_at timestamp with time zone DEFAULT now() NOT NULL,
    is_verified boolean DEFAULT false NOT NULL,
    is_active boolean DEFAULT true NOT NULL,
    avatar_url text,
    CONSTRAINT staff_profiles_pkey PRIMARY KEY (id),
    CONSTRAINT staff_profiles_email_key UNIQUE (email),
    CONSTRAINT staff_profiles_role_check CHECK (
        role = ANY (ARRAY['admin'::text, 'pharmacist'::text, 'cashier'::text, 'inventory'::text, 'customer'::text])
    ),
    CONSTRAINT staff_profiles_status_check CHECK (
        status = ANY (ARRAY['active'::text, 'suspended'::text])
    )
);

CREATE TABLE public.uploaded_prescriptions (
    id text DEFAULT (gen_random_uuid())::text NOT NULL,
    file_name text NOT NULL,
    file_url text,
    doctor_name text NOT NULL,
    target_drug_name text,
    patient_notes text,
    status text DEFAULT 'pending_review'::text NOT NULL,
    uploaded_at timestamp with time zone DEFAULT now() NOT NULL,
    user_id text,
    requested_quantity integer DEFAULT 1 NOT NULL,
    CONSTRAINT uploaded_prescriptions_pkey PRIMARY KEY (id),
    CONSTRAINT uploaded_prescriptions_status_check CHECK (
        status = ANY (ARRAY['pending_review'::text, 'approved'::text, 'rejected'::text])
    )
);

CREATE TABLE public.user_credentials (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    staff_id text NOT NULL,
    password_hash text NOT NULL,
    password_change_required boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_credentials_pkey PRIMARY KEY (id),
    CONSTRAINT user_credentials_staff_id_key UNIQUE (staff_id),
    CONSTRAINT user_credentials_staff_id_fkey FOREIGN KEY (staff_id)
        REFERENCES public.staff_profiles(id) ON DELETE CASCADE
);

CREATE TABLE public.user_password_resets (
    staff_id text NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_password_resets_pkey PRIMARY KEY (staff_id),
    CONSTRAINT user_password_resets_token_hash_key UNIQUE (token_hash),
    CONSTRAINT user_password_resets_staff_id_fkey FOREIGN KEY (staff_id)
        REFERENCES public.staff_profiles(id) ON DELETE CASCADE
);

CREATE TABLE public.user_presence (
    staff_id text NOT NULL,
    last_seen_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT user_presence_pkey PRIMARY KEY (staff_id),
    CONSTRAINT user_presence_staff_id_fkey FOREIGN KEY (staff_id)
        REFERENCES public.staff_profiles(id) ON DELETE CASCADE
);

ALTER TABLE public.completed_sales
    ADD CONSTRAINT fk_completed_sales_cashier FOREIGN KEY (cashier_id)
    REFERENCES public.staff_profiles(id) ON DELETE SET NULL;

ALTER TABLE public.completed_sales
    ADD CONSTRAINT fk_completed_sales_salesperson FOREIGN KEY (salesperson_id)
    REFERENCES public.staff_profiles(id) ON DELETE SET NULL;

CREATE INDEX audit_logs_timestamp_idx ON public.audit_logs USING btree ("timestamp");
CREATE INDEX completed_sales_timestamp_idx ON public.completed_sales USING btree ("timestamp");
CREATE INDEX customer_orders_status_created_at_idx ON public.customer_orders USING btree (status, created_at);
CREATE INDEX customer_orders_user_created_at_idx ON public.customer_orders USING btree (user_id, created_at);
CREATE INDEX inventory_expiry_date_idx ON public.inventory USING btree (expiry_date);
CREATE INDEX pharmacy_orders_status_created_at_idx ON public.pharmacy_orders USING btree (status, created_at);
CREATE INDEX prescriptions_status_created_at_idx ON public.prescriptions USING btree (status, created_at);
CREATE INDEX staff_profiles_status_is_verified_idx ON public.staff_profiles USING btree (status, is_verified);
CREATE INDEX uploaded_prescriptions_status_uploaded_at_idx ON public.uploaded_prescriptions USING btree (status, uploaded_at);
CREATE INDEX uploaded_prescriptions_user_uploaded_at_idx ON public.uploaded_prescriptions USING btree (user_id, uploaded_at);
CREATE INDEX user_password_resets_expires_at_idx ON public.user_password_resets USING btree (expires_at);
CREATE INDEX user_presence_last_seen_at_idx ON public.user_presence USING btree (last_seen_at);

CREATE RULE audit_logs_no_delete AS
    ON DELETE TO public.audit_logs DO INSTEAD NOTHING;

CREATE RULE audit_logs_no_update AS
    ON UPDATE TO public.audit_logs DO INSTEAD NOTHING;

CREATE FUNCTION public.complete_pharmacy_order(p_order_id text) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $function$
DECLARE
    v_order public.pharmacy_orders%ROWTYPE;
    v_sale_id text;
    v_timestamp timestamp with time zone;
BEGIN
    SELECT *
    INTO v_order
    FROM public.pharmacy_orders
    WHERE id = p_order_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Pharmacy order % was not found', p_order_id;
    END IF;

    IF v_order.status = 'completed' AND v_order.sale_id IS NOT NULL THEN
        RETURN jsonb_build_object(
            'success', true,
            'already_completed', true,
            'order_id', v_order.id,
            'sale_id', v_order.sale_id
        );
    END IF;

    IF v_order.status <> 'ready_for_checkout' THEN
        RAISE EXCEPTION
            'Order % is not ready for checkout. Current status: %',
            p_order_id,
            v_order.status;
    END IF;

    v_sale_id := COALESCE(v_order.sale_id, gen_random_uuid()::text);
    v_timestamp := COALESCE(v_order.completed_at, now());

    INSERT INTO public.completed_sales (
        id,
        items,
        subtotal,
        discount,
        discount_amount,
        tax,
        total,
        payment_method,
        amount_tendered,
        change_due,
        "timestamp"
    )
    VALUES (
        v_sale_id,
        v_order.items,
        v_order.subtotal,
        NULL,
        0,
        v_order.tax,
        v_order.total,
        'cash',
        v_order.total,
        0,
        v_timestamp
    )
    ON CONFLICT (id) DO NOTHING;

    UPDATE public.pharmacy_orders
    SET
        status = 'completed',
        sale_id = v_sale_id,
        completed_at = v_timestamp
    WHERE id = p_order_id;

    RETURN jsonb_build_object(
        'success', true,
        'already_completed', false,
        'order_id', p_order_id,
        'sale_id', v_sale_id
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.complete_pharmacy_order(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_pharmacy_order(text) TO CURRENT_USER;

COMMIT;
