import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAudioTags } from './audioTags.ts'
import { audioExts, allExts, isAudioExt, isIndexableMedia, thumbnailExts } from './validation.ts'
import { needsFullWalk } from './indexFormat.ts'

// Shapes as ffprobe -print_format json -show_format -show_streams prints them.
test('ID3 tags on the format (MP3)', () => {
  const t = parseAudioTags({
    format: {
      duration: '215.380000',
      tags: { title: 'Track 1', artist: 'Some Band', album: 'First Album', date: '2019' }
    },
    streams: [{ codec_type: 'audio' }, { codec_type: 'video', disposition: { attached_pic: 1 } }]
  })
  assert.deepEqual(t, {
    title: 'Track 1',
    artist: 'Some Band',
    album: 'First Album',
    year: '2019',
    durationSec: 215,
    hasArtwork: true
  })
})

test('Vorbis comments: upper case, on the stream (OGG/Opus), full dates cut to the year', () => {
  const t = parseAudioTags({
    format: { duration: '61.9' },
    streams: [
      { codec_type: 'audio', tags: { TITLE: 'Field Recording', ARTIST: 'Me', DATE: '2024-06-14' } }
    ]
  })
  assert.deepEqual(t, {
    title: 'Field Recording',
    artist: 'Me',
    album: null,
    year: '2024',
    durationSec: 62,
    hasArtwork: false
  })
})

test('nothing usable: every field null, never a throw', () => {
  for (const junk of [
    null,
    undefined,
    'x',
    {},
    { format: { duration: 'n/a', tags: { title: '   ' } }, streams: 'no' }
  ]) {
    assert.deepEqual(parseAudioTags(junk), {
      title: null,
      artist: null,
      album: null,
      year: null,
      durationSec: null,
      hasArtwork: false
    })
  }
})

test('tag text is trimmed and capped so a hostile file cannot flood the viewer', () => {
  const t = parseAudioTags({ format: { tags: { title: '  ' + 'x'.repeat(5000) + '  ' } } })
  assert.equal(t.title!.length, 200)
})

test('audio files are indexed and get a thumbnail attempt (embedded cover art)', () => {
  for (const ext of ['.mp3', '.m4a', '.flac', '.wav', '.aac', '.ogg', '.opus', '.wma']) {
    assert.ok(audioExts.includes(ext), ext)
    assert.ok(allExts.includes(ext), ext)
    assert.ok(thumbnailExts.includes(ext), ext)
    assert.ok(isAudioExt(ext.toUpperCase()), ext)
  }
  assert.ok(isIndexableMedia('C:\\Music\\Song Title.MP3'))
  assert.equal(isAudioExt('.mp4'), false)
})

test('a volume last walked by 1.2-1.5 (format 2) walks once more, so its music is found', () => {
  assert.equal(needsFullWalk({ 'vol-A': 2 }, 'vol-A'), true)
})
