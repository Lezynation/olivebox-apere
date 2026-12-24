-- Olive Box × Apere v2 schema. Prefixed tables avoid collisions with legacy v1 data.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS ob_users (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), full_name VARCHAR(140) NOT NULL,
 email VARCHAR(254) NOT NULL UNIQUE, phone VARCHAR(40), password_hash TEXT NOT NULL,
 role VARCHAR(32) NOT NULL CHECK(role IN ('customer','admin','operations_manager','catalogue_manager','customer_support')),
 account_status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(account_status IN ('active','suspended','locked')),
 email_verified_at TIMESTAMPTZ, last_login_at TIMESTAMPTZ, failed_login_count INTEGER NOT NULL DEFAULT 0,
 locked_until TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_users_role_idx ON ob_users(role,account_status);
CREATE TABLE IF NOT EXISTS ob_sessions (sid VARCHAR NOT NULL PRIMARY KEY,sess JSON NOT NULL,expire TIMESTAMP(6) NOT NULL);
CREATE INDEX IF NOT EXISTS ob_sessions_expire_idx ON ob_sessions(expire);
CREATE TABLE IF NOT EXISTS ob_email_tokens (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), user_id UUID NOT NULL REFERENCES ob_users(id) ON DELETE CASCADE,
 token_hash CHAR(64) NOT NULL UNIQUE, purpose VARCHAR(24) NOT NULL CHECK(purpose IN ('verify_email','reset_password')),
 expires_at TIMESTAMPTZ NOT NULL, consumed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_email_tokens_user_idx ON ob_email_tokens(user_id,purpose,expires_at);
