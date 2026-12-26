// IPC probe only. Audio decoding is verified separately with a speech sample.
process.on('message', ({id, pcm}) => {
  const op = pcm[0]
  if (op === 2) return
  if (op === 3) process.exit(1)
  if (op === 4) return process.send({id: id + 1, text: 'wrong recipient'})
  if (op === 5) return process.send({id, error: 'private text should never escape'})
  process.send({id, text: String(process.pid) + '/' + op})
})
