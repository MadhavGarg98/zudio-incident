const pool = require('../db')

// get all orders for the logged in user
const getOrderHistory = async (req, res) => {
  try {
    const userId = req.user.userId

    // fetch all orders for this user
    const ordersResult = await pool.query(
      'SELECT * FROM orders WHERE user_id = $1 ORDER BY created_at DESC',
      [userId]
    )

    const orders = ordersResult.rows

    if (orders.length === 0) {
      return res.json({ orders: [] })
    }

    // BUG FIX #5: N+1 query — was issuing 1 query per order + 1 query per item per order
    // (e.g. 20 orders × 5 items = 101 queries, causing ~14s response times).
    // Fix: fetch all order items and their product details in a single JOIN query,
    // then map them back to orders in JavaScript — 2 total queries regardless of volume.
    const orderIds = orders.map(o => o.id)

    const itemsResult = await pool.query(
      `SELECT oi.*, oi.unit_price_at_purchase AS unit_price, p.name AS p_name, p.price AS p_price, p.image_url AS p_image_url
       FROM order_items oi
       LEFT JOIN products p ON oi.product_id = p.id
       WHERE oi.order_id = ANY($1)`,
      [orderIds]
    )

    // group items by order_id
    const itemsByOrder = {}
    for (const item of itemsResult.rows) {
      if (!itemsByOrder[item.order_id]) itemsByOrder[item.order_id] = []
      itemsByOrder[item.order_id].push({
        ...item,
        product: item.p_name
          ? { id: item.product_id, name: item.p_name, price: item.p_price, image_url: item.p_image_url }
          : null,
      })
    }

    // attach items to each order
    for (const order of orders) {
      order.items = itemsByOrder[order.id] || []
    }

    res.json({ orders })
  } catch (err) {
    console.error('getOrderHistory error:', err.message)
    res.status(500).json({ error: 'Failed to fetch order history' })
  }
}

// update order status — admin only
const updateOrderStatus = async (req, res) => {
  try {
    const { id } = req.params
    const { status } = req.body

    const validStatuses = ['pending', 'confirmed', 'shipped', 'delivered', 'cancelled']
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ error: 'Invalid status value' })
    }

    const result = await pool.query(
      'UPDATE orders SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *',
      [status, id]
    )

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Order not found' })
    }

    res.json({ message: 'Order status updated', order: result.rows[0] })
  } catch (err) {
    console.error('updateOrderStatus error:', err.message)
    res.status(500).json({ error: 'Failed to update order status' })
  }
}

module.exports = { getOrderHistory, updateOrderStatus }
