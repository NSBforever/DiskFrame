/**
 * Safe eject: who is offered it, and how Windows' answer is put to the user.
 * Pure, so it is tested without Windows; the request itself is driveEject.ts.
 */

/** What driveEject.ps1 prints. */
export interface EjectHelperResult {
  ok: boolean
  /** not-mounted | not-a-disk | not-removable | system-disk | device-changed | vetoed | failed | unconfirmed */
  error: string
  letter: string
  /** The removable device instance a removal would stop, e.g. USB\VID_0781&PID_55AE\... */
  instanceId: string | null
  deviceName: string | null
  /** Every letter on that device: all of them go together. */
  letters: string[]
  cmResult: number
  /** PNP_VETO_TYPE; 0 when nothing vetoed. */
  vetoType: number
  vetoName: string | null
  /** Windows reported the device gone, or stopped and held for eject. */
  confirmed: boolean
  attempts: number
  /** Programs Windows logged as stopping the removal (Kernel-PnP event 225). */
  blockers: { Process: string; Pid: number }[]
}

/**
 * Whether a drive card offers Eject. Attached by USB/SD (Get-Disk BusType, the
 * same fact the card's EXTERNAL badge shows - many USB disks report as fixed,
 * so the Removable flag is not used), with a verified volume, and never the
 * drive Windows runs from. Windows has the final say: the helper refuses any
 * device with no removable devnode.
 */
export function canOfferEject(
  d: { name: string; connectionType: string; volumeId: string | null; identityUnverified?: boolean },
  systemDrive: string
): boolean {
  return (
    d.connectionType === 'external' &&
    !!d.volumeId &&
    !d.identityUnverified &&
    d.name.slice(0, 2).toUpperCase() !== systemDrive.slice(0, 2).toUpperCase()
  )
}

/** The helper prints one JSON object; anything else (a PowerShell error) is no answer. */
export function parseHelperOutput(stdout: string): EjectHelperResult | null {
  const line = String(stdout ?? '')
    .split(/\r?\n/)
    .reverse()
    .find((l) => l.trim().startsWith('{'))
  if (!line) return null
  try {
    const r = JSON.parse(line)
    if (typeof r?.ok !== 'boolean') return null
    return {
      ok: r.ok,
      error: String(r.error ?? ''),
      letter: String(r.letter ?? ''),
      instanceId: r.instanceId ? String(r.instanceId) : null,
      deviceName: r.deviceName ? String(r.deviceName) : null,
      letters: Array.isArray(r.letters) ? r.letters.map(String) : [],
      cmResult: Number(r.cmResult) || 0,
      vetoType: Number(r.vetoType) || 0,
      vetoName: r.vetoName ? String(r.vetoName) : null,
      confirmed: r.confirmed === true,
      attempts: Number(r.attempts) || 0,
      blockers: Array.isArray(r.blockers)
        ? r.blockers.map((b: { Process?: unknown; Pid?: unknown }) => ({ Process: String(b?.Process ?? ''), Pid: Number(b?.Pid) || 0 }))
        : []
    }
  } catch {
    return null
  }
}

/**
 * The toast after an eject. Only for an answer that is ok, and the main
 * process sets ok only when Windows confirmed the device stopped - so a veto,
 * a refusal or an unconfirmed request never reads as "safely ejected".
 */
export function ejectedToast(answer: { ok: boolean }): string | null {
  return answer.ok ? 'Drive safely ejected - you can unplug it' : null
}

/** Why a drive cannot be ejected at all, or why the request did not go ahead. */
export function refusalMessage(error: string): string {
  switch (error) {
    case 'not-mounted':
      return 'The drive is no longer connected.'
    case 'not-a-disk':
      return 'Windows does not report this drive as a single disk, so it cannot be ejected from here.'
    case 'not-removable':
      return 'Windows does not treat this drive as removable, so it cannot be safely ejected.'
    case 'system-disk':
      return 'This is the disk Windows is running from. It cannot be ejected.'
    case 'device-changed':
      return 'A different device is now at this letter. Nothing was ejected.'
    case 'transfer-running':
      return 'A copy or move is in progress. Wait for it to finish, or cancel it, then eject.'
    case 'import-running':
      return 'DiskFrame is adding files from this drive. Wait for it to finish, then eject.'
    case 'busy':
      return 'Another drive is being ejected. Try again in a moment.'
    case 'unconfirmed':
      return 'Windows accepted the request but did not confirm the drive stopped. Do not unplug it yet; try again.'
    default:
      return 'Windows could not eject the drive.'
  }
}

/**
 * Windows' reason for keeping the drive (PNP_VETO_TYPE), in words, plus what
 * the user can do about it. `blockers` names the programs when Windows logged them.
 */
export function vetoMessage(
  vetoType: number,
  vetoName: string | null,
  blockers: { Process: string; Pid: number }[]
): { reason: string; hint: string } {
  const name = (vetoName ?? '').trim()
  const programs = [...new Set(blockers.map((b) => b.Process).filter(Boolean))]
  const close = 'Close any program or File Explorer window that is using the drive, then try again.'
  let reason: string
  switch (vetoType) {
    case 1:
    case 11:
      reason = 'An older driver on this device does not support safe removal.'
      break
    case 2:
      reason = 'Windows is still closing files on the drive.'
      break
    case 3:
      reason = name ? `${name} is using the drive.` : 'A program is using the drive.'
      break
    case 4:
      reason = name ? `The Windows service “${name}” is using the drive.` : 'A Windows service is using the drive.'
      break
    case 5:
      reason = 'A program still has a file or folder open on the drive.'
      break
    case 6:
      // The drive's own volume vetoing means something holds a file or folder
      // open on it (measured: a file held open by another process gives exactly
      // this, and Windows logs no program name for it).
      reason = /^STORAGE\\Volume\\/i.test(name)
        ? 'A program still has a file or folder open on the drive.'
        : 'Windows reports the device is in use.'
      break
    case 7:
      reason = name ? `The driver “${name}” refused to stop.` : 'A driver refused to stop.'
      break
    case 9:
      reason = 'Windows reports a power problem with the device.'
      break
    case 10:
      reason = 'Windows will not allow this device to be stopped.'
      break
    case 12:
      reason = 'Windows says this account is not allowed to eject the device.'
      break
    case 13:
      reason = 'Windows says the device was already removed.'
      break
    default:
      reason = 'Windows refused to eject the drive.'
  }
  if (programs.length) reason += ` In use by: ${programs.join(', ')}.`
  const hint =
    vetoType === 2 ? 'Wait a moment, then try again.' : vetoType === 12 || vetoType === 10 || vetoType === 1 || vetoType === 11 ? 'Use “Safely Remove Hardware” in the Windows taskbar instead.' : close
  return { reason, hint }
}
