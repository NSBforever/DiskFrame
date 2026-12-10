/**
 * The name a drive card shows. A volume label the owner gave the drive wins;
 * without one, the disk's model ("WD Elements 2621") says more than Windows'
 * generic "Local Disk". Windows appends its bus to model names ("... USB
 * Device", "... SCSI Disk Device"); that part is dropped, the card already
 * shows INTERNAL/EXTERNAL.
 */
export function driveDisplayName(label: string, model: string | null, letter: string): string {
  const own = label
    .trim()
    .replace(/\\$/, '')
    .replace(/(\s*\([A-Z]:\))+$/i, '')
    .trim()
  if (own && own.toUpperCase() !== letter.toUpperCase() && own.length > 3)
    return `${own} (${letter})`
  const device = (model ?? '')
    .replace(/(^|\s+)(USB|SCSI|ATA|SATA|NVMe)?\s*(Disk\s+)?Device$/i, '')
    .trim()
  return `${device || 'Local Disk'} (${letter})`
}
