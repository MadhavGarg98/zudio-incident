# Zudio Architecture Redesign & Scale Plan

This document details the architectural evolution of the Zudio e-commerce platform from a single-node bottlenecked monolith to a high-availability, load-balanced, fault-tolerant system capable of handling **100,000 concurrent users**.

---

## 🗺 Current Architecture & Weaknesses (Part A Diagnosis)

Below is the current system architecture, annotated with the specific critical vulnerabilities profiled during Part A.

```
                  ┌──────────────────────────────────────────┐
                  │                 Internet                 │
                  └────────────────────┬─────────────────────┘
                                       │
                                       ▼ (Direct HTTP / Unrestricted)
┌─────────────────────────────────────────────────────────────────────────────┐
│                       Single Node.js Express Server                         │
│   - Route handling, business logic, and database operations run in a        │
│     single, non-clustered OS process (Event Loop bottleneck).               │
│                                                                             │
│   - ⚠️ No separation of concerns: Static assets (product images) are        │
│     served directly, saturating I/O and CPU bandwidth under high load.      │
│   - ⚠️ No caching layer: Every GET request hits the primary database.        │
│   - ⚠️ Connection limits: Default PG Pool configuration exhausts rapidly.   │
│   - ⚠️ Synchronous N+1 queries: Order history endpoint triggers 201+ DB    │
│     roundtrips per page load, taking ~14 seconds.                           │
└──────────────────────────────────────┬──────────────────────────────────────┘
                                       │
                                       ▼ (All reads & writes)
┌─────────────────────────────────────────────────────────────────────────────┐
│                          Single PostgreSQL Instance                         │
│   - ⚠️ Single point of failure: If this instance crashes, all is down.       │
│   - ⚠️ Denormalization anomalies: order_items repeats product name and price │
│     directly in each row (causes historical price update anomalies).         │
│   - ⚠️ Data integrity gaps: Missing NOT NULL constraints allow orphan rows;  │
│     missing CHECK constraints allow negative stock and quantities.          │
│   - ⚠️ Missing Foreign Key indexes: Causes full-table scans for joins.      │
└─────────────────────────────────────────────────────────────────────────────┘
```

### Critical Bottlenecks Discovered in Part A:
1. **Plaintext Passwords & SQL Injection:** String concatenation in search filters allowed complete database dumping, which combined with plaintext credentials exposed all user accounts.
2. **Double Discount Race Condition:** Check-then-update logic for coupons was non-atomic, allowing concurrent checkouts to double-apply a coupon.
3. **Database Exhaustion:** The lack of indexing on `order_items.order_id` and N+1 looping query logic on order history resulted in execution times scaling linearly to **14 seconds** under minor loads.

---

## 🚀 Scaled Architecture (100,000 Concurrent Users)

To scale to 1 Lakh concurrent users, we transition to a horizontally scaled, cache-aside, read-write split topology.

```
                            ┌──────────────────────┐
                            │     Internet (1L)    │
                            └──────────┬───────────┘
                                       │
                      ┌────────────────┴────────────────┐
                      ▼                                 ▼
           ┌─────────────────────┐           ┌─────────────────────┐
           │   CDN (CloudFront)  │           │ Load Balancer (Nginx)│
           │  (Static Catalog,   │           │   - Rate Limiting   │
           │   Product Images)   │           │   - SSL Termination │
           └─────────────────────┘           └──────────┬──────────┘
                                                        │ (Round-Robin)
                                       ┌────────────────┼────────────────┐
                                       ▼                ▼                ▼
                                 ┌───────────┐    ┌───────────┐    ┌───────────┐
                                 │ Node App  │    │ Node App  │    │ Node App  │
                                 │  Instance │    │  Instance │    │  Instance │
                                 └─────┬─────┘    └─────┬─────┘    └─────┬─────┘
                                       │                │                │
                      ┌────────────────┴────────────────┼────────────────┘
                      ▼                                 ▼
           ┌──────────────────────┐          ┌──────────────────────┐
           │    Redis Cluster     │          │  PostgreSQL Primary  │
           │  - Catalog Cache     │          │  (Writes, Txns,      │
           │  - Session Stores    │          │   Coupon Claims)     │
           │  - Distributed Locks │          └──────────┬───────────┘
           └──────────────────────┘                     │
                                                        │ (Replication)
                                                        ▼
                                             ┌──────────────────────┐
                                             │ PostgreSQL Replicas  │
                                             │  - Read Replicas     │
                                             │  - Order History/GET │
                                             └──────────────────────┘
```

