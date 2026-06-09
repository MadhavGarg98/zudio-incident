const pool = require('../db')
const cache = require('../db/redis')
const { validationResult } = require('express-validator')

// get all products with optional category filter and search
const getProducts = async (req, res) => {
  try {
    const { category, search, limit = 20, offset = 0 } = req.query

    // Generate unique cache key based on query parameters
    const cacheKey = `products:all:cat:${category || ''}:search:${search || ''}:limit:${limit}:offset:${offset}`

    // Try fetching from Redis cache
    const cachedData = await cache.get(cacheKey)
    if (cachedData) {
      res.setHeader('X-Cache', 'HIT')
      return res.json(JSON.parse(cachedData))
    }

    res.setHeader('X-Cache', 'MISS')

    let result

    if (search) {
      // BUG FIX #1: SQL injection — was concatenating raw user input directly into query string.
      // Fix: use parameterised query with $1 placeholder; driver escapes the value safely.
      result = await pool.query(
        'SELECT * FROM products WHERE name ILIKE $1',
        [`%${search}%`]
      )
    } else if (category) {
      result = await pool.query(
        'SELECT p.*, c.name as category_name FROM products p JOIN categories c ON p.category_id = c.id WHERE c.name = $1 LIMIT $2 OFFSET $3',
        [category, parseInt(limit), parseInt(offset)]
      )
    } else {
      result = await pool.query(
        'SELECT p.*, c.name as category_name FROM products p JOIN categories c ON p.category_id = c.id ORDER BY p.created_at DESC LIMIT $1 OFFSET $2',
        [parseInt(limit), parseInt(offset)]
      )
    }

    const responseData = {
      products: result.rows,
      count: result.rows.length,
    }

    // Cache the response in Redis for 5 minutes (300 seconds)
    await cache.set(cacheKey, JSON.stringify(responseData), 'EX', 300)

    res.json(responseData)
  } catch (err) {
    console.error('getProducts error:', err.message)
    res.status(500).json({ error: 'Failed to fetch products' })
  }
}

// get single product by id
const getProductById = async (req, res) => {
  try {
    const { id } = req.params
    const cacheKey = `products:id:${id}`

    // Try fetching from cache
    const cachedProduct = await cache.get(cacheKey)
    if (cachedProduct) {
      res.setHeader('X-Cache', 'HIT')
      return res.json(JSON.parse(cachedProduct))
    }

    res.setHeader('X-Cache', 'MISS')

    const result = await pool.query(
      'SELECT p.*, c.name as category_name FROM products p JOIN categories c ON p.category_id = c.id WHERE p.id = $1',
      [id]
    )

    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Product not found' })
    }

    const product = result.rows[0]

    // Cache product lookup for 5 minutes
    await cache.set(cacheKey, JSON.stringify(product), 'EX', 300)

    res.json(product)
  } catch (err) {
    console.error('getProductById error:', err.message)
    res.status(500).json({ error: 'Failed to fetch product' })
  }
}

module.exports = { getProducts, getProductById }
