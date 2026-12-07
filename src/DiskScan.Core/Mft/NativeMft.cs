using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace DiskScan.Core.Mft;

/// <summary>
/// The only code that talks to Windows for the fast scan. It is strictly read-only:
/// the volume is opened with read access and only three query-style control codes are issued
/// (FSCTL_ENUM_USN_DATA, FSCTL_GET_NTFS_FILE_RECORD and FSCTL_GET_NTFS_VOLUME_DATA).
/// There is no write, delete, move or ReadFile call.
/// </summary>
[SupportedOSPlatform("windows")]
internal static class NativeMethods
{
    public const uint GenericRead = 0x80000000;
    public const uint ShareAll = 0x1 | 0x2 | 0x4;                 // read | write | delete: do not block other programs
    public const uint OpenExisting = 3;

    public const uint FsctlEnumUsnData = 0x000900B3;
    public const uint FsctlGetNtfsFileRecord = 0x00090068;
    public const uint FsctlGetNtfsVolumeData = 0x00090064;

    public const int ErrorInvalidFunction = 1;
    public const int ErrorFileNotFound = 2;
    public const int ErrorAccessDenied = 5;
    public const int ErrorHandleEof = 38;
    public const int ErrorNotSupported = 50;
    public const int ErrorInvalidParameter = 87;

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    public static extern SafeFileHandle CreateFileW(
        string fileName, uint desiredAccess, uint shareMode, IntPtr securityAttributes,
        uint creationDisposition, uint flagsAndAttributes, IntPtr templateFile);

    [DllImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    public static extern bool DeviceIoControl(
        SafeFileHandle device, uint controlCode,
        byte[]? inBuffer, uint inBufferSize,
        byte[] outBuffer, uint outBufferSize,
        out uint bytesReturned, IntPtr overlapped);
}

[SupportedOSPlatform("windows")]
public static class ElevationCheck
{
    public static bool IsElevated()
    {
        using var identity = WindowsIdentity.GetCurrent();
        return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
    }
}

[SupportedOSPlatform("windows")]
public sealed class NativeMftVolumeOpener : IMftVolumeOpener
{
    public IMftVolume Open(string driveLetter)
    {
        // Only a validated drive letter is ever placed in the device path.
        var drive = DriveSelector.Normalize(driveLetter)
            ?? throw new ArgumentException($"'{driveLetter}' is not a valid drive letter.", nameof(driveLetter));

        var handle = NativeMethods.CreateFileW(
            @"\\.\" + drive, NativeMethods.GenericRead, NativeMethods.ShareAll,
            IntPtr.Zero, NativeMethods.OpenExisting, 0, IntPtr.Zero);

        if (handle.IsInvalid)
        {
            int error = Marshal.GetLastWin32Error();
            handle.Dispose();
            if (error == NativeMethods.ErrorAccessDenied) throw new MftAccessDeniedException(drive);
            throw new MftUnavailableException($"Could not open volume {drive} (Windows error {error}).");
        }

        return new NativeMftVolume(handle, drive);
    }
}

[SupportedOSPlatform("windows")]
public sealed class NativeMftVolume : IMftVolume
{
    private const ulong RecordNumberMask = 0x0000_FFFF_FFFF_FFFF;

    private readonly SafeFileHandle _handle;
    private readonly string _drive;
    private readonly byte[] _usnOut = new byte[256 * 1024];
    private readonly byte[] _usnIn = new byte[32];                  // MFT_ENUM_DATA_V1
    private readonly byte[] _recordIn = new byte[8];                // NTFS_FILE_RECORD_INPUT_BUFFER
    private readonly byte[] _recordOut = new byte[12 + 4096 + 8];   // NTFS_FILE_RECORD_OUTPUT_BUFFER header + record

    internal NativeMftVolume(SafeFileHandle handle, string drive)
    {
        _handle = handle;
        _drive = drive;
    }