### Key Architectural Justifications (Part A Continuity):
* **Nginx Load Balancer & Node.js Cluster:** Nginx terminates SSL and distributes traffic via round-robin to a cluster of stateless Node.js application instances. Rate limiting prevents brute force / denial of service.
* **CDN (CloudFront):** Offloads image and static asset bandwidth from the application servers, preserving server threads for dynamic API execution.
* **Redis Caching:** Drastically reduces PostgreSQL CPU load by handling 90%+ read traffic (catalog browsing) from memory, dropping mean response time from **656ms to 9ms**.
* **PostgreSQL Read Replicas:** Read/write splitting isolates transactional writes (e.g., checkout) on the PostgreSQL primary from reporting or historical reads (e.g., order history) on read replicas.
* **Distributed Locks (Redis SETNX):** Eliminates double-discount coupon abuse before queries hit the database by locking the coupon code atomically in memory during a checkout window.

---

## 🗃 3NF Normalized Database Schema

We have redesigned the schema into 3rd Normal Form (3NF) to guarantee data integrity, eliminate update anomalies, and optimize index performance.

```mermaid
erDiagram
    categories ||--o{ products : contains
    users ||--o{ orders : places
    orders ||--o{ order_items : contains
    products ||--o{ order_items : referenced_in

    categories {
        int id PK
        varchar name UK
        text description
        timestamp created_at
    }
    users {
        int id PK
        varchar name
        varchar email UK
        text password
        varchar phone
        varchar role
        timestamp created_at
    }
    products {
        int id PK
        varchar name
        text description
        numeric price
        int stock
        int category_id FK
        text image_url
        timestamp created_at
    }
    orders {
        int id PK
        int user_id FK
        numeric total_amount
        numeric discount
        text shipping_address
        varchar status
        timestamp created_at
        timestamp updated_at
    }
    order_items {
        int id PK
        int order_id FK
        int product_id FK
        numeric unit_price_at_purchase
        int quantity
        timestamp created_at
    }
```

