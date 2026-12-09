/**
 * Runs driveEject.ps1, the safe-removal helper.
 *
 * Why PowerShell with an inline C# P/Invoke type, not a native module: the
 * request is SetupAPI + CfgMgr32 (CM_Request_Device_EjectW), which ship with
 * Windows; PowerShell and its C# compiler ship with Windows too, and DiskFrame
 * already shells out to it for the drive hardware facts. A node FFI module or a
 * compiled addon would be a new dependency to build, sign and keep matched to
 * Electron's ABI, for two calls on a rare, user-initiated action. Measured on
 * the owner's machine: ~0.6s per call including the compile.
 */
import { execFile } from 'child_process'
import * as fs from 'fs'
import { join } from 'path'
import { app } from 'electron'
import script from './driveEject.ps1?raw'
import { parseHelperOutput, type EjectHelperResult } from './ejectPolicy'

export function runEjectHelper(
  action: 'plan' | 'eject',
  letter: string,
  expectInstanceId = '',
  /** How long Windows is asked again after a veto (see driveEject.ps1). */
  retrySeconds = 4
): Promise<EjectHelperResult> {
  const l = letter.slice(0, 1).toUpperCase()
  const failed = (why: string): EjectHelperResult => ({
    ok: false,
    error: 'failed',
    letter: `${l}:`,
    instanceId: null,
    deviceName: why,
    letters: [],
    cmResult: -1,
    vetoType: 0,
    vetoName: null,
    confirmed: false,
    attempts: 0,
    blockers: []
  })
  if (!/^[A-Z]$/.test(l)) return Promise.resolve(failed('bad letter'))
  return new Promise((resolve) => {
    // A file, run with -File, for the same reason as the hardware query: no
    // quoting of a multi-line script through -Command. One file per call.
    const scriptPath = join(app.getPath('temp'), `df-eject-${process.pid}-${Date.now()}.ps1`)
    try {
      fs.writeFileSync(scriptPath, script, 'utf8')
    } catch (e) {
      return resolve(failed(`could not write helper: ${e}`))
    }
    const args = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, '-Action', action, '-Letter', l]
    if (expectInstanceId) args.push('-Expect', expectInstanceId)
    if (action === 'eject') args.push('-RetrySeconds', String(Math.max(0, Math.min(60, Math.round(retrySeconds)))))
    // Windows asks every app with a handle on the device before answering, and
    // the helper keeps asking for retrySeconds, so an eject can take a while.
    execFile('powershell', args, { timeout: 60_000, windowsHide: true }, (err, stdout, stderr) => {
      fs.promises.unlink(scriptPath).catch(() => {})
      const r = parseHelperOutput(String(stdout))
      if (r) return resolve(r)
      resolve(failed(`${err?.message ?? 'no answer'} ${String(stderr).slice(0, 300)}`.trim()))
    })
  })
}
