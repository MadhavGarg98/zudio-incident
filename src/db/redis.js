const Redis = require('ioredis')
const dotenv = require('dotenv')

dotenv.config()

class InMemoryCache {
  constructor() {
    this.store = new Map()
    this.ttls = new Map()
  }

  async get(key) {
    if (this.ttls.has(key) && this.ttls.get(key) < Date.now()) {
      this.store.delete(key)
      this.ttls.delete(key)
      return null
    }
    return this.store.get(key) || null
  }

  async set(key, value, mode, ttl) {
    this.store.set(key, value)
    if (mode === 'EX' && ttl) {
      this.ttls.set(key, Date.now() + (ttl * 1000))
    }
    return 'OK'
  }

  async del(key) {
    this.store.delete(key)
    this.ttls.delete(key)
    return 1
  }

  async flushall() {
    this.store.clear()
    this.ttls.clear()
    return 'OK'
  }
}

let activeClient = new InMemoryCache()
let usingRedis = false

if (process.env.REDIS_URL) {
  try {
    const redis = new Redis(process.env.REDIS_URL, {
      maxRetriesPerRequest: 1,
      connectTimeout: 2000,
      showFriendlyErrorStack: true,
    })

    redis.on('connect', () => {
      console.log('Connected to Redis!')
      activeClient = redis
      usingRedis = true
    })

    redis.on('error', (err) => {
      if (usingRedis) {
        console.warn('Redis disconnected, falling back to In-Memory Cache:', err.message)
        activeClient = new InMemoryCache()
        usingRedis = false
      }
    })
  } catch (err) {
    console.warn('Could not initialize Redis, using In-Memory Cache:', err.message)
  }
}

module.exports = {
  get: async (key) => activeClient.get(key),
  set: async (key, value, mode, ttl) => activeClient.set(key, value, mode, ttl),
  del: async (key) => activeClient.del(key),
  flushall: async () => activeClient.flushall(),
  isRedisActive: () => usingRedis,
}
