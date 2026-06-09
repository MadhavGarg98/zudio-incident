const http = require('http')
const app = require('../src/app')
const cache = require('../src/db/redis')
const pool = require('../src/db')

const PORT = 3333
const REQUESTS_COUNT = 50

const makeRequest = (url) => {
  return new Promise((resolve, reject) => {
    const start = performance.now()
    http.get(url, (res) => {
      let data = ''
      res.on('data', (chunk) => { data += chunk })
      res.on('end', () => {
        const duration = performance.now() - start
        resolve({
          statusCode: res.statusCode,
          cacheHeader: res.headers['x-cache'] || 'NONE',
          duration,
        })
      })
    }).on('error', reject)
  })
}

const runBenchmark = async () => {
  // Start server
  const server = app.listen(PORT, async () => {
    console.log(`Benchmark server listening on port ${PORT}`)

    try {
      // 1. Clear cache
      console.log('Flushing cache...')
      await cache.flushall()

      // 2. Measure first request (Cache MISS)
      console.log('Sending first request (Cache MISS)...')
      const firstReq = await makeRequest(`http://localhost:${PORT}/api/products`)
      console.log(`First request: Status=${firstReq.statusCode}, Cache=${firstReq.cacheHeader}, Time=${firstReq.duration.toFixed(2)}ms`)

      // 3. Measure subsequent requests (Cache HIT)
      console.log(`Sending ${REQUESTS_COUNT} concurrent/sequential requests (Cache HIT)...`)
      const durations = []
      for (let i = 0; i < REQUESTS_COUNT; i++) {
        const req = await makeRequest(`http://localhost:${PORT}/api/products`)
        durations.push(req.duration)
      }

      // 4. Calculate statistics
      durations.sort((a, b) => a - b)
      const sum = durations.reduce((acc, val) => acc + val, 0)
      const mean = sum / durations.length
      const p99Index = Math.min(durations.length - 1, Math.floor(durations.length * 0.99))
      const p99 = durations[p99Index]

      console.log('\n================ BENCHMARK RESULTS ================')
      console.log(`Redis Cache Active: ${cache.isRedisActive() ? 'YES' : 'NO (Using In-Memory Fallback)'}`)
      console.log(`First Request (Cache MISS): ${firstReq.duration.toFixed(2)} ms`)
      console.log(`Subsequent ${REQUESTS_COUNT} Requests (Cache HIT):`)
      console.log(`  - Mean Response Time: ${mean.toFixed(2)} ms`)
      console.log(`  - P99 Response Time : ${p99.toFixed(2)} ms`)
      console.log('====================================================\n')

      // Clean up and exit
      server.close()
      await pool.end()
      process.exit(0)
    } catch (err) {
      console.error('Benchmark failed:', err.message)
      server.close()
      await pool.end()
      process.exit(1)
    }
  })
}

runBenchmark()
