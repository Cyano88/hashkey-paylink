import assert from 'node:assert/strict'
import { build } from 'vite'

// Exercise both production configs without building the app or touching dist.
async function sample(configFile, enabled) {
  if (enabled) process.env.REPORT_COMPRESSED_SIZE = '1'
  else delete process.env.REPORT_COMPRESSED_SIZE
  let reportCompressedSize
  const { output } = await build({
    configFile,
    logLevel: 'silent',
    build: { write: false, rollupOptions: { input: 'virtual:sample' } },
    plugins: [{
      name: 'sample',
      configResolved(config) { reportCompressedSize = config.build.reportCompressedSize },
      resolveId: id => id === 'virtual:sample' ? '\0sample.js' : null,
      load: id => id === '\0sample.js' ? 'console.log("sample")' : null,
    }],
  })
  assert.equal(reportCompressedSize, enabled, configFile)
  return output.map(file => [file.fileName, file.type === 'chunk' ? file.code : file.source])
}

for (const configFile of ['vite.config.ts', 'grant-site/vite.config.mjs']) {
  assert.deepEqual(await sample(configFile, false), await sample(configFile, true))
  console.log(configFile, 'gzip reporting is opt-in and output is unchanged')
}