    public byte[]? ReadUsnBuffer(ulong startFileReference)
    {
        // MFT_ENUM_DATA_V1: StartFileReferenceNumber, LowUsn, HighUsn, MinMajorVersion, MaxMajorVersion.
        // Asking for major versions 2..3 means we never receive version 4 records.
        BinaryPrimitives.WriteUInt64LittleEndian(_usnIn.AsSpan(0), startFileReference);
        BinaryPrimitives.WriteInt64LittleEndian(_usnIn.AsSpan(8), 0);
        BinaryPrimitives.WriteInt64LittleEndian(_usnIn.AsSpan(16), long.MaxValue);
        BinaryPrimitives.WriteUInt16LittleEndian(_usnIn.AsSpan(24), 2);
        BinaryPrimitives.WriteUInt16LittleEndian(_usnIn.AsSpan(26), 3);

        bool ok = NativeMethods.DeviceIoControl(
            _handle, NativeMethods.FsctlEnumUsnData,
            _usnIn, (uint)_usnIn.Length, _usnOut, (uint)_usnOut.Length, out uint returned, IntPtr.Zero);

        if (!ok)
        {
            int error = Marshal.GetLastWin32Error();
            if (error == NativeMethods.ErrorHandleEof) return null;       // normal end of enumeration
            if (error == NativeMethods.ErrorAccessDenied) throw new MftAccessDeniedException(_drive);
            if (error is NativeMethods.ErrorInvalidFunction or NativeMethods.ErrorNotSupported or NativeMethods.ErrorInvalidParameter)
                throw new MftUnavailableException(
                    $"Volume {_drive} does not support MFT enumeration here (Windows error {error}); it may not be NTFS.");
            throw new MftUnavailableException($"MFT enumeration on {_drive} failed (Windows error {error}).");
        }

        if (returned <= 8) return null;                                   // header only: no more records
        return _usnOut.AsSpan(0, (int)returned).ToArray();
    }

    public byte[]? ReadFileRecord(ulong fileReference, out string? problem)
    {
        var record = QueryRecord(fileReference, out ulong returnedReference, out int error, out problem);
        if (record is null)
        {
            problem ??= $"Windows could not return the file record (error {error}).";
            return null;
        }

        // Windows returns the nearest in-use record if the requested one is free, so verify what we got.
        // Compare the MFT record number only (low 48 bits). The sequence number is checked later against the
        // record's own header, because Windows does not return the sequence bits in the same form.
        if ((returnedReference & RecordNumberMask) != (fileReference & RecordNumberMask))
        {
            problem = $"Windows returned record 0x{returnedReference:X} instead of 0x{fileReference:X} " +
                      "(the file was deleted or moved during the scan).";
            return null;
        }
        return record;
    }

    public ulong? GetHighestRecordNumber()
    {
        // NTFS_VOLUME_DATA_BUFFER: BytesPerFileRecordSegment is a u32 at offset 48, MftValidDataLength a u64 at 56.
        var output = new byte[128];
        bool ok = NativeMethods.DeviceIoControl(
            _handle, NativeMethods.FsctlGetNtfsVolumeData, null, 0, output, (uint)output.Length, out uint returned, IntPtr.Zero);
        if (!ok || returned < 64) return null;

        uint bytesPerRecord = BinaryPrimitives.ReadUInt32LittleEndian(output.AsSpan(48));
        ulong validLength = BinaryPrimitives.ReadUInt64LittleEndian(output.AsSpan(56));
        if (bytesPerRecord == 0 || validLength < bytesPerRecord) return null;
        return validLength / bytesPerRecord - 1;
    }

    public byte[]? ReadRecordAtOrBelow(ulong recordNumber, out ulong foundRecordNumber, out string? problem)
    {
        foundRecordNumber = 0;
        var record = QueryRecord(recordNumber & RecordNumberMask, out ulong returnedReference, out int error, out problem);
        if (record is null)
        {
            // "Nothing at or below" is the normal end of a downward walk, not a failure.
            if (problem is null && error is NativeMethods.ErrorFileNotFound or NativeMethods.ErrorHandleEof) return null;
            problem ??= $"Windows could not return a file record (error {error}).";
            return null;
        }

        foundRecordNumber = returnedReference & RecordNumberMask;
        if (foundRecordNumber > (recordNumber & RecordNumberMask))
        {
            problem = "Windows returned a record above the one requested.";
            return null;
        }
        return record;
    }

    /// <summary>Issues FSCTL_GET_NTFS_FILE_RECORD and returns the record bytes (without the 12-byte header).</summary>
    private byte[]? QueryRecord(ulong requested, out ulong returnedReference, out int error, out string? problem)
    {
        problem = null;
        error = 0;
        returnedReference = 0;
        BinaryPrimitives.WriteUInt64LittleEndian(_recordIn.AsSpan(0), requested);

        bool ok = NativeMethods.DeviceIoControl(
            _handle, NativeMethods.FsctlGetNtfsFileRecord,
            _recordIn, (uint)_recordIn.Length, _recordOut, (uint)_recordOut.Length, out uint returned, IntPtr.Zero);

        if (!ok)
        {
            error = Marshal.GetLastWin32Error();
            return null;
        }
        if (returned < 12)
        {
            problem = "Windows returned a truncated file record header.";
            return null;
        }

        returnedReference = BinaryPrimitives.ReadUInt64LittleEndian(_recordOut.AsSpan(0));
        uint length = BinaryPrimitives.ReadUInt32LittleEndian(_recordOut.AsSpan(8));
        if (length == 0 || 12 + (long)length > returned)
        {
            problem = "Windows returned an inconsistent file record length.";
            return null;
        }
        return _recordOut.AsSpan(12, (int)length).ToArray();
    }

    public void Dispose() => _handle.Dispose();
}