CREATE TABLE IF NOT EXISTS ob_delivery_zones (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(120) NOT NULL, state VARCHAR(100) NOT NULL DEFAULT 'Lagos',
 areas TEXT[] NOT NULL DEFAULT '{}', fee NUMERIC(14,2) NOT NULL CHECK(fee>=0), minimum_order_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(minimum_order_value>=0),
 active BOOLEAN NOT NULL DEFAULT TRUE, delivery_days TEXT[] NOT NULL DEFAULT ARRAY['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'],
 delivery_windows JSONB NOT NULL DEFAULT '[{"label":"Morning","start":"09:00","end":"13:00"},{"label":"Afternoon","start":"13:00","end":"18:00"}]'::jsonb,
 same_day_cutoff TIME, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ob_addresses (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), customer_id UUID NOT NULL REFERENCES ob_users(id) ON DELETE CASCADE,
 label VARCHAR(40) NOT NULL DEFAULT 'Home', recipient_name VARCHAR(140) NOT NULL, phone VARCHAR(40) NOT NULL,
 address_line TEXT NOT NULL, area VARCHAR(120) NOT NULL, city VARCHAR(100) NOT NULL DEFAULT 'Lagos', state VARCHAR(100) NOT NULL DEFAULT 'Lagos',
 landmark VARCHAR(240) NOT NULL DEFAULT '', delivery_instructions TEXT NOT NULL DEFAULT '', zone_id UUID REFERENCES ob_delivery_zones(id),
 is_default BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_addresses_customer_idx ON ob_addresses(customer_id);
CREATE TABLE IF NOT EXISTS ob_categories (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(80) NOT NULL UNIQUE, slug VARCHAR(100) NOT NULL UNIQUE,
 description TEXT NOT NULL DEFAULT '', sort_order INTEGER NOT NULL DEFAULT 0, active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ob_suppliers (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(180) NOT NULL,
 supplier_type VARCHAR(32) NOT NULL CHECK(supplier_type IN ('farm','greenhouse','bulk_vendor','distributor','processor','other')),
 contact_name VARCHAR(140) NOT NULL DEFAULT '', email VARCHAR(254) NOT NULL DEFAULT '', phone VARCHAR(40) NOT NULL DEFAULT '',
 state VARCHAR(100) NOT NULL DEFAULT '', city VARCHAR(100) NOT NULL DEFAULT '', address TEXT NOT NULL DEFAULT '',
 verification_status VARCHAR(24) NOT NULL DEFAULT 'not_contacted' CHECK(verification_status IN ('not_contacted','contacted','visit_scheduled','verified','suspended','do_not_use')),
 payment_terms VARCHAR(160) NOT NULL DEFAULT '', lead_time_days INTEGER NOT NULL DEFAULT 1 CHECK(lead_time_days>=0), notes TEXT NOT NULL DEFAULT '',
 active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_suppliers_active_idx ON ob_suppliers(active,verification_status);
CREATE TABLE IF NOT EXISTS ob_products (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), sku VARCHAR(60) UNIQUE, name VARCHAR(180) NOT NULL, slug VARCHAR(200) NOT NULL UNIQUE,
 description TEXT NOT NULL DEFAULT '', category_id UUID NOT NULL REFERENCES ob_categories(id), unit_label VARCHAR(50) NOT NULL,
 quantity_step NUMERIC(10,3) NOT NULL DEFAULT 1 CHECK(quantity_step>0), minimum_quantity NUMERIC(10,3) NOT NULL DEFAULT 1 CHECK(minimum_quantity>0),
 maximum_quantity NUMERIC(10,3) NOT NULL DEFAULT 20 CHECK(maximum_quantity>0), selling_price NUMERIC(14,2) NOT NULL CHECK(selling_price>=0),
 internal_cost_price NUMERIC(14,2) CHECK(internal_cost_price IS NULL OR internal_cost_price>=0), image_url TEXT NOT NULL DEFAULT '', image_public_id TEXT NOT NULL DEFAULT '',
 availability_mode VARCHAR(24) NOT NULL DEFAULT 'source_to_order' CHECK(availability_mode IN ('source_to_order','stocked')),
 availability_status VARCHAR(20) NOT NULL DEFAULT 'unavailable' CHECK(availability_status IN ('available','limited','unavailable')),
 source_minimum_quantity NUMERIC(10,3) NOT NULL DEFAULT 0 CHECK(source_minimum_quantity>=0),
 available_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(available_quantity>=0), reserved_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(reserved_quantity>=0),
 low_stock_threshold NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(low_stock_threshold>=0), basket_eligible BOOLEAN NOT NULL DEFAULT TRUE,
 basket_priority SMALLINT NOT NULL DEFAULT 3 CHECK(basket_priority BETWEEN 1 AND 5), basket_max_quantity NUMERIC(10,3) NOT NULL DEFAULT 2 CHECK(basket_max_quantity>0),
 featured BOOLEAN NOT NULL DEFAULT FALSE, active BOOLEAN NOT NULL DEFAULT TRUE, display_order INTEGER NOT NULL DEFAULT 0,
 archived_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_products_catalog_idx ON ob_products(active,availability_status,category_id,display_order);
CREATE TABLE IF NOT EXISTS ob_supplier_products (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), supplier_id UUID NOT NULL REFERENCES ob_suppliers(id) ON DELETE CASCADE,
 product_id UUID NOT NULL REFERENCES ob_products(id) ON DELETE CASCADE, supplier_sku VARCHAR(80) NOT NULL DEFAULT '',
 cost_price NUMERIC(14,2) NOT NULL CHECK(cost_price>=0), available_quantity NUMERIC(12,3) NOT NULL DEFAULT 0 CHECK(available_quantity>=0),
 minimum_order_quantity NUMERIC(10,3) NOT NULL DEFAULT 1 CHECK(minimum_order_quantity>0), lead_time_days INTEGER NOT NULL DEFAULT 1 CHECK(lead_time_days>=0),
 availability_confirmed_at TIMESTAMPTZ, status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','unavailable')),
 updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(supplier_id,product_id)
);
CREATE INDEX IF NOT EXISTS ob_supplier_products_product_idx ON ob_supplier_products(product_id,status,availability_confirmed_at);
CREATE TABLE IF NOT EXISTS ob_basket_profiles (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), name VARCHAR(120) NOT NULL, slug VARCHAR(120) NOT NULL UNIQUE,
 description TEXT NOT NULL DEFAULT '', allocation_rules JSONB NOT NULL, minimum_categories SMALLINT NOT NULL DEFAULT 3 CHECK(minimum_categories BETWEEN 1 AND 20),
 max_products_per_category SMALLINT NOT NULL DEFAULT 3 CHECK(max_products_per_category BETWEEN 1 AND 10),
 category_overage_percent NUMERIC(5,2) NOT NULL DEFAULT 12 CHECK(category_overage_percent BETWEEN 0 AND 40),
 active BOOLEAN NOT NULL DEFAULT TRUE, is_default BOOLEAN NOT NULL DEFAULT FALSE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ob_carts (customer_id UUID PRIMARY KEY REFERENCES ob_users(id) ON DELETE CASCADE, items JSONB NOT NULL DEFAULT '[]'::jsonb, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW());
CREATE TABLE IF NOT EXISTS ob_subscriptions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), customer_id UUID NOT NULL REFERENCES ob_users(id), address_id UUID REFERENCES ob_addresses(id),
 delivery_zone_id UUID REFERENCES ob_delivery_zones(id), name VARCHAR(120) NOT NULL DEFAULT 'My household basket',
 frequency VARCHAR(24) NOT NULL CHECK(frequency IN ('weekly','fortnightly','monthly')), budget NUMERIC(14,2) NOT NULL CHECK(budget>0),
 basket_profile_id UUID REFERENCES ob_basket_profiles(id), preferred_delivery_day VARCHAR(16) NOT NULL DEFAULT 'Saturday', next_delivery_date DATE NOT NULL,
 status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','active','paused','cancelled')),
 payment_mode VARCHAR(24) NOT NULL DEFAULT 'manual_each_cycle' CHECK(payment_mode='manual_each_cycle'), last_generated_for DATE,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_subscriptions_due_idx ON ob_subscriptions(status,next_delivery_date);
CREATE TABLE IF NOT EXISTS ob_subscription_items (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), subscription_id UUID NOT NULL REFERENCES ob_subscriptions(id) ON DELETE CASCADE,
 product_id UUID REFERENCES ob_products(id), quantity NUMERIC(10,3) NOT NULL CHECK(quantity>0), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ob_orders (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_number VARCHAR(32) NOT NULL UNIQUE, customer_id UUID NOT NULL REFERENCES ob_users(id),
 address_snapshot JSONB NOT NULL, delivery_zone_id UUID REFERENCES ob_delivery_zones(id), delivery_zone_name VARCHAR(120) NOT NULL DEFAULT '',
 delivery_window VARCHAR(80) NOT NULL DEFAULT '', preferred_delivery_date DATE, subscription_id UUID REFERENCES ob_subscriptions(id),
 order_type VARCHAR(24) NOT NULL DEFAULT 'one_time' CHECK(order_type IN ('one_time','subscription_cycle')),
 subscription_frequency VARCHAR(24) NOT NULL DEFAULT 'one_time' CHECK(subscription_frequency IN ('one_time','weekly','fortnightly','monthly')),
 basket_profile_name VARCHAR(120) NOT NULL DEFAULT '', customer_note TEXT NOT NULL DEFAULT '', internal_note TEXT NOT NULL DEFAULT '',
 customer_budget NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(customer_budget>=0), subtotal NUMERIC(14,2) NOT NULL CHECK(subtotal>=0),
 delivery_fee NUMERIC(14,2) NOT NULL CHECK(delivery_fee>=0), discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(discount_amount>=0),
 total NUMERIC(14,2) NOT NULL CHECK(total>=0), status VARCHAR(32) NOT NULL DEFAULT 'submitted'
 CHECK(status IN ('submitted','reviewing','amended_pending_customer','awaiting_payment','confirmed','sourcing','picking','packed','out_for_delivery','delivered','cancelled','cancellation_requested')),
 payment_status VARCHAR(24) NOT NULL DEFAULT 'pending' CHECK(payment_status IN ('pending','initialised','paid','failed','refund_pending','refunded')),
 payment_due_at TIMESTAMPTZ,
 payment_method VARCHAR(24) NOT NULL DEFAULT 'paystack' CHECK(payment_method IN ('paystack','bank_transfer','cash_on_delivery','manual')),
 paid_at TIMESTAMPTZ, cancellation_reason TEXT NOT NULL DEFAULT '', cancelled_at TIMESTAMPTZ,
 customer_approval_required BOOLEAN NOT NULL DEFAULT FALSE, customer_approved_at TIMESTAMPTZ,
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_orders_customer_idx ON ob_orders(customer_id,created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS ob_subscription_cycle_once_idx ON ob_orders(subscription_id,preferred_delivery_date) WHERE order_type='subscription_cycle' AND subscription_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ob_orders_ops_idx ON ob_orders(status,payment_status,created_at DESC);
CREATE INDEX IF NOT EXISTS ob_orders_payment_due_idx ON ob_orders(payment_due_at) WHERE payment_status='pending' AND status='awaiting_payment';
CREATE TABLE IF NOT EXISTS ob_order_items (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES ob_orders(id) ON DELETE CASCADE,
 product_id UUID REFERENCES ob_products(id), product_name VARCHAR(180) NOT NULL, product_sku VARCHAR(60) NOT NULL DEFAULT '',
 category_name VARCHAR(80) NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '', unit_label VARCHAR(50) NOT NULL,
 requested_quantity NUMERIC(10,3) NOT NULL CHECK(requested_quantity>0), confirmed_quantity NUMERIC(10,3) CHECK(confirmed_quantity IS NULL OR confirmed_quantity>=0),
 quoted_unit_price NUMERIC(14,2) NOT NULL CHECK(quoted_unit_price>=0), confirmed_unit_price NUMERIC(14,2) CHECK(confirmed_unit_price IS NULL OR confirmed_unit_price>=0),
 line_total NUMERIC(14,2) NOT NULL CHECK(line_total>=0), source_supplier_id UUID REFERENCES ob_suppliers(id),
 source_supplier_name VARCHAR(180) NOT NULL DEFAULT '', fulfilment_status VARCHAR(24) NOT NULL DEFAULT 'not_started'
 CHECK(fulfilment_status IN ('not_started','supplier_confirmed','sourced','received','packed','substituted','unavailable')),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_order_items_order_idx ON ob_order_items(order_id);
CREATE TABLE IF NOT EXISTS ob_order_events (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES ob_orders(id) ON DELETE CASCADE,
 actor_id UUID REFERENCES ob_users(id), event_type VARCHAR(40) NOT NULL, from_status VARCHAR(32), to_status VARCHAR(32),
 message TEXT NOT NULL DEFAULT '', metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_order_events_order_idx ON ob_order_events(order_id,created_at);
CREATE TABLE IF NOT EXISTS ob_payments (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES ob_orders(id), gateway VARCHAR(24) NOT NULL DEFAULT 'paystack',
 reference VARCHAR(100) NOT NULL UNIQUE, transaction_id VARCHAR(100) NOT NULL DEFAULT '', amount_kobo BIGINT NOT NULL CHECK(amount_kobo>0), currency CHAR(3) NOT NULL DEFAULT 'NGN',
 status VARCHAR(20) NOT NULL DEFAULT 'initialised' CHECK(status IN ('initialised','success','failed','abandoned','refunded')),
 authorisation_url TEXT NOT NULL DEFAULT '', access_code VARCHAR(120) NOT NULL DEFAULT '', gateway_response JSONB NOT NULL DEFAULT '{}'::jsonb,
 verified_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_payments_order_idx ON ob_payments(order_id,created_at DESC);

CREATE TABLE IF NOT EXISTS ob_refunds (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES ob_orders(id), payment_id UUID REFERENCES ob_payments(id),
 provider VARCHAR(24) NOT NULL CHECK(provider IN ('paystack','manual')), provider_reference VARCHAR(120) NOT NULL DEFAULT '',
 amount_kobo BIGINT NOT NULL CHECK(amount_kobo>0), status VARCHAR(20) NOT NULL DEFAULT 'initiated' CHECK(status IN ('initiated','pending','processed','failed')),
 reason TEXT NOT NULL DEFAULT '', initiated_by UUID REFERENCES ob_users(id), processed_at TIMESTAMPTZ, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_refunds_order_idx ON ob_refunds(order_id,created_at DESC);

CREATE TABLE IF NOT EXISTS ob_promotions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), code VARCHAR(40) NOT NULL UNIQUE, description TEXT NOT NULL DEFAULT '',
 discount_type VARCHAR(16) NOT NULL CHECK(discount_type IN ('fixed','percentage')), discount_value NUMERIC(14,2) NOT NULL CHECK(discount_value>0),
 minimum_order_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK(minimum_order_value>=0), maximum_discount NUMERIC(14,2),
 usage_limit INTEGER, usage_count INTEGER NOT NULL DEFAULT 0, starts_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
 active BOOLEAN NOT NULL DEFAULT TRUE, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ob_promotion_redemptions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), promotion_id UUID NOT NULL REFERENCES ob_promotions(id), customer_id UUID NOT NULL REFERENCES ob_users(id),
 order_id UUID NOT NULL REFERENCES ob_orders(id), discount_amount NUMERIC(14,2) NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE(promotion_id,order_id)
);
CREATE TABLE IF NOT EXISTS ob_audit_logs (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), actor_id UUID REFERENCES ob_users(id), action VARCHAR(100) NOT NULL,
 entity_type VARCHAR(60) NOT NULL, entity_id VARCHAR(120) NOT NULL DEFAULT '', before_data JSONB, after_data JSONB,
 ip_address INET, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_audit_logs_created_idx ON ob_audit_logs(created_at DESC);
CREATE TABLE IF NOT EXISTS ob_settings (
 key VARCHAR(100) PRIMARY KEY, value JSONB NOT NULL, updated_by UUID REFERENCES ob_users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ob_categories(name,slug,description,sort_order) VALUES
 ('Staples','staples','Rice, grains, tubers and pantry foundations.',1),('Vegetables','vegetables','Fresh vegetables and cooking ingredients.',2),
 ('Fruits','fruits','Seasonal and everyday fruits.',3),('Protein','protein','Meat, poultry, fish, eggs and plant protein.',4),
 ('Essentials','essentials','Oils, spices and household food essentials.',5),('Other','other','Additional grocery items.',6)
ON CONFLICT(slug) DO NOTHING;
INSERT INTO ob_basket_profiles(name,slug,description,allocation_rules,minimum_categories,max_products_per_category,category_overage_percent,active,is_default)
VALUES('Balanced Household','balanced-household','A varied household spend guide. This is not a nutrition prescription.',
'{"staples":25,"vegetables":20,"fruits":10,"protein":25,"essentials":15,"other":5}'::jsonb,4,3,12,true,true)
ON CONFLICT(slug) DO NOTHING;
INSERT INTO ob_settings(key,value) VALUES
('store_open','false'::jsonb),('delivery_default_fee','0'::jsonb),('minimum_order_value','0'::jsonb),
('currency','"NGN"'::jsonb),('business_name','"Olive Box"'::jsonb),('fulfilment_name','"Apere"'::jsonb),
('subscription_autobilling_enabled','false'::jsonb)
ON CONFLICT(key) DO NOTHING;
CREATE TABLE IF NOT EXISTS ob_inventory_movements (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), product_id UUID NOT NULL REFERENCES ob_products(id),
 movement_type VARCHAR(24) NOT NULL CHECK(movement_type IN ('stock_received','reserved','released','sold','adjustment','supplier_update')),
 quantity NUMERIC(12,3) NOT NULL CHECK(quantity>0), reference_type VARCHAR(32) NOT NULL DEFAULT '', reference_id VARCHAR(120) NOT NULL DEFAULT '',
 note TEXT NOT NULL DEFAULT '', actor_id UUID REFERENCES ob_users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_inventory_movements_product_idx ON ob_inventory_movements(product_id,created_at DESC);

-- ===================== v3 additions =====================
-- Everything below is additive and safe to run repeatedly: no table, column or row from v2 is removed or rewritten,
-- and the v2 application can still run against this schema if you need to roll back.
ALTER TABLE ob_orders ADD COLUMN IF NOT EXISTS quote_version INTEGER NOT NULL DEFAULT 0;
ALTER TABLE ob_orders ADD COLUMN IF NOT EXISTS quote_expires_at TIMESTAMPTZ;
ALTER TABLE ob_orders ADD COLUMN IF NOT EXISTS client_request_id VARCHAR(80);
ALTER TABLE ob_orders ADD COLUMN IF NOT EXISTS status_changed_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS ob_orders_client_request_idx ON ob_orders(customer_id,client_request_id) WHERE client_request_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS ob_orders_slot_idx ON ob_orders(delivery_zone_id,preferred_delivery_date);
ALTER TABLE ob_order_items ADD COLUMN IF NOT EXISTS substitute_for UUID REFERENCES ob_order_items(id);
ALTER TABLE ob_order_items ADD COLUMN IF NOT EXISTS source_unit_cost NUMERIC(14,2);
ALTER TABLE ob_order_items ADD COLUMN IF NOT EXISTS review_note VARCHAR(240) NOT NULL DEFAULT '';
ALTER TABLE ob_delivery_zones ADD COLUMN IF NOT EXISTS order_cutoff TIME;
ALTER TABLE ob_payments ADD COLUMN IF NOT EXISTS review_reason VARCHAR(40) NOT NULL DEFAULT '';
ALTER TABLE ob_refunds ADD COLUMN IF NOT EXISTS kind VARCHAR(20) NOT NULL DEFAULT 'cancellation';
ALTER TABLE ob_subscriptions ADD COLUMN IF NOT EXISTS delivery_window VARCHAR(80) NOT NULL DEFAULT '';

-- Widen the staff role list (existing roles are untouched).
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='ob_users'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%sourcing_operator%') THEN
  ALTER TABLE ob_users DROP CONSTRAINT IF EXISTS ob_users_role_check;
  ALTER TABLE ob_users ADD CONSTRAINT ob_users_role_check CHECK(role IN ('customer','admin','operations_manager','catalogue_manager','customer_support','finance','sourcing_operator'));
 END IF;
END $$;

CREATE TABLE IF NOT EXISTS ob_order_quotes (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), order_id UUID NOT NULL REFERENCES ob_orders(id) ON DELETE CASCADE, version INTEGER NOT NULL,
 snapshot JSONB NOT NULL, total NUMERIC(14,2) NOT NULL, expires_at TIMESTAMPTZ,
 decision VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK(decision IN ('pending','accepted','declined','superseded','expired')),
 decided_at TIMESTAMPTZ, decided_by UUID REFERENCES ob_users(id), created_by UUID REFERENCES ob_users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 UNIQUE(order_id,version)
);
CREATE TABLE IF NOT EXISTS ob_deliveries (
 order_id UUID PRIMARY KEY REFERENCES ob_orders(id) ON DELETE CASCADE, package_count INTEGER, handling_notes TEXT NOT NULL DEFAULT '',
 quality_checked_by UUID REFERENCES ob_users(id), quality_checked_at TIMESTAMPTZ,
 driver_name VARCHAR(140) NOT NULL DEFAULT '', driver_phone VARCHAR(40) NOT NULL DEFAULT '', tracking_reference VARCHAR(120) NOT NULL DEFAULT '', dispatched_at TIMESTAMPTZ,
 attempts INTEGER NOT NULL DEFAULT 0, last_failure_reason TEXT NOT NULL DEFAULT '', last_failed_at TIMESTAMPTZ,
 received_by VARCHAR(140) NOT NULL DEFAULT '', delivery_note TEXT NOT NULL DEFAULT '', delivered_at TIMESTAMPTZ, updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS ob_support_cases (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), case_number VARCHAR(24) NOT NULL UNIQUE, customer_id UUID NOT NULL REFERENCES ob_users(id),
 order_id UUID NOT NULL REFERENCES ob_orders(id), order_item_id UUID REFERENCES ob_order_items(id), affected_quantity NUMERIC(10,3),
 reason VARCHAR(32) NOT NULL CHECK(reason IN ('missing_item','damaged','poor_quality','wrong_item','late_delivery','cancellation','payment','other')),
 status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','awaiting_customer','resolved')),
 resolution_type VARCHAR(24) CHECK(resolution_type IS NULL OR resolution_type IN ('replacement','partial_refund','full_refund','credit','explanation')),
 resolution_note TEXT NOT NULL DEFAULT '', resolved_at TIMESTAMPTZ, assigned_to UUID REFERENCES ob_users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_support_cases_customer_idx ON ob_support_cases(customer_id,created_at DESC);
CREATE INDEX IF NOT EXISTS ob_support_cases_status_idx ON ob_support_cases(status,created_at);
CREATE TABLE IF NOT EXISTS ob_support_messages (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), case_id UUID NOT NULL REFERENCES ob_support_cases(id) ON DELETE CASCADE, author_id UUID REFERENCES ob_users(id),
 from_staff BOOLEAN NOT NULL DEFAULT FALSE, internal BOOLEAN NOT NULL DEFAULT FALSE, body TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_support_messages_case_idx ON ob_support_messages(case_id,created_at);
CREATE TABLE IF NOT EXISTS ob_saved_baskets (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), customer_id UUID NOT NULL REFERENCES ob_users(id) ON DELETE CASCADE, name VARCHAR(80) NOT NULL,
 items JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_saved_baskets_customer_idx ON ob_saved_baskets(customer_id);
CREATE TABLE IF NOT EXISTS ob_basket_suggestions (
 id UUID PRIMARY KEY DEFAULT gen_random_uuid(), customer_id UUID NOT NULL REFERENCES ob_users(id) ON DELETE CASCADE, profile_id UUID, rules JSONB NOT NULL,
 inputs JSONB NOT NULL, result JSONB NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS ob_basket_suggestions_customer_idx ON ob_basket_suggestions(customer_id,created_at DESC);
INSERT INTO ob_settings(key,value) VALUES
('support_phone','""'::jsonb),('support_email','""'::jsonb),('terms_text','""'::jsonb),('privacy_text','""'::jsonb),
('complaint_window_hours','0'::jsonb),('refunds_need_finance_role','false'::jsonb)
ON CONFLICT(key) DO NOTHING;
