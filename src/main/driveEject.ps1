# DiskFrame safe-eject helper. Run by driveEject.ts with -File; prints one JSON object.
#
#   plan   which device a safe removal of this letter would stop, and every
#          letter that would go with it. Changes nothing.
#   eject  the same resolution again, refused unless it is still the device the
#          user confirmed (-Expect), then a real Windows safe removal of it.
#
# Mapping: volume -> disk number (IOCTL_STORAGE_GET_DEVICE_NUMBER on a handle
# opened with no access, closed at once) -> the disk's device instance
# (SetupAPI, GUID_DEVINTERFACE_DISK) -> the nearest ancestor-or-self devnode
# Windows marks removable (CfgMgr capabilities / DN_REMOVABLE). That node is
# what Explorer's "Eject" stops too: the USB device for a USB disk, never the
# hub above it, so nothing else on the same hub goes with it. No data is read,
# nothing is dismounted or forced and no letter is removed by this script.
param(
  [ValidateSet('plan', 'eject')][string]$Action = 'plan',
  [ValidatePattern('^[A-Za-z]$')][string]$Letter,
  [string]$Expect = '',
  [ValidateRange(0, 60)][int]$RetrySeconds = 4
)
$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

public class DfEjectResult {
  public bool Ok { get; set; }
  public string Error { get; set; }
  public string Letter { get; set; }
  public string InstanceId { get; set; }
  public string DeviceName { get; set; }
  public string[] Letters { get; set; }
  public int CmResult { get; set; }
  public int VetoType { get; set; }
  public string VetoName { get; set; }
  public bool Confirmed { get; set; }
  public int Attempts { get; set; }
}