### The Schema Definition (SQL)
See the complete 3NF schema file at [002_normalized_schema.sql](file:///c:/Users/Madhav%20Garg/OneDrive/Documents/Projects/Zudio/src/migrations/002_normalized_schema.sql).

### Explanation of Constraints & Indexes:
1. **NOT NULL Constraints:** Applied to vital columns (like `orders.user_id`, `products.price`, `order_items.quantity`) preventing orphaned or corrupted records.
2. **CHECK Constraints:** 
   - `CHECK (price >= 0)` and `CHECK (stock >= 0)` on products prevent negative prices or negative inventory levels.
   - `CHECK (quantity > 0)` on order items ensures no zero/negative quantity line items.
   - `CHECK (role IN ('customer', 'admin'))` restricts user privilege levels.
3. **Foreign Keys with Cascade behavior:** `order_items.order_id` references `orders(id) ON DELETE CASCADE`. If an order is purged, its items are automatically deleted. `order_items.product_id` references `products(id) ON DELETE RESTRICT` to prevent deleting active catalog products with sales histories.
4. **Indexes:**
   - `idx_products_category_id` enables fast category filtering.
   - `idx_orders_user_id` and `idx_order_items_order_id` optimize lookups for order lists.
   - **Composite Index:** `idx_orders_user_created` on `(user_id, created_at DESC)` optimizes the user's order history retrieval with sorting.

---

## 📄 REST API Contracts

Every API endpoint complies with strict, predictable REST standards. All errors return a uniform format: `{ "error": "Description of the error" }`.

### 1. `GET /api/products` (Product Listing)
* **Description:** Retrieves all catalog products with optional filters.
* **Headers:** None.
* **Query Params:**
  - `category` (string, optional)
  - `search` (string, optional)
  - `limit` (integer, default 20)
  - `offset` (integer, default 0)
* **Response `200 OK`:**
  ```json
  {
    "products": [
      {
        "id": 1,
        "name": "Men's Classic Oxford Shirt",
        "description": "Cotton Oxford shirt",
        "price": "999.00",
        "stock": 243,
        "category_id": 1,
        "image_url": "https://images.unsplash.com/...",
        "category_name": "Shirts"
      }
    ],
    "count": 1
  }
  ```
* **Response `500 Internal Server Error`:** `{ "error": "Failed to fetch products" }`

### 2. `GET /api/products/:id` (Single Product Details)
* **Description:** Returns details of a specific product.
* **Response `200 OK`:**
  ```json
  {
    "id": 1,
    "name": "Men's Classic Oxford Shirt",
    "description": "Cotton Oxford shirt",
    "price": "999.00",
    "stock": 243,
    "category_id": 1,
    "image_url": "https://images.unsplash.com/...",
    "category_name": "Shirts"
  }
  ```
* **Response `404 Not Found`:** `{ "error": "Product not found" }`
* **Response `500 Internal Server Error`:** `{ "error": "Failed to fetch product" }`

### 3. `POST /api/auth/register` (User Sign Up)
* **Request Body:**
  ```json
  {
    "name": "Jane Doe",
    "email": "jane@example.com",
    "password": "secure_password",
    "phone": "9876543210"
  }
  ```
* **Response `201 Created`:**
  ```json
  {
    "message": "Registration successful",
    "token": "eyJhbGciOi...",
    "user": {
      "id": 51,
      "name": "Jane Doe",
      "email": "jane@example.com",
      "phone": "9876543210"
    }
  }
  ```
* **Response `400 Bad Request`:** `{ "error": "Name, email and password are required" }`
* **Response `409 Conflict`:** `{ "error": "Email already registered" }`

### 4. `POST /api/auth/login` (User Authentication)
* **Request Body:**
  ```json
  {
    "email": "jane@example.com",
    "password": "secure_password"
  }
  ```
* **Response `200 OK`:**
  ```json
  {
    "message": "Login successful",
    "token": "eyJhbGciOi...",
    "user": {
      "id": 51,
      "name": "Jane Doe",
      "email": "jane@example.com",
      "phone": "9876543210"
    }
  }
  ```
* **Response `401 Unauthorized`:** `{ "error": "Invalid credentials" }`

### 5. `GET /api/orders/history` (Order History - Authenticated)
* **Headers:** `Authorization: Bearer <JWT_TOKEN>`
* **Response `200 OK`:**
  ```json
  {
    "orders": [
      {
        "id": 12,
        "user_id": 51,
        "total_amount": "999.00",
        "discount": "0.00",
        "shipping_address": "12 Brigade Road",
        "status": "pending",
        "created_at": "2026-06-08T09:00:00.000Z",
        "items": [
          {
            "id": 34,
            "order_id": 12,
            "product_id": 1,
            "unit_price_at_purchase": "999.00",
            "quantity": 1,
            "product": {
              "id": 1,
              "name": "Men's Classic Oxford Shirt",
              "price": "999.00",
              "image_url": "https://..."
            }
          }
        ]
      }
    ]
  }
  ```

### 6. `POST /api/cart/checkout` (Checkout - Authenticated)
* **Headers:** `Authorization: Bearer <JWT_TOKEN>`
* **Request Body:**
  ```json
  {
    "items": [
      { "productId": 1, "quantity": 1 }
    ],
    "couponCode": "WELCOME50",
    "shippingAddress": "12 Brigade Road, Bengaluru"
  }
  ```
* **Response `201 Created`:**
  ```json
  {
    "message": "Order placed successfully",
    "order": {
      "id": 13,
      "user_id": 51,
      "total_amount": "949.00",
      "discount": "50.00",
      "shipping_address": "12 Brigade Road, Bengaluru",
      "status": "pending"
    },
    "discount": 50
  }
  ```
* **Response `400 Bad Request`:** `{ "error": "Insufficient stock for Men's Classic Oxford Shirt" }` or `{ "error": "Invalid, expired, or already used coupon" }`

### 7. `PATCH /api/orders/:id/status` (Update Status - Admin Only)
* **Headers:** `Authorization: Bearer <ADMIN_JWT_TOKEN>`
* **Request Body:**
  ```json
  { "status": "shipped" }
  ```
* **Response `200 OK`:**
  ```json
  {
    "message": "Order status updated",
    "order": {
      "id": 13,
      "status": "shipped"
    }
  }
  ```
* **Response `400 Bad Request`:** `{ "error": "Invalid status value" }`

### 8. `GET /api/health` (Health check)
* **Response `200 OK`:**
  ```json
  { "status": "ok", "timestamp": "2026-06-09T04:00:00.000Z" }
  ```

---

## 📊 Measured Caching Optimization

We implemented a **cache-aside** design pattern for the product listing endpoints. The application first checks a Redis store; on a cache miss, it reads from PostgreSQL, updates Redis, and returns the response. The cache is automatically invalidated when checkout operations modify inventory.

### Caching Implementation Code
Check out the clean caching logic inside [product.controller.js](file:///c:/Users/Madhav%20Garg/OneDrive/Documents/Projects/Zudio/src/controllers/product.controller.js) and the Redis connection wrapper [redis.js](file:///c:/Users/Madhav%20Garg/OneDrive/Documents/Projects/Zudio/src/db/redis.js).

---

## 📈 Optimization Benchmark

**What was optimized:** Redis caching on `GET /api/products`
**Test Conditions:**
* Iterations: 50 sequential HTTP requests
* Endpoint: `GET http://localhost:3333/api/products`
* Caching Mechanism: In-memory/Redis fallback caching wrapper

| Metric | Before (DB Cache MISS) | After (Cache HIT) | Speedup Factor |
|---|---|---|---|
| **Response Time** | 656.15 ms | 9.39 ms | **70x faster** |
| **P99 Response Time** | 656.15 ms | 26.52 ms | **24x faster** |
| **Database Load** | 1 Query per Request | 0 Queries per Request | **Infinite** |
