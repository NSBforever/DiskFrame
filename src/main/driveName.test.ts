import test from 'node:test'
import assert from 'node:assert/strict'
import { driveDisplayName } from './driveName.ts'

test('a drive with no label of its own shows its model, without the Windows bus suffix', () => {
  assert.equal(driveDisplayName('', 'WD Elements 2621 USB Device', 'E:'), 'WD Elements 2621 (E:)')
  assert.equal(
    driveDisplayName('E:\\', 'Samsung SSD 980 PRO 1TB', 'E:'),
    'Samsung SSD 980 PRO 1TB (E:)'
  )
  // What the drive list sends today: the letter as the name, no volume label.
  assert.equal(
    driveDisplayName('G:', 'SanDisk Extreme 55AE SCSI Disk Device', 'G:'),
    'SanDisk Extreme 55AE (G:)'
  )
})

test('a label the owner gave the drive wins over the model', () => {
  assert.equal(
    driveDisplayName('Photos Backup', 'WD Elements 2621 USB Device', 'E:'),
    'Photos Backup (E:)'
  )
  assert.equal(driveDisplayName('Photos Backup (E:) (E:)', null, 'E:'), 'Photos Backup (E:)')
})

test('no label and no model falls back to Local Disk', () => {
  assert.equal(driveDisplayName('', null, 'C:'), 'Local Disk (C:)')
  assert.equal(driveDisplayName('C:', 'SCSI Disk Device', 'C:'), 'Local Disk (C:)')
})
