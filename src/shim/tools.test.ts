// post_message の説明が、どの request を閉じるかと body の扱いを書いていること (C208、protocol.md §2 返信待ち・C157)
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { SHIM_TOOLS } from './tools.js'

const post = SHIM_TOOLS.find((t) => t.name === 'post_message')!

describe('post_message の説明', () => {
  it('どの open request を閉じるかを、reply_to あり・なし・notice の別に書く', () => {
    const d = post.description
    assert.match(d, /whose reply_to names an open request closes that request only/)
    assert.match(d, /Without reply_to, or when reply_to names no open request from that party, it closes every open request from that party/)
    assert.match(d, /A notice without reply_to closes nothing/)
  })

  it('body は手を加えず届くことと、全体が 1 MB 以下であることを書く', () => {
    const body = (post.inputSchema.properties as Record<string, { description: string }>).body!.description
    assert.match(body, /delivered as is/)
    assert.match(body, /1 MB or smaller/)
  })
})
