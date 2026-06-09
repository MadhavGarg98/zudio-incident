-- Migration: 002_normalized_schema
-- Complete 3NF Normalized Zudio e-commerce schema

DROP TABLE IF EXISTS order_items CASCADE;
DROP TABLE IF EXISTS orders CASCADE;
DROP TABLE IF EXISTS coupons CASCADE;
DROP TABLE IF EXISTS products CASCADE;
DROP TABLE IF EXISTS categories CASCADE;
DROP TABLE IF EXISTS users CASCADE;

-- ------------------------------------------------------------
-- categories
-- ------------------------------------------------------------
CREATE TABLE categories (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(100) UNIQUE NOT NULL,
  description TEXT,
  created_at  TIMESTAMP DEFAULT NOW()
);

-- ------------------------------------------------------------
-- users
-- ------------------------------------------------------------
CREATE TABLE users (
  id         SERIAL PRIMARY KEY,
  name       VARCHAR(255) NOT NULL,
  email      VARCHAR(255) UNIQUE NOT NULL,
  password   TEXT NOT NULL,
  phone      VARCHAR(20),
  role       VARCHAR(20) DEFAULT 'customer' NOT NULL CHECK (role IN ('customer', 'admin')),
  created_at TIMESTAMP DEFAULT NOW()
);

-- ------------------------------------------------------------
-- products
-- ------------------------------------------------------------
CREATE TABLE products (
  id          SERIAL PRIMARY KEY,
  name        VARCHAR(255) NOT NULL,
  description TEXT,
  price       NUMERIC(10, 2) NOT NULL CHECK (price >= 0),
  stock       INTEGER DEFAULT 0 NOT NULL CHECK (stock >= 0),
  category_id INTEGER NOT NULL REFERENCES categories(id),
  image_url   TEXT,
  created_at  TIMESTAMP DEFAULT NOW()
);

-- Index on category_id for category filtering
CREATE INDEX idx_products_category_id ON products(category_id);

-- ------------------------------------------------------------
-- orders
-- ------------------------------------------------------------
CREATE TABLE orders (
  id               SERIAL PRIMARY KEY,
  user_id          INTEGER NOT NULL REFERENCES users(id),
  total_amount     NUMERIC(10, 2) NOT NULL CHECK (total_amount >= 0),
  discount         NUMERIC(10, 2) DEFAULT 0 NOT NULL CHECK (discount >= 0),
  shipping_address TEXT NOT NULL,
  status           VARCHAR(50) DEFAULT 'pending' NOT NULL CHECK (status IN ('pending', 'confirmed', 'shipped', 'delivered', 'cancelled')),
  created_at       TIMESTAMP DEFAULT NOW(),
  updated_at       TIMESTAMP DEFAULT NOW()
);

-- Index on user_id for customer order queries
CREATE INDEX idx_orders_user_id ON orders(user_id);
-- Composite index on (user_id, created_at DESC) for fast paginated/sorted history
CREATE INDEX idx_orders_user_created ON orders(user_id, created_at DESC);

-- ------------------------------------------------------------
-- order_items
-- 3NF: Product details live in products; we only store unit_price_at_purchase
-- ------------------------------------------------------------
CREATE TABLE order_items (
  id                     SERIAL PRIMARY KEY,
  order_id               INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id             INTEGER NOT NULL REFERENCES products(id),
  unit_price_at_purchase NUMERIC(10, 2) NOT NULL CHECK (unit_price_at_purchase >= 0),
  quantity               INTEGER NOT NULL CHECK (quantity > 0),
  created_at             TIMESTAMP DEFAULT NOW()
);

-- Index on order_id for joining items to orders
CREATE INDEX idx_order_items_order_id ON order_items(order_id);
-- Index on product_id for product popularity or reverse lookups
CREATE INDEX idx_order_items_product_id ON order_items(product_id);

-- ------------------------------------------------------------
-- coupons
-- ------------------------------------------------------------
CREATE TABLE coupons (
  id              SERIAL PRIMARY KEY,
  code            VARCHAR(50) UNIQUE NOT NULL,
  discount_amount NUMERIC(10, 2) NOT NULL CHECK (discount_amount >= 0),
  used            BOOLEAN DEFAULT false NOT NULL,
  expires_at      TIMESTAMP NOT NULL,
  created_at      TIMESTAMP DEFAULT NOW()
);
