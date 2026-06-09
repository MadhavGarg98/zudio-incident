const pool = require('../db')
const cache = require('../db/redis')

const checkout = async (req, res) => {
  // BUG FIX #3 & #4: Wrap entire checkout in a DB transaction using a dedicated client.
  // This ensures:
  //   - Stock decrement and order creation are atomic (rollback on any failure)
  //   - Coupon is claimed atomically using an UPDATE...WHERE used=false RETURNING *
  //     to eliminate the double-discount race condition (was: SELECT then separate UPDATE)
  const client = await pool.connect()
  try {
    const userId = req.user.userId
    const { items, couponCode, shippingAddress } = req.body

    if (!items || items.length === 0) {
      return res.status(400).json({ error: 'Cart is empty' })
    }

    if (!shippingAddress) {
      return res.status(400).json({ error: 'Shipping address is required' })
    }

    await client.query('BEGIN')

    // calculate total price by fetching each product
    let totalAmount = 0
    const cartItems = []

    for (const item of items) {
      const productResult = await client.query(
        'SELECT id, name, price, stock FROM products WHERE id = $1 FOR UPDATE',
        [item.productId]
      )

      if (productResult.rows.length === 0) {
        await client.query('ROLLBACK')
        return res.status(404).json({ error: `Product ${item.productId} not found` })
      }

      const product = productResult.rows[0]

      if (product.stock < item.quantity) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: `Insufficient stock for ${product.name}` })
      }

      totalAmount += parseFloat(product.price) * item.quantity
      cartItems.push({ ...item, product })
    }

    let discount = 0

    // BUG FIX #3: Double discount — was SELECT then separate UPDATE (race condition).
    // Fix: atomically claim the coupon with a single UPDATE...WHERE used=false RETURNING *
    // If another request claimed it first, no row is returned and we reject immediately.
    if (couponCode) {
      const couponResult = await client.query(
        'UPDATE coupons SET used = true WHERE code = $1 AND used = false AND expires_at > NOW() RETURNING *',
        [couponCode]
      )

      if (couponResult.rows.length === 0) {
        await client.query('ROLLBACK')
        return res.status(400).json({ error: 'Invalid, expired, or already used coupon' })
      }

      discount = parseFloat(couponResult.rows[0].discount_amount)
      totalAmount = Math.max(0, totalAmount - discount)
    }

    // create the order
    const orderResult = await client.query(
      'INSERT INTO orders (user_id, total_amount, discount, shipping_address, status) VALUES ($1, $2, $3, $4, $5) RETURNING *',
      [userId, totalAmount, discount, shippingAddress, 'pending']
    )

    const order = orderResult.rows[0]

    // insert order items
    for (const item of cartItems) {
      await client.query(
        'INSERT INTO order_items (order_id, product_id, unit_price_at_purchase, quantity) VALUES ($1, $2, $3, $4)',
        [order.id, item.productId, item.product.price, item.quantity]
      )
    }

    // BUG FIX #4: Stock never decremented — was commented out with a TODO.
    // Fix: decrement stock for each item inside the transaction so it rolls back on failure.
    for (const item of cartItems) {
      await client.query(
        'UPDATE products SET stock = stock - $1 WHERE id = $2',
        [item.quantity, item.productId]
      )
    }

    await client.query('COMMIT')

    // Invalidate product cache since stock changed
    try {
      await cache.flushall()
    } catch (cacheErr) {
      console.warn('Failed to clear cache on checkout:', cacheErr.message)
    }

    res.status(201).json({
      message: 'Order placed successfully',
      order,
      discount,
    })
  } catch (err) {
    await client.query('ROLLBACK')
    console.error('checkout error:', err.message)
    res.status(500).json({ error: 'Checkout failed' })
  } finally {
    client.release()
  }
}

module.exports = { checkout }