public static class DfEject {
  [StructLayout(LayoutKind.Sequential)]
  struct STORAGE_DEVICE_NUMBER { public uint DeviceType; public uint DeviceNumber; public uint PartitionNumber; }
  [StructLayout(LayoutKind.Sequential)]
  struct SP_DEVINFO_DATA { public uint cbSize; public Guid ClassGuid; public uint DevInst; public IntPtr Reserved; }
  [StructLayout(LayoutKind.Sequential)]
  struct SP_DEVICE_INTERFACE_DATA { public uint cbSize; public Guid InterfaceClassGuid; public uint Flags; public IntPtr Reserved; }

  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr sa, uint disp, uint flags, IntPtr tmpl);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool DeviceIoControl(SafeFileHandle h, uint code, IntPtr inBuf, uint inSize, out STORAGE_DEVICE_NUMBER outBuf, uint outSize, out uint returned, IntPtr ov);
  [DllImport("kernel32.dll")] static extern uint GetLogicalDrives();
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern uint GetDriveTypeW(string root);
  [DllImport("setupapi.dll", SetLastError = true)]
  static extern IntPtr SetupDiGetClassDevsW(ref Guid g, IntPtr enumerator, IntPtr hwnd, uint flags);
  [DllImport("setupapi.dll", SetLastError = true)]
  static extern bool SetupDiEnumDeviceInterfaces(IntPtr set, IntPtr devInfo, ref Guid g, uint index, ref SP_DEVICE_INTERFACE_DATA d);
  [DllImport("setupapi.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern bool SetupDiGetDeviceInterfaceDetailW(IntPtr set, ref SP_DEVICE_INTERFACE_DATA d, IntPtr detail, uint size, out uint required, ref SP_DEVINFO_DATA info);
  [DllImport("setupapi.dll")] static extern bool SetupDiDestroyDeviceInfoList(IntPtr set);
  [DllImport("cfgmgr32.dll")] static extern int CM_Get_Parent(out uint parent, uint dev, uint flags);
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_Device_IDW(uint dev, StringBuilder buf, int len, uint flags);
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Locate_DevNodeW(out uint dev, string id, uint flags);
  [DllImport("cfgmgr32.dll")] static extern int CM_Get_DevNode_Status(out uint status, out uint problem, uint dev, uint flags);
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Get_DevNode_Registry_PropertyW(uint dev, uint prop, out uint regType, byte[] buf, ref uint len, uint flags);
  // A zeroed char[], not a StringBuilder: the name Windows writes is not always
  // terminated within the buffer, and the StringBuilder marshaller then returned
  // stray memory after it (seen on G:: "...#0000000000100000ingName=...").
  [DllImport("cfgmgr32.dll", CharSet = CharSet.Unicode)] static extern int CM_Request_Device_EjectW(uint dev, out int vetoType, [Out] char[] vetoName, int len, uint flags);

  const uint FILE_DEVICE_DISK = 7;
  const uint IOCTL_STORAGE_GET_DEVICE_NUMBER = 0x002D1080;
  const uint CM_DRP_DEVICEDESC = 0x01, CM_DRP_FRIENDLYNAME = 0x0D, CM_DRP_CAPABILITIES = 0x10;
  const uint CM_DEVCAP_REMOVABLE = 0x04, DN_STARTED = 0x08, DN_REMOVABLE = 0x4000;
  const uint CM_PROB_HELD_FOR_EJECT = 47;
  const int CR_SUCCESS = 0, CR_REMOVE_VETOED = 0x17;

  // Device number of a volume or disk; null when it is not a single disk
  // (a spanned volume, an empty card slot, a network or optical letter).
  static STORAGE_DEVICE_NUMBER? Number(string path) {
    // No access rights asked: enough for this IOCTL, and the handle reads nothing.
    using (var h = CreateFileW(path, 0, 3, IntPtr.Zero, 3, 0, IntPtr.Zero)) {
      if (h.IsInvalid) return null;
      STORAGE_DEVICE_NUMBER n; uint r;
      if (!DeviceIoControl(h, IOCTL_STORAGE_GET_DEVICE_NUMBER, IntPtr.Zero, 0, out n, (uint)Marshal.SizeOf(typeof(STORAGE_DEVICE_NUMBER)), out r, IntPtr.Zero)) return null;
      return n;
    }
  }

  // Disk number -> its device instance, for every present disk.
  static Dictionary<uint, uint> Disks() {
    var map = new Dictionary<uint, uint>();
    Guid g = new Guid("53f56307-b6bf-11d0-94f2-00a0c91efb8b");
    IntPtr set = SetupDiGetClassDevsW(ref g, IntPtr.Zero, IntPtr.Zero, 0x12); // PRESENT | DEVICEINTERFACE
    if (set == new IntPtr(-1)) return map;
    try {
      for (uint i = 0; ; i++) {
        var d = new SP_DEVICE_INTERFACE_DATA(); d.cbSize = (uint)Marshal.SizeOf(d);
        if (!SetupDiEnumDeviceInterfaces(set, IntPtr.Zero, ref g, i, ref d)) break;
        var info = new SP_DEVINFO_DATA(); info.cbSize = (uint)Marshal.SizeOf(info);
        uint req;
        SetupDiGetDeviceInterfaceDetailW(set, ref d, IntPtr.Zero, 0, out req, ref info);
        if (req == 0) continue;
        IntPtr buf = Marshal.AllocHGlobal((int)req);
        try {
          Marshal.WriteInt32(buf, IntPtr.Size == 8 ? 8 : 6);
          if (!SetupDiGetDeviceInterfaceDetailW(set, ref d, buf, req, out req, ref info)) continue;
          var n = Number(Marshal.PtrToStringUni(new IntPtr(buf.ToInt64() + 4)));
          if (n.HasValue) map[n.Value.DeviceNumber] = info.DevInst;
        } finally { Marshal.FreeHGlobal(buf); }
      }
    } finally { SetupDiDestroyDeviceInfoList(set); }
    return map;
  }

  static uint Parent(uint dev) { uint p; return CM_Get_Parent(out p, dev, 0) == CR_SUCCESS ? p : 0; }
  static string Id(uint dev) { var sb = new StringBuilder(1024); return CM_Get_Device_IDW(dev, sb, sb.Capacity, 0) == CR_SUCCESS ? sb.ToString() : ""; }
  static uint Status(uint dev, out uint problem) { uint s; problem = 0; return CM_Get_DevNode_Status(out s, out problem, dev, 0) == CR_SUCCESS ? s : 0; }
  static byte[] Prop(uint dev, uint prop) {
    uint t; uint len = 0;
    CM_Get_DevNode_Registry_PropertyW(dev, prop, out t, null, ref len, 0);
    if (len == 0) return null;
    var b = new byte[len];
    return CM_Get_DevNode_Registry_PropertyW(dev, prop, out t, b, ref len, 0) == CR_SUCCESS ? b : null;
  }
  static string Text(uint dev, uint prop) { var b = Prop(dev, prop); return b == null ? "" : Encoding.Unicode.GetString(b).TrimEnd('\0'); }
  static bool Removable(uint dev) {
    var b = Prop(dev, CM_DRP_CAPABILITIES);
    uint caps = b != null && b.Length >= 4 ? BitConverter.ToUInt32(b, 0) : 0;
    uint problem;
    return (caps & CM_DEVCAP_REMOVABLE) != 0 || (Status(dev, out problem) & DN_REMOVABLE) != 0;
  }
  static bool Under(uint ancestor, uint dev) {
    for (uint d = dev; d != 0; d = Parent(d)) if (d == ancestor) return true;
    return false;
  }
  static uint? DiskOf(string letter, Dictionary<uint, uint> disks) {
    var n = Number("\\\\.\\" + letter + ":");
    uint dev;
    if (!n.HasValue || n.Value.DeviceType != FILE_DEVICE_DISK || !disks.TryGetValue(n.Value.DeviceNumber, out dev)) return null;
    return dev;
  }

  static DfEjectResult Fail(string letter, string error) { return new DfEjectResult { Ok = false, Error = error, Letter = letter, Letters = new string[0] }; }

  // Resolves the device, without touching it. Target devnode returned via out.
  static DfEjectResult Resolve(string letter, out uint target) {
    target = 0;
    letter = letter.ToUpperInvariant();
    if ((GetLogicalDrives() & (1u << (letter[0] - 'A'))) == 0) return Fail(letter, "not-mounted");
    uint type = GetDriveTypeW(letter + ":\\");
    if (type != 2 && type != 3) return Fail(letter, "not-a-disk"); // DRIVE_REMOVABLE, DRIVE_FIXED only
    var disks = Disks();
    var disk = DiskOf(letter, disks);
    if (!disk.HasValue) return Fail(letter, "not-a-disk");
    for (uint d = disk.Value; d != 0; d = Parent(d)) if (Removable(d)) { target = d; break; }
    if (target == 0) return Fail(letter, "not-removable");
    // The disk Windows runs from is never offered, whatever it is attached by.
    string sys = (Environment.GetEnvironmentVariable("SystemDrive") ?? "C:").Substring(0, 1).ToUpperInvariant();
    var sysDisk = DiskOf(sys, disks);
    if (sys == letter || (sysDisk.HasValue && Under(target, sysDisk.Value))) { target = 0; return Fail(letter, "system-disk"); }
    // Every letter that lives on this device goes with it (two partitions, or
    // two slots of one card reader), so the user is told about all of them.
    var letters = new List<string>();
    uint mask = GetLogicalDrives();
    for (int i = 2; i < 26; i++) {
      if ((mask & (1u << i)) == 0) continue;
      string l = ((char)('A' + i)).ToString();
      uint t = GetDriveTypeW(l + ":\\");
      if (t != 2 && t != 3) continue;
      var dd = l == letter ? disk : DiskOf(l, disks);
      if (dd.HasValue && Under(target, dd.Value)) letters.Add(l + ":");
    }
    string name = Text(disk.Value, CM_DRP_FRIENDLYNAME);
    if (name == "") name = Text(target, CM_DRP_FRIENDLYNAME);
    if (name == "") name = Text(target, CM_DRP_DEVICEDESC);
    return new DfEjectResult { Ok = true, Error = "", Letter = letter + ":", InstanceId = Id(target), DeviceName = name, Letters = letters.ToArray() };
  }

  public static DfEjectResult Plan(string letter) { uint t; return Resolve(letter, out t); }

  public static DfEjectResult Eject(string letter, string expect, int retryMs) {
    uint target;
    var r = Resolve(letter, out target);
    if (!r.Ok) return r;
    // The letter must still be the device the user agreed to eject.
    if (expect != "" && !string.Equals(expect, r.InstanceId, StringComparison.OrdinalIgnoreCase)) return Fail(letter, "device-changed");
    // Right after heavy reading (a scan, a video) Windows keeps vetoing for some
    // seconds although no process has the drive open (measured on G:: every
    // user-mode handle gone, vetoed for ~3s+, accepted on a later try). So it is
    // asked again, about once a second, until retryMs is up; then its answer stands.
    var started = DateTime.UtcNow;
    for (int attempt = 1; ; attempt++) {
      int veto; var name = new char[1024];
      r.Attempts = attempt;
      // A veto-name buffer is passed, so Windows reports instead of showing its own dialog.
      r.CmResult = CM_Request_Device_EjectW(target, out veto, name, name.Length - 1, 0);
      r.VetoType = veto;
      int end = Array.IndexOf(name, '\0');
      r.VetoName = new string(name, 0, end < 0 ? name.Length : end);
      if (r.CmResult == CR_SUCCESS && veto == 0) break;
      if ((DateTime.UtcNow - started).TotalMilliseconds + 1000 > retryMs) break;
      Thread.Sleep(1000);
    }
    if (r.CmResult != CR_SUCCESS || r.VetoType != 0) {
      r.Ok = false;
      r.Error = r.VetoType != 0 || r.CmResult == CR_REMOVE_VETOED ? "vetoed" : "failed";
      return r;
    }
    // Success is what Windows reports afterwards, not the return code alone:
    // the device must be gone, or stopped and held for eject.
    string id = r.InstanceId;
    for (int i = 0; i < 30 && !r.Confirmed; i++) {
      uint dev, problem;
      if (CM_Locate_DevNodeW(out dev, id, 0) != CR_SUCCESS) r.Confirmed = true;
      else {
        uint s = Status(dev, out problem);
        r.Confirmed = problem == CM_PROB_HELD_FOR_EJECT || (s & DN_STARTED) == 0;
      }
      if (!r.Confirmed) Thread.Sleep(100);
    }
    r.Ok = r.Confirmed;
    if (!r.Ok) r.Error = "unconfirmed";
    return r;
  }
}
'@

$started = Get-Date
if ($Action -eq 'plan') { $r = [DfEject]::Plan($Letter) } else { $r = [DfEject]::Eject($Letter, $Expect, $RetrySeconds * 1000) }

# Windows logs which program stopped a removal (Kernel-PnP event 225). Only the
# program's file name and process id are passed on, never its command line.
$blockers = @()
if ($Action -eq 'eject' -and $r.VetoType -ne 0 -and $r.InstanceId) {
  try {
    $events = Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Kernel-PnP/Configuration'; Id = 225; StartTime = $started.AddSeconds(-1) } -MaxEvents 20 -ErrorAction Stop
    foreach ($e in $events) {
      if ([string]$e.Properties[4].Value -ne $r.InstanceId) { continue }
      $procName = Split-Path -Leaf ([string]$e.Properties[2].Value)
      $procId = [int]$e.Properties[0].Value
      if (-not ($blockers | Where-Object { $_.Pid -eq $procId })) { $blockers += [PSCustomObject]@{ Process = $procName; Pid = $procId } }
    }
  } catch { }
}

[PSCustomObject]@{
  ok = $r.Ok; error = $r.Error; letter = $r.Letter; instanceId = $r.InstanceId; deviceName = $r.DeviceName
  letters = @($r.Letters); cmResult = $r.CmResult; vetoType = $r.VetoType; vetoName = $r.VetoName
  confirmed = $r.Confirmed; attempts = $r.Attempts; blockers = @($blockers)
} | ConvertTo-Json -Compress -Depth 4
