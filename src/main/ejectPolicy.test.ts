import { test } from 'node:test'
import assert from 'node:assert/strict'
import { canOfferEject, parseHelperOutput, vetoMessage, refusalMessage } from './ejectPolicy.ts'

const vol = '\\\\?\\Volume{8b027a84-8a98-4d30-9576-af50adcdfa93}\\'

test('eject is offered for a USB drive even though it reports as a fixed disk', () => {
  assert.equal(canOfferEject({ name: 'G:', connectionType: 'external', volumeId: vol }, 'C:'), true)
})

test('eject is never offered for internal, unknown, unverified or the system drive', () => {
  assert.equal(canOfferEject({ name: 'D:', connectionType: 'internal', volumeId: vol }, 'C:'), false)
  assert.equal(canOfferEject({ name: 'D:', connectionType: 'unknown', volumeId: vol }, 'C:'), false)
  assert.equal(canOfferEject({ name: 'G:', connectionType: 'external', volumeId: null }, 'C:'), false)
  assert.equal(canOfferEject({ name: 'G:', connectionType: 'external', volumeId: vol, identityUnverified: true }, 'C:'), false)
  // Windows installed on a USB disk (Windows To Go): still never offered.
  assert.equal(canOfferEject({ name: 'C:', connectionType: 'external', volumeId: vol }, 'c:'), false)
})

test('helper output: the JSON line is read, and anything else is no answer', () => {
  // Captured from driveEject.ps1 -Action plan -Letter G on the owner's machine.
  const out =
    '{"ok":true,"error":"","letter":"G:","instanceId":"USB\\\\VID_0781\\u0026PID_55AE\\\\MSFT30323430363146343034333739",' +
    '"deviceName":"SanDisk Extreme 55AE SCSI Disk Device","letters":["G:"],"cmResult":0,"vetoType":0,"vetoName":null,' +
    '"confirmed":false,"attempts":0,"blockers":[]}'
  const r = parseHelperOutput('WARNING: something\r\n' + out + '\r\n')
  assert.ok(r)
  assert.equal(r.ok, true)
  assert.equal(r.instanceId, 'USB\\VID_0781&PID_55AE\\MSFT30323430363146343034333739')
  assert.deepEqual(r.letters, ['G:'])
  assert.equal(parseHelperOutput(''), null)
  assert.equal(parseHelperOutput('Add-Type : Cannot add type.'), null)
  assert.equal(parseHelperOutput('{"not":"ours"}'), null)
})

test('a veto names the program Windows logged, and says what to do', () => {
  const m = vetoMessage(5, 'STORAGE\\Volume\\{x}', [
    { Process: 'explorer.exe', Pid: 4120 },
    { Process: 'explorer.exe', Pid: 4120 }
  ])
  assert.match(m.reason, /file or folder open/)
  assert.match(m.reason, /In use by: explorer\.exe\.$/)
  assert.match(m.hint, /Close any program/)
  assert.match(vetoMessage(3, 'WINWORD.EXE', []).reason, /^WINWORD\.EXE is using the drive\.$/)
  assert.match(vetoMessage(2, null, []).hint, /Wait a moment/)
  // Captured on the owner's G: with a file held open by another process: CR 23, veto 6, the volume.
  const held = vetoMessage(6, 'STORAGE\\Volume\\{c20e09ee-4ea0-11f1-a57d-9843fa02934b}#0000000000100000', [])
  assert.match(held.reason, /file or folder open/)
  assert.match(held.hint, /Close any program/)
  assert.match(vetoMessage(6, 'USB\\VID_1234', []).reason, /device is in use/)
  assert.match(vetoMessage(99, null, []).reason, /refused/)
})

test('every refusal has words, including ones the helper does not know', () => {
  for (const e of ['not-mounted', 'not-a-disk', 'not-removable', 'system-disk', 'device-changed', 'transfer-running', 'unconfirmed', 'x']) {
    assert.ok(refusalMessage(e).length > 10, e)
  }
})
