import assert from 'node:assert/strict'
import { once } from 'node:events'
import net from 'node:net'
import pg from 'pg'
import { monitorPostgres } from '../api/postgres-connection.ts'

// Local PostgreSQL wire fixture. No external credentials or real database.
let peer, writes = 0
const ready = Buffer.from('5a0000000549', 'hex')
const server = net.createServer(socket => {
  peer = socket
  socket.once('data', () => {
    socket.write(Buffer.concat([Buffer.from('520000000800000000','hex'), ready]))
    socket.on('data', bytes => {
      if (bytes[0] !== 81) return
      if (bytes.includes('INSERT')) { writes++; socket.destroy(); return }
      socket.write(Buffer.concat([Buffer.from('43000000074f4b00','hex'), ready]))
    })
  })
})
server.listen(0,'127.0.0.1')
await once(server,'listening')
const pool = new pg.Pool({host:'127.0.0.1', port:server.address().port, ssl:false, max:1, connectionTimeoutMillis:2000})
monitorPostgres(pool, 'fixture')
try {
  const checked = await pool.connect()
  const closed = once(checked,'error')
  peer.destroy()
  await closed
  await assert.rejects(checked.query('COMMIT'))
  checked.release()
  await pool.query('SELECT 1')
  const idle = once(pool,'error')
  peer.destroy()
  await idle
  await assert.rejects(pool.query('INSERT INTO fixture VALUES (1)'))
  await pool.query('SELECT 1')
  assert.equal(writes, 1)
  console.log('PASS checked-out, idle and in-flight disconnects, fresh client recovery, no replay')
} finally {
  await pool.end()
  server.close()
}
